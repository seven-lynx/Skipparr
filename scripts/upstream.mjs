import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { API } from '../app/services/status.mjs';

/**
 * The pin, and the reader that refuses a half-written one.
 *
 * `upstream.json` is the only place an upstream version lives: three services, the exact
 * Windows archive each one ships, the digest of those bytes, and the commit the release was
 * cut from. The recorded payload in `test/fixtures/` is what proves the parser, and
 * `scripts/fetch.mjs` is what hashes real bytes against the pin. The one network call is the
 * watcher's, and its client is injected: the CLI hands it `fetch`, the suite hands it a fake.
 */

/** The three services this product ships, in the order the pin names them. */
export const SERVICES = ['radarr', 'sonarr', 'prowlarr'];

/**
 * The executable each service's archive carries at its own root, which is where the
 * supervisor will read it. Data rather than a guess at `${service}.exe`: the archive is the
 * authority, and it spells the name as its maintainers do.
 */
export const EXECUTABLES = Object.freeze({
  radarr: 'Radarr.exe',
  sonarr: 'Sonarr.exe',
  prowlarr: 'Prowlarr.exe',
});

const GENERATED = /^\d{4}-\d{2}-\d{2}$/;
// The owner/name GitHub actually answers: no space, no `@`, no scheme, no `..` segment, and no
// trailing dot on the owner - the spellings that turn a repository into a host or a path.
const REPO = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/;
const VERSION = /^\d+\.\d+\.\d+\.\d+$/;
// A release asset is one file name: letters, digits, and the few separators a publisher uses. No
// slash, no backslash, no colon, no space, so an `asset` read from a file can move which file of a
// release is fetched and never which origin it comes from or where it lands on disk.
const ASSET = /^[A-Za-z0-9][\w.+-]*$/;
const SHA256 = /^[0-9a-f]{64}$/;
const COMMIT = /^[0-9a-f]{40}$/;

/** The one origin the pipeline downloads from. Spelled once; the pin's fields choose a path under it. */
export const ORIGIN = 'https://github.com';

/** What each field of a pinned app must look like, and what to say when it does not. */
const RULES = [
  ['repo', REPO, 'is not an "owner/name" repository'],
  ['version', VERSION, 'is not four dotted numbers'],
  ['asset', ASSET, 'is not a plain file name'],
  ['sha256', SHA256, 'is not 64 lowercase hex characters'],
  ['commit', COMMIT, 'is not a 40 character commit'],
];

/**
 * A refusal, named by the field that earned it, so a message reads
 * `radarr: sha256 is missing` rather than `invalid pin`.
 */
export class PinError extends Error {
  constructor(field, problem) {
    super(`${field} ${problem}`);
    this.name = 'PinError';
    this.field = field;
  }
}

/** One pinned app, or a refusal naming the field that is short. */
function validateApp(service, app) {
  if (!app || typeof app !== 'object' || Array.isArray(app)) {
    throw new PinError(`${service}`, 'is not an object');
  }

  for (const [key, pattern, problem] of RULES) {
    const value = app[key];
    if (typeof value !== 'string' || value === '') {
      throw new PinError(`${service}: ${key}`, 'is missing');
    }
    if (!pattern.test(value)) {
      throw new PinError(`${service}: ${key}`, `${problem} (${value})`);
    }
  }

  // The asset is the archive of this version, so the version has to be in its name. A pin
  // whose asset belongs to the previous release downloads the wrong bytes under the right
  // digest, which is worse than refusing. It is also a .zip, which the plain-name rule above
  // does not spell out because the extension is a property of the archive, not of a file name.
  if (!/\.zip$/.test(app.asset)) {
    throw new PinError(`${service}: asset`, `is not a .zip archive (${app.asset})`);
  }
  if (!app.asset.includes(app.version)) {
    throw new PinError(`${service}: asset`, `does not name version ${app.version} (${app.asset})`);
  }
}

/**
 * Validate a pin object already in memory, and return it. The three services must all be
 * there and nothing else may be: a fourth app is a pin written against a different product.
 */
export function validatePin(pin) {
  if (!pin || typeof pin !== 'object' || Array.isArray(pin)) {
    throw new PinError('upstream.json', 'is not an object');
  }
  if (typeof pin.generated !== 'string' || !GENERATED.test(pin.generated)) {
    throw new PinError('generated', 'is not a YYYY-MM-DD date');
  }

  const apps = pin.apps;
  if (!apps || typeof apps !== 'object' || Array.isArray(apps)) {
    throw new PinError('apps', 'is missing');
  }

  for (const service of SERVICES) {
    if (!(service in apps)) throw new PinError(`apps.${service}`, 'is missing');
  }
  for (const service of Object.keys(apps)) {
    if (!SERVICES.includes(service)) {
      throw new PinError(`apps.${service}`, 'is not one of the three services');
    }
  }

  for (const service of SERVICES) validateApp(service, apps[service]);

  return pin;
}

/** Read `upstream.json` - a path or a file URL - and refuse it if any pin is short. */
export function readPin(file) {
  const text = readFileSync(file, 'utf8');

  let pin;
  try {
    pin = JSON.parse(text);
  } catch (error) {
    throw new PinError('upstream.json', `is not JSON (${error.message})`);
  }

  return validatePin(pin);
}

/**
 * The Windows x64 archive among a release's assets.
 *
 * The platform token is not decoration: all three feeds also publish a macOS x64 zip and a
 * Windows x86 zip, so "the .zip with x64 in its name" is two assets, not one. A feed that
 * offers more than one candidate is a refusal, because the build must not guess.
 */
export function pickWindowsAsset(assets) {
  if (!Array.isArray(assets)) throw new PinError('assets', 'is missing');

  const zips = assets.filter(
    (asset) => typeof asset?.name === 'string' && ASSET.test(asset.name),
  );
  const windows = zips.filter(
    (asset) =>
      /(windows|win-)/.test(asset.name) &&
      asset.name.includes('x64') &&
      !asset.name.includes('installer'),
  );

  if (windows.length === 1) return windows[0];

  const seen = (list) => list.map((asset) => asset.name).join(', ') || 'no zip at all';
  if (windows.length === 0) {
    throw new PinError('assets', `hold no Windows x64 .zip (saw ${seen(zips)})`);
  }
  throw new PinError('assets', `hold more than one Windows x64 .zip (${seen(windows)})`);
}

/** The bare sha256 out of GitHub's `sha256:<hex>` asset digest, or a refusal. */
export function digestToSha256(digest) {
  if (typeof digest !== 'string' || digest === '') {
    throw new PinError('digest', 'is missing, so the asset was never hashed');
  }

  const [algorithm, value] = digest.split(':');
  if (algorithm !== 'sha256') {
    throw new PinError('digest', `is ${algorithm}, not sha256`);
  }
  if (typeof value !== 'string' || !SHA256.test(value)) {
    throw new PinError('digest', `is not 64 lowercase hex characters (${digest})`);
  }

  return value;
}

/**
 * One release payload, as GitHub returns it, into the four facts a payload can prove:
 * version, asset, digest and commit. The repository is the caller's, because the payload
 * only carries URLs, and `generated` comes from the writer's clock.
 */
export function parseRelease(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new PinError('release', 'is not an object');
  }

  if (payload.prerelease !== undefined && payload.prerelease !== false) {
    throw new PinError('release', 'is a prerelease, and a pin only carries a stable release');
  }
  if (payload.draft !== undefined && payload.draft !== false) {
    throw new PinError('release', 'is a draft, and a pin only carries a published release');
  }

  const tag = payload.tag_name;
  if (typeof tag !== 'string' || tag === '') throw new PinError('tag_name', 'is missing');
  const version = tag.replace(/^v/, '');
  if (!VERSION.test(version)) {
    throw new PinError('tag_name', `is not four dotted numbers (${tag})`);
  }

  const commit = payload.target_commitish;
  if (typeof commit !== 'string' || !COMMIT.test(commit)) {
    throw new PinError('target_commitish', `is not a 40 character commit (${commit})`);
  }

  const asset = pickWindowsAsset(payload.assets);

  return {
    version,
    asset: asset.name,
    sha256: digestToSha256(asset.digest),
    commit,
  };
}

/** A whole pin entry for one service, from a payload and the repository that published it. */
export function pinFromRelease(repo, payload) {
  if (typeof repo !== 'string' || !REPO.test(repo)) {
    throw new PinError('repo', `is not an "owner/name" repository (${repo})`);
  }

  return { repo, ...parseRelease(payload) };
}

/**
 * GitHub's latest-release endpoint for a pinned repository.
 *
 * Derived from the pin's `repo` rather than stored, for the same reason a download URL is:
 * a second copy of the repository name could disagree with the first.
 */
export function latestUrl(app) {
  return `https://api.github.com/repos/${app.repo}/releases/latest`;
}

/**
 * The release URL of one pinned archive, derived rather than stored.
 *
 * The pin carries `repo`, `version` and `asset`, and GitHub's download URL is a pure function
 * of those three - a fourth copy in `upstream.json` could disagree with the other three. The
 * origin is a literal and the result is parsed back before it is handed to a client, so a pin
 * read from a file chooses the path under `github.com` and nothing else: each field is validated
 * here, so a hand-edited pin that tried to move the request elsewhere is refused, not trusted.
 * `scripts/fetch.mjs` names the service in the refusal, so a build log reads
 * `radarr: asset is not a plain file name` rather than `asset: ...`.
 */
export function assetUrl(app, service = '') {
  validateApp(service, app);
  const { repo, version, asset } = app;  const url = `${ORIGIN}/${repo}/releases/download/v${version}/${asset}`;

  let parsed;
  try {
    parsed = new URL(url);
  } catch (error) {
    throw new PinError(`${service}: asset`, `does not form a release URL (${error.message})`);
  }
  if (parsed.origin !== ORIGIN) {
    throw new PinError(`${service}: asset`, `is not on ${ORIGIN} (${parsed.origin})`);
  }

  // The two fields that could name a different origin each refused above leave the path, never
  // the host: the origin is a literal, and a repo that carries an `@` or a dot fails REPO.
  if (parsed.hostname !== 'github.com') {
    throw new PinError(`${service}: repo`, `does not stay on github.com (${parsed.hostname})`);
  }

  return parsed.href;
}

/**
 * The exit code a scheduled run reads when the three feeds still match the pin.
 *
 * It is not a failure. Nothing moved is a green run with no commit and no output, which is why
 * the watcher tells it apart from the `1` every other refusal in this file exits with.
 */
export const UNMOVED = 3;

/**
 * A feed this module will not read: a status, bytes that are not JSON, or bytes that are not a
 * release. Named after the service, so a red run says which repository answered what.
 */
export class WatchError extends Error {
  constructor(service, problem) {
    super(`${service}: ${problem}`);
    this.name = 'WatchError';
    this.service = service;
  }
}

/**
 * One repository's latest release, read as the pin entry it would produce.
 *
 * The client is injected - `fetch` in the CLI, a fake in the suite - and the shape it answers is
 * a web `Response`, the same seam `scripts/fetch.mjs` takes for an archive. Everything after the
 * call is `pinFromRelease`, so a feed is read by the code that reads a pin rather than by a
 * second parser that could drift from it.
 */
export async function latestRelease(service, app, { get }) {
  const url = latestUrl(app);

  let response;
  try {
    response = await get(url);
  } catch (error) {
    throw new WatchError(service, `${url} could not be reached (${error.message})`);
  }

  if (!response || !response.ok) {
    const status = response?.status === undefined ? 'nothing' : `HTTP ${response.status}`;
    throw new WatchError(service, `${url} answered ${status}`);
  }

  let payload;
  try {
    payload = await response.json();
  } catch (error) {
    throw new WatchError(service, `${url} answered bytes that are not JSON (${error.message})`);
  }

  try {
    return pinFromRelease(app.repo, payload);
  } catch (error) {
    if (!(error instanceof PinError)) throw error;
    throw new WatchError(service, `published a release this pin cannot read (${error.message})`);
  }
}

/** The four facts a pin carries and a feed can move, version first because it is the one a person reads. */
const MOVABLE = ['version', 'asset', 'sha256', 'commit'];

/**
 * The one known API-prefix change a pin bump can cross: Sonarr 5 answers `/api/v5` and keeps v3
 * deprecated. It is data rather than inferred from an application version, because the other two
 * services kept their prefix across majors.
 */
const API_CROSSINGS = [{ service: 'sonarr', major: 5, from: 'v3', to: 'v5' }];

/** The API boundary a version movement crosses, or `null` when it crosses none. */
export function apiCrossing(service, fromVersion, toVersion) {
  const rule = API_CROSSINGS.find((entry) => entry.service === service);
  if (rule === undefined) return null;

  const major = (version) => Number(String(version).split('.')[0]);
  if (major(fromVersion) < rule.major && major(toVersion) >= rule.major) {
    return { from: rule.from, to: rule.to };
  }

  return null;
}

/**
 * The three feeds against the pin: what moved, and the code a schedule reads.
 *
 * A movement is any of the four facts a pin carries, not just the tag. A re-published archive
 * under an unchanged tag is a digest the build would refuse, so it is a release the pipeline has
 * to see; staying quiet about it would turn a refusal into a pin nobody moves. A feed that
 * cannot be read is not a movement either - `latestRelease` has already refused, and a watcher
 * that guessed would be worse than a red run.
 *
 * Nothing unmoved is printed. A scheduled run that talks on a quiet six hours is a mailbox
 * nobody reads, and the exit code is the whole report.
 */
export async function watchFeeds(pin, { get, log = () => {} }) {
  const moved = [];

  for (const service of SERVICES) {
    const pinned = pin.apps[service];
    const release = await latestRelease(service, pinned, { get });
    const fields = MOVABLE.filter((field) => pinned[field] !== release[field]);

    if (fields.length === 0) continue;

    log(`${service.padEnd(9)}${pinned.version} -> ${release.version} (${fields.join(', ')})`);
    const crossing = apiCrossing(service, pinned.version, release.version);
    if (crossing !== null) {
      log(`warn      ${service.padEnd(9)}${pinned.version} -> ${release.version} crosses /api ${crossing.from} -> ${crossing.to}`);
    }
    moved.push({ service, from: pinned, to: release, fields });
  }

  return { moved, code: moved.length === 0 ? UNMOVED : 0 };
}

/**
 * The client the watcher uses: `fetch`, with the headers GitHub asks for and a token when the
 * workflow has one. The token is read here and nowhere else - the stages never see it, so no log
 * can print it and no test can carry one into a commit.
 */
export function feedClient() {
  const token = process.env.GITHUB_TOKEN;
  const headers = { accept: 'application/vnd.github+json', 'user-agent': 'skipparr' };
  if (typeof token === 'string' && token.trim() !== '') headers.authorization = `Bearer ${token.trim()}`;

  return (url) => fetch(url, { headers });
}

/** The pin report, one service at a time, naming the `/api` prefix each service answers on. */
export function pinLines(pin) {
  const lines = [];

  for (const service of SERVICES) {
    const app = pin.apps[service];
    lines.push(
      `${service.padEnd(9)}${app.version.padEnd(15)}${`api ${API[service]}`.padEnd(8)}${app.repo.padEnd(18)}${app.asset}`,
    );
    lines.push(`${''.padEnd(9)}sha256 ${app.sha256}`);
    lines.push(`${''.padEnd(9)}commit ${app.commit}`);
  }

  lines.push(`\n${SERVICES.length} pins, generated ${pin.generated}`);

  return lines;
}

/**
 * The CLI: `node scripts/upstream.mjs` prints the pin, `--check` is the exit code of that read,
 * and `--watch` is the scheduled comparison - exit 0 naming what moved, 3 when nothing did.
 */
async function main(argv) {
  const watch = argv.includes('--watch');
  const check = argv.includes('--check');
  const file = fileURLToPath(new URL('../upstream.json', import.meta.url));

  try {
    const pin = readPin(file);

    if (watch) {
      const { code } = await watchFeeds(pin, { get: feedClient(), log: (line) => console.log(line) });
      if (code !== 0) process.exitCode = code;
      return;
    }

    if (check) {
      console.log(`ok - ${SERVICES.length} pins, generated ${pin.generated}`);
      return;
    }

    for (const line of pinLines(pin)) console.log(line);
  } catch (error) {
    if (!(error instanceof PinError) && !(error instanceof WatchError)) throw error;
    console.error(`refused: ${error.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2));
}
