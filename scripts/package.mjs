import { createHash } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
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
 */
export function noticesFor(pin, licences) {
  const lines = [
    '# Third-party notices',
    '',
    'Skipparr bundles three GPL-3.0 programs - Radarr, Sonarr and Prowlarr - unmodified, and',
    "redistributes them under their own terms. Each service's own licence file travels with it,",
    'byte for byte, under `licenses/`.',
    '',
  ];

  for (const service of SERVICES) {
    const app = pin.apps[service];
    const name = displayName(service);

    lines.push(
      `## ${name}`,
      '',
      `- Repository: https://github.com/${app.repo}`,
      `- Version: ${app.version}`,
      `- Source commit: ${app.commit}`,
      `- Windows archive: ${app.asset}`,
      `- Licence: GPL-3.0 (\`${licences[service].path}\`)`,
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
 * The whole tree: verify the pin, read what the vendor directory says, copy the five parts into
 * a staging directory beside the destination, and rename it into place.
 *
 * Everything is checked before anything is written. A missing licence, an executable the tree
 * would have nothing to start, a band an asset asked for and no directory for, or a band nobody
 * asked for all leave the build directory as they found it - and an assembled tree that is
 * already there is replaced, never layered onto, so a file a removed step left behind cannot
 * reach a user.
 */
export function assemble(pin, { root, build, runtime = null }) {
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
    renameSync(staging, target);
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }

  return { tree: target, manifest, licences };
}

/** One flag's value, or a usage refusal when the flag is there with nothing after it. */
function flag(argv, name) {
  const at = argv.indexOf(name);
  if (at === -1) return null;

  const value = argv[at + 1];
  if (typeof value !== 'string' || value === '') {
    console.error('usage: node scripts/package.mjs [--build <dir>] [--runtime <dir>]');
    process.exit(2);
  }

  return value;
}

/** The CLI: `node scripts/package.mjs [--build <dir>] [--runtime <dir>]`, the tree printed. */
function main(argv) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const build = flag(argv, '--build') ?? join(root, 'build');
  const runtimeDir = flag(argv, '--runtime');

  try {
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
  main(process.argv.slice(2));
}
