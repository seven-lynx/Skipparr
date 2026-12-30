import { spawn as spawnProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { RuntimeError, readBand } from './runtime.mjs';
import { EXECUTABLES, PinError, SERVICES, readPin, validatePin } from './upstream.mjs';

/**
 * The tree a user downloads, assembled from the pin and the vendor directory.
 *
 * Five parts, and nothing a pinned asset did not name: the shell (`app/` and the
 * `package.json` Electron starts it from), the three extracted vendor trees, each upstream's
 * own licence file unmodified, the notices naming every bundled program, and - only when an
 * asset's own `runtimeconfig.json` asks for one - the .NET band it asks for. The band is read
 * from the bytes rather than decided here, because a band this product invented would be a
 * runtime nobody needed, and a band it forgot would be a service that cannot start.
 *
 * `manifest.json` is written beside the parts and is the one record the later steps read: the
 * artefacts are built from it, and the selftest compares each running service's version to it,
 * so the packaged tree does not need a second copy of the pin to disagree with the first.
 *
 * The tree is assembled in a staging directory beside its destination and renamed into place,
 * the way extraction does it, so a refusal leaves the previous tree whole rather than half
 * replaced. Nothing here reaches the network and nothing runs at import time: the suite hands
 * over a root it built under the OS temp, never this checkout's `vendor/`.
 */

/** The notices file, at the root of the tree, where a person unzips and finds it. */
export const NOTICES = 'THIRD-PARTY-NOTICES.md';

/** The directory the parts land in, inside the build directory. */
export const TREE = 'Skipparr';

/**
 * The update information this build writes beside its artefacts: the file an installed build reads to
 * learn whether a newer release exists. `app/updater.mjs` reads exactly this name from the latest
 * release, so a release without it is a release nobody's copy of Skipparr can update from.
 */
export const FEED = 'latest.yml';

/**
 * The publisher identity electron-updater verifies against an update's Authenticode signer.
 *
 * Pinned explicitly rather than inferred from a certificate, because a renewal or a different
 * certificate whose subject drifted would silently make every installed copy refuse its updates.
 * Keep this equal to the signer certificate's subject name when a certificate is bought.
 */
export const PUBLISHER_NAME = 'seven-lynx';

/** The RFC 3161 time-stamp authority used for Authenticode signatures. */
export const TIMESTAMP_SERVER = 'http://timestamp.digicert.com';

/**
 * The signing rules the NSIS build carries into electron-builder: SHA-256 only, one RFC 3161
 * timestamp, and the explicit publisher the update feed pins. electron-builder signs each
 * executable and the installer before it writes `latest.yml`, so the manifest names the signed
 * bytes; never sign or edit an artefact after the feed has been generated.
 */
export const SIGNING = Object.freeze({
  publisherName: PUBLISHER_NAME,
  signingHashAlgorithms: Object.freeze(['sha256']),
  rfc3161TimeStampServer: TIMESTAMP_SERVER,
});

/**
 * The release feed's repository, named once for the builder because nothing else can name it there.
 *
 * The tree that gets packed is a directory with no `.git`, so electron-builder has to be told which
 * repository the feed belongs to: left to infer it, it resolves a provider from `GH_TOKEN` on a runner
 * and hands the update-info task a null on a machine without one - a crash in the first case and no
 * feed at all in the second. `--publish never` keeps this from becoming a second publisher; the
 * release job's `gh release create` is the only one.
 */
export const FEED_REPO = { owner: 'seven-lynx', repo: 'skipparr' };

/** Upstream's own file, under whichever suffix that upstream chose: `LICENSE`, `LICENSE.md`. */
const LICENCE = /^LICENSE(\.[A-Za-z]+)?$/i;

/** A dotted version; the shell's own, from `package.json`, never the pin's. */
const VERSION = /^\d+\.\d+\.\d+/;

/** Named after the part that earned it, the way `VendorError` and `RuntimeError` are. */
export class PackageError extends Error {
  constructor(where, problem) {
    super(`${where} ${problem}`);
    this.name = 'PackageError';
    this.where = where;
  }
}

/** The sha256 of a file's bytes, lowercase hex: how a licence proves it was not edited. */
export function sha256Of(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

/** `Radarr.exe` as the notices write it: the name upstream gave the program, not a slug. */
function displayName(service) {
  return EXECUTABLES[service].replace(/\.exe$/i, '');
}

/**
 * The one licence file a service's extracted tree carries.
 *
 * Found by rule rather than by constant, because the three upstreams do not agree on the name:
 * Radarr and Prowlarr ship `LICENSE`, Sonarr ships `LICENSE.md`. A directory holding two is a
 * refusal - the release carries one file per program, and which of them ships is not a guess
 * this module may make.
 */
export function licenceIn(dir) {
  let names;
  try {
    names = readdirSync(dir);
  } catch (error) {
    throw new PackageError(dir, `cannot be read (${error.code ?? error.message})`);
  }

  const found = names
    .filter((name) => LICENCE.test(name) && statSync(join(dir, name)).isFile())
    .sort();

  if (found.length === 1) return found[0];
  if (found.length === 0) {
    throw new PackageError(dir, 'carries no LICENSE file, so the release would redistribute without its terms');
  }

  throw new PackageError(dir, `carries ${found.length} licence files (${found.join(', ')}), so which one ships would be a guess`);
}

/**
 * The band each service's executable asks for, read from the config beside it.
 *
 * `null` is a complete answer: a self-contained asset carries the runtime it needs, so nothing
 * is bundled for it. Anything else is the band's own name and version, which the caller has to
 * find a directory for or refuse.
 */
export function bandsIn(vendor) {
  const bands = {};

  for (const service of SERVICES) {
    const dir = join(vendor, service);
    const exe = EXECUTABLES[service];

    if (!existsSync(join(dir, exe))) {
      throw new PackageError(`vendor/${service}/${exe}`, 'is missing, so the tree would hold a service with nothing to start');
    }

    bands[service] = readBand(dir, exe);
  }

  return bands;
}

/**
 * The notices: each bundled program's repository, version, source commit and licence, plus the
 * sentence the project's own documents require about affiliation.
 *
 * Written from the pin and nothing else, so two builds of one pin produce the same bytes and
 * the source offer in `plan.md` is answered by the commit named here.
 *
 * `licences` is optional because the file has two homes. The packaged tree knows where each
 * upstream's own licence file landed and names that path; the repository root renders the same
 * sections before any vendor tree exists, so it names the licence by its name alone rather than
 * pointing at a file this checkout has not got.
 */
export function noticesFor(pin, licences = {}) {
  const lines = [
    '# Third-party notices',
    '',
    'Skipparr bundles three GPL-3.0 programs - Radarr, Sonarr and Prowlarr - unmodified, and',
    "redistributes them under their own terms. Each program keeps its own licence, unmodified,",
    'and the file that carries it travels with the program.',
    '',
  ];

  for (const service of SERVICES) {
    const app = pin.apps[service];
    const name = displayName(service);
    const licence = licences[service];

    lines.push(
      `## ${name}`,
      '',
      `- Repository: https://github.com/${app.repo}`,
      `- Version: ${app.version}`,
      `- Source commit: ${app.commit}`,
      `- Windows archive: ${app.asset}`,
      licence === undefined ? '- Licence: GPL-3.0' : `- Licence: GPL-3.0 (\`${licence.path}\`)`,
      '',
      `The corresponding source of ${name} is the commit above.`,
      '',
    );
  }

  lines.push(
    'Skipparr is not affiliated with, endorsed by, or supported by the Radarr, Sonarr or',
    'Prowlarr projects.',
    '',
  );

  return lines.join('\n');
}

/**
 * The manifest: the five parts by name, and the pin's own facts per service.
 *
 * It is the packaged pin rather than a summary of it - version, asset, digest and commit travel
 * with each service - which is what lets the selftest compare a running version to the pin
 * without shipping `upstream.json` beside the app.
 */
export function manifestFor(pin, { version, bands, licences }) {
  if (typeof version !== 'string' || !VERSION.test(version)) {
    throw new PackageError('package.json', `names no usable version (${version})`);
  }

  const parts = ['app', 'package.json', 'vendor', 'licenses', NOTICES];
  if (SERVICES.some((service) => bands[service] !== null)) parts.push('runtime');

  const apps = {};
  for (const service of SERVICES) {
    const app = pin.apps[service];

    apps[service] = {
      version: app.version,
      asset: app.asset,
      sha256: app.sha256,
      commit: app.commit,
      exe: `vendor/${service}/${EXECUTABLES[service]}`,
      licence: licences[service].path,
      licenceSha256: licences[service].sha256,
      band: bands[service],
    };
  }

  return { name: 'skipparr', version, pin: pin.generated, parts, apps };
}

/**
 * A directory of runtime bands, keyed the way an asset names them: `<name>/<version>`.
 *
 * A band is a directory of files, not a version string this product knows how to download: the
 * caller hands over one directory per band it found, and this module refuses a band nobody
 * named and a band named with nothing to copy. A loose file where a band directory belongs is
 * a refusal rather than an entry silently skipped, because a band half-copied is a service
 * that starts on one machine and not the next.
 */
export function runtimeTree(dir) {
  if (typeof dir !== 'string' || dir === '') {
    throw new PackageError('runtime', 'was given no directory to read bands from');
  }

  const bands = {};
  let names;
  try {
    names = readdirSync(dir);
  } catch (error) {
    throw new PackageError(dir, `cannot be read (${error.code ?? error.message})`);
  }

  for (const name of names) {
    const at = join(dir, name);
    if (!statSync(at).isDirectory()) {
      throw new PackageError(`runtime ${name}`, 'is a file where a band directory was expected');
    }

    for (const version of readdirSync(at)) {
      const path = join(at, version);
      if (!statSync(path).isDirectory()) {
        throw new PackageError(`runtime ${name}/${version}`, 'is a file where a band version directory was expected');
      }
      bands[`${name}/${version}`] = path;
    }
  }

  return bands;
}

/** The shell's own version, from the `package.json` Electron starts it from. */
function shellVersion(file) {
  let shell;
  try {
    shell = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new PackageError('package.json', `cannot be read as JSON (${error.code ?? error.message})`);
  }

  if (typeof shell.version !== 'string' || !VERSION.test(shell.version)) {
    throw new PackageError('package.json', `names no usable version (${shell.version})`);
  }

  return shell.version;
}

/**
 * A pause that is a pause: the thread waits, it does not spin a loop that keeps a core warm while
 * Windows decides a directory is free.
 */
export function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * `renameSync`, with a retry while Windows holds the directory.
 *
 * `assemble` renames its staging tree into place, and Windows answers `EPERM` intermittently when
 * TEMP sits inside the checkout - a scanner, an indexer or this repository's own watcher holding a
 * handle for a moment after the copy closed it. Measured on 2026-12-29: one suite run 482 pass /
 * 1 fail, another 4 fail, and 483/483 with TEMP outside the checkout. The rename itself is atomic;
 * the retry is for the handle somebody else has not let go of yet.
 *
 * Only `EPERM` is retried and only a few times. A missing directory fails on the first look and
 * will fail on the last one too, and an unbounded retry in a build that runs on a schedule is a
 * job that never ends.
 */
export function renameIntoPlace(from, to, { rename = renameSync, wait = pause, attempts = 5, delayMs = 120 } = {}) {
  if (!Number.isInteger(attempts) || attempts < 1) {
    throw new PackageError('rename', `was given ${JSON.stringify(attempts)} attempts instead of a positive whole number`);
  }

  for (let attempt = 1; ; attempt++) {
    try {
      rename(from, to);
      return;
    } catch (error) {
      if (error?.code !== 'EPERM' || attempt >= attempts) throw error;
      wait(delayMs * attempt);
    }
  }
}

/**
 * The whole tree: verify the pin, read what the vendor directory says, copy the five parts into
 * a staging directory beside the destination, and rename it into place.
 *
 * Everything is checked before anything is written. A missing licence, an executable the tree
 * would have nothing to start, a band an asset asked for and no directory for, or a band nobody
 * asked for all leave the build directory as they found it - and an assembled tree that is
 * already there is replaced, never layered onto, so a file a removed step left behind cannot
 * reach a user.
 */
export function assemble(pin, { root, build, runtime = null, rename = renameSync, wait = pause } = {}) {
  validatePin(pin);

  const app = join(root, 'app');
  const shell = join(root, 'package.json');
  const vendor = join(root, 'vendor');

  if (!existsSync(app) || !statSync(app).isDirectory()) {
    throw new PackageError('app', 'is not there, so the tree would hold no shell');
  }
  if (!existsSync(shell)) {
    throw new PackageError('package.json', 'is not there, so the tree would hold no manifest for the shell');
  }

  const version = shellVersion(shell);
  const licences = {};

  for (const service of SERVICES) {
    const dir = join(vendor, service);
    if (!existsSync(dir) || !statSync(dir).isDirectory()) {
      throw new PackageError(`vendor/${service}`, 'is not there, so the tree would hold fewer than three services');
    }

    const name = licenceIn(dir);
    licences[service] = {
      name,
      path: `licenses/${service}/${name}`,
      sha256: sha256Of(join(dir, name)),
    };
  }

  const bands = bandsIn(vendor);
  const named = [
    ...new Set(
      SERVICES.map((service) => bands[service])
        .filter(Boolean)
        .map((band) => `${band.name}/${band.version}`),
    ),
  ];
  const supplied = runtime ?? {};

  for (const band of named) {
    if (typeof supplied[band] !== 'string' || !existsSync(supplied[band])) {
      throw new PackageError(`runtime ${band}`, 'is named by an asset and no directory was handed over, so the service would not start');
    }
  }
  for (const band of Object.keys(supplied)) {
    if (!named.includes(band)) {
      throw new PackageError(`runtime ${band}`, 'is a runtime the assets did not name');
    }
  }

  const manifest = manifestFor(pin, { version, bands, licences });
  const target = join(build, TREE);
  const staging = `${target}.staging`;

  mkdirSync(build, { recursive: true });
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });

  try {
    cpSync(app, join(staging, 'app'), { recursive: true });
    copyFileSync(shell, join(staging, 'package.json'));

    for (const service of SERVICES) {
      cpSync(join(vendor, service), join(staging, 'vendor', service), { recursive: true });
      mkdirSync(join(staging, 'licenses', service), { recursive: true });
      copyFileSync(join(vendor, service, licences[service].name), join(staging, licences[service].path));
    }

    for (const band of named) {
      cpSync(supplied[band], join(staging, 'runtime', ...band.split('/')), { recursive: true });
    }

    writeFileSync(join(staging, NOTICES), noticesFor(pin, licences), 'utf8');
    writeFileSync(join(staging, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    rmSync(target, { recursive: true, force: true });
    renameIntoPlace(staging, target, { rename, wait });
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }

  return { tree: target, manifest, licences };
}

/** The record an assembled tree carries, read back rather than remembered. */
export function readManifest(tree) {
  const file = join(tree, 'manifest.json');
  if (!existsSync(file)) {
    throw new PackageError('manifest.json', 'is not there, so the tree was never assembled');
  }

  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new PackageError('manifest.json', `cannot be read as JSON (${error.code ?? error.message})`);
  }
}

/**
 * The two artefact names, both derived from the one version the manifest carries.
 *
 * One pattern, resolved by the builder's `${ext}`, because an installer and a zip built from
 * different names would be two builds pretending to be one: `Skipparr-<version>-win-x64.exe`
 * and `Skipparr-<version>-win-x64.zip` share everything but the extension.
 */
export function artifactsFor(manifest) {
  const version = manifest?.version;
  if (typeof version !== 'string' || !VERSION.test(version)) {
    throw new PackageError('manifest.json', `names no usable version (${version})`);
  }

  const base = `Skipparr-${version}-win-x64`;
  return { version, artifactName: `${base}.\${ext}`, installer: `${base}.exe`, portable: `${base}.zip` };
}

/** The directory the builder unpacks the application into, beside the installer it wraps. */
export const UNPACKED = 'win-unpacked';

/**
 * The executable the release gate starts.
 *
 * An installer is a wrapper: what runs is the application electron-builder unpacks into
 * `win-unpacked`, whose `resources\` carry the vendor tree and the manifest the selftest compares
 * against. This is the one place that path is spelled, so the build that produces it and the gate
 * that starts it cannot disagree about where it is.
 */
export function unpackedExe(out) {
  if (typeof out !== 'string' || out === '') {
    throw new PackageError('artefacts', 'were given no output directory to name an executable in');
  }

  return join(out, UNPACKED, 'Skipparr.exe');
}

/**
 * The electron this checkout installed, or `null` when it has not run `npm install`.
 *
 * `npm ci` puts the browser under the checkout's own `node_modules`, and that copy is what a build
 * should pack: a builder left to fetch its own is a builder that fails when the network does, and
 * the release run that stopped without a word had fetched a second copy of it. `null` is a
 * complete answer - a checkout with no dependency installed is `electronBuilder`'s refusal to make,
 * not a config member that points at nothing.
 */
export function installedElectron(root) {
  if (typeof root !== 'string' || root === '') return null;
  const dist = join(root, 'node_modules', 'electron', 'dist');
  return existsSync(dist) ? dist : null;
}

/**
 * The one electron-builder configuration both artefacts are built from.
 *
 * The shell's own files are the app; the vendor trees, the licences and the notices travel as
 * extra resources, so a service binary is never packed into an asar the supervisor cannot
 * spawn from. The artefact names carry the manifest's version literally, so the names cannot
 * drift from the record even if the tree's `package.json` were edited afterwards.
 *
 * Two members are about what the build does not do. `electronDist` is the browser the checkout
 * already installed, so the builder packs that rather than downloading a second copy; `npmRebuild`
 * is off because the assembled tree declares no dependency and no native module, and an install
 * inside such a tree is a stage that can only fail for a reason this repository does not own.
 */
export function builderConfig(manifest, { tree, out, electronDist = null }) {
  const { artifactName } = artifactsFor(manifest);

  if (!Array.isArray(manifest.parts)) {
    throw new PackageError('manifest.json', 'names no parts, so what the tree holds is unknown');
  }

  const extraResources = [
    { from: 'vendor', to: 'vendor' },
    { from: 'licenses', to: 'licenses' },
    { from: NOTICES, to: NOTICES },
    { from: 'manifest.json', to: 'manifest.json' },
  ];
  if (manifest.parts.includes('runtime')) extraResources.push({ from: 'runtime', to: 'runtime' });

  return {
    appDir: tree,
    config: {
      productName: 'Skipparr',
      directories: { output: out },
      files: ['app/**/*', 'package.json'],
      extraResources,
      npmRebuild: false,
      ...(typeof electronDist === 'string' && electronDist !== '' ? { electronDist } : {}),
      // Named rather than inferred, so the update information is written whether or not a token is in
      // the environment; `--publish never` on the command line is what keeps it from being uploaded.
      // Only keys this builder's schema types are allowed here: `publisherName` at this level is
      // typed `array|null` by electron-builder 26.18.0, and a string there fails validation before
      // a single file is read. The publisher pin lives on `win.signtoolOptions.publisherName`.
      publish: [{ provider: 'github', ...FEED_REPO }],
      win: {
        target: [
          { target: 'nsis', arch: ['x64'] },
          { target: 'zip', arch: ['x64'] },
        ],
        artifactName,
        verifyUpdateCodeSignature: true,
        // electron-builder 26 spells windows signing options under `win.signtoolOptions`
        // (`publisherName` is the explicit publisher pin; the old `win.publisherName` shorthand is
        // not in v26's schema). NSIS is the only Windows target electron-updater auto-updates.
        signtoolOptions: {
          ...SIGNING,
          signingHashAlgorithms: [...SIGNING.signingHashAlgorithms],
        },
      },
      nsis: { oneClick: false, perMachine: false, allowToChangeInstallationDirectory: true },
    },
  };
}

/** The last lines a child printed, stdout first - and a stderr trace's headline, never its frames. */
function tailOf(stdout, stderr) {
  const lines = (text) => text.trim().split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const traced = lines(stderr);
  // The first line of a stderr trace is the message and the rest is frames: keeping the tail of both
  // streams read `at executeFinally (...)` three times and dropped the sentence, which is what run
  // 50704705178 printed before this rule existed.
  const headline = traced.length === 0 ? [] : [traced[0]];
  return [...lines(stdout).slice(-3), ...headline].join(' | ');
}

/** A child's exit code, with what it printed kept for the refusal when it is not zero. */
function exitCode(spawn, argv) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(argv[0], argv.slice(1), { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (error) {
      reject(new PackageError('electron-builder', `could not be started (${error.message})`));
      return;
    }

    let stdout = '';
    let stderr = '';
    child.on('error', (error) => reject(new PackageError('electron-builder', `could not be started (${error.message})`)));
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

/**
 * The real builder: the electron-builder CLI this checkout installed, driven by a configuration
 * file written into a scratch directory.
 *
 * The CLI is spawned rather than imported, because it is a tool with its own process and its
 * own cache, and because a build that failed has an exit code worth carrying. The spawn
 * function is a parameter, so a case that never builds anything still exercises the refusal
 * this module owns: a builder that is not installed says so instead of pretending.
 *
 * `log` is the other seam. A refusal has room for a tail, and a diagnosis needs the log that tail
 * sits in, so a builder that exits non-zero hands both of its streams to this function in full - the
 * CLI fills it with the process's stderr, and a case passes an array.
 */
export function electronBuilder({ root, run = spawnProcess, log = () => {} } = {}) {
  const cli = typeof root === 'string' ? join(root, 'node_modules', 'electron-builder', 'out', 'cli', 'cli.js') : null;

  return async ({ appDir, config }) => {
    if (cli === null || !existsSync(cli)) {
      throw new PackageError('electron-builder', `is not at ${cli ?? 'this checkout'}, so the artefacts cannot be built; run npm install`);
    }

    const scratch = mkdtempSync(join(tmpdir(), 'skipparr-builder-'));
    try {
      const file = join(scratch, 'electron-builder.json');
      writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, 'utf8');

      const { code, stdout, stderr } = await exitCode(run, [
        process.execPath,
        cli,
        '--win',
        '--x64',
        // The release job publishes with `gh release create`, notes and artefacts in one act. Left to
        // itself electron-builder reads GH_TOKEN as permission to publish as well, and the tree it is
        // handed has no `.git` to publish from - which is the line run 50706036104 stopped on.
        '--publish',
        'never',
        '--config',
        file,
        '--projectDir',
        appDir,
      ]);

      if (code !== 0) {
        // Everything it said, through the seam the CLI fills: a refusal has room for one line, and the
        // run's console is where the log that sentence sits in has to land.
        if (stdout !== '') log(stdout);
        if (stderr !== '') log(stderr);
        // Both streams, because the builder logs on stdout: a refusal that kept only stderr is why the
        // first red run of the release pipeline read `electron-builder exited 1` with nothing after it.
        const tail = tailOf(stdout, stderr);
        throw new PackageError('electron-builder', `exited ${code}${tail === '' ? '' : ` (${tail})`}`);
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  };
}

/**
 * Both artefacts, from the tree already assembled, through one builder call.
 *
 * The tree's own `manifest.json` is read and compared to the record the caller handed over, and
 * the shell's `package.json` must name the manifest's version, before the builder runs - so the
 * installer and the zip are two formats of one build rather than two builds that happen to
 * sit beside each other. A builder that exits without producing both is half a release, and
 * that is a refusal too.
 */
export async function buildArtifacts(manifest, { tree, out, electronDist = null, builder = electronBuilder() }) {
  if (typeof out !== 'string' || out === '') {
    throw new PackageError('artefacts', 'were given no output directory');
  }
  if (!existsSync(tree) || !statSync(tree).isDirectory()) {
    throw new PackageError('tree', 'is not there, so there would be nothing to build from');
  }

  const record = readManifest(tree);
  const same =
    record.version === manifest?.version &&
    record.pin === manifest.pin &&
    JSON.stringify(record.apps) === JSON.stringify(manifest.apps) &&
    JSON.stringify(record.parts) === JSON.stringify(manifest.parts);

  if (!same) {
    throw new PackageError('manifest.json', 'is not the manifest this call was given, so the artefacts would disagree with the tree');
  }

  const named = shellVersion(join(tree, 'package.json'));
  if (named !== manifest.version) {
    throw new PackageError('package.json', `names ${named}, not the manifest's ${manifest.version}, so an artefact name would disagree with the tree`);
  }

  const names = artifactsFor(manifest);
  mkdirSync(out, { recursive: true });
  await builder(builderConfig(manifest, { tree, out, electronDist }));

  const built = {
    installer: join(out, names.installer),
    portable: join(out, names.portable),
    feed: join(out, FEED),
    exe: unpackedExe(out),
    manifest,
  };

  // The update information is part of the release rather than a by-product: an installed build reads it
  // from the latest release, so a build that leaves it behind publishes an app nobody can update.
  // The unpacked executable is the fourth: it is what the release gate starts, so a build without it is
  // a release that was never proven.
  for (const [what, file] of Object.entries({
    installer: names.installer,
    portable: names.portable,
    feed: FEED,
    exe: join(UNPACKED, 'Skipparr.exe'),
  })) {
    if (!existsSync(join(out, file))) {
      throw new PackageError(`artefact ${file}`, `was not produced, so the build made half a release (${what})`);
    }
  }

  return built;
}

/** One flag's value, or a usage refusal when the flag is there with nothing after it. */
function flag(argv, name) {
  const at = argv.indexOf(name);
  if (at === -1) return null;

  const value = argv[at + 1];
  if (typeof value !== 'string' || value === '') {
    console.error('usage: node scripts/package.mjs [--build <dir>] [--runtime <dir>] [--artifacts] [--out <dir>]');
    process.exit(2);
  }

  return value;
}

/** The CLI: assemble the tree, or build both artefacts from the tree already assembled. */
async function main(argv) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const build = flag(argv, '--build') ?? join(root, 'build');
  const runtimeDir = flag(argv, '--runtime');
  const out = flag(argv, '--out') ?? join(build, 'artifacts');
  const artefacts = argv.includes('--artifacts');

  try {
    if (artefacts) {
      const tree = join(build, TREE);
      const manifest = readManifest(tree);
      const built = await buildArtifacts(manifest, {
        tree,
        out,
        electronDist: installedElectron(root),
        builder: electronBuilder({ root, log: (text) => process.stderr.write(text) }),
      });

      console.log(`built ${built.installer}`);
      console.log(`built ${built.portable}`);
      return;
    }

    const pinFile = join(root, 'upstream.json');
    if (!existsSync(pinFile)) {
      throw new PackageError('upstream.json', 'is not there, so the tree would hold nothing the pin says');
    }

    const pin = readPin(pinFile);
    const runtime = runtimeDir === null ? null : runtimeTree(runtimeDir);
    const { tree, manifest } = assemble(pin, { root, build, runtime });

    console.log(`assembled ${tree}`);
    for (const service of SERVICES) {
      const app = manifest.apps[service];
      const band = app.band === null ? 'self-contained' : `${app.band.name} ${app.band.version}`;
      console.log(`${service.padEnd(9)}${app.version.padEnd(15)}${band}`);
    }
    console.log(`manifest ${join(tree, 'manifest.json')}`);
  } catch (error) {
    if (!(error instanceof PackageError) && !(error instanceof RuntimeError) && !(error instanceof PinError)) throw error;
    console.error(`refused: ${error.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2));
}
