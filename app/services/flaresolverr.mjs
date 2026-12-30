import { createHash } from 'node:crypto';
import {
  closeSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { inflateRawSync } from 'node:zlib';

/**
 * FlareSolverr as Skipparr's optional fourth service: its pin and the installer that fetches,
 * verifies and unpacks it on demand.
 *
 * The pin lives beside this module and never in `upstream.json`, because that file drives the
 * release pipeline for the three bundled services. FlareSolverr is installed only when a user
 * turns it on: the binary goes under the app data directory, the download is hashed against the
 * pin before a byte is unpacked, and a digest that disagrees leaves nothing behind.
 *
 * The fetch client and the two roots are arguments, so the suite hands in a fake response and a
 * scratch directory and never reaches the network or `%LOCALAPPDATA%`.
 */

/** The archive the pinned release publishes, read from the file beside this module. */
const PIN_FILE = new URL('./flaresolverr.json', import.meta.url);

/** The executable name the archive carries and the supervisor starts. */
export const EXECUTABLE = 'flaresolverr.exe';

const REPO = /^[\w.-]+\/[\w.-]+$/;
const VERSION = /^\d+\.\d+\.\d+$/;
const SHA256 = /^[0-9a-f]{64}$/;
// A release asset is one file name: letters, digits, and the few separators a publisher uses. No
// slash, no backslash, no colon, no space, so an `asset` read from a file can move which file of a
// release is fetched and never which origin it comes from.
const ASSET = /^[A-Za-z0-9][\w.+-]*$/;

/** The one origin the installer talks to. Spelled once; the pin's fields choose a path under it. */
const ORIGIN = 'https://github.com';

/** Named after the field or step that refused, the way `FetchError` is. */
export class FlaresolverrError extends Error {
  constructor(where, problem, details = {}) {
    super(`${where}: ${problem}`);
    this.name = 'FlaresolverrError';
    this.where = where;
    Object.assign(this, details);
  }
}

/** The bytes we got are not the bytes the pin describes; both digests travel with the refusal. */
export class DigestError extends FlaresolverrError {
  constructor(expected, actual) {
    super('flaresolverr', `sha256 ${actual} does not match the pin's ${expected}`);
    this.name = 'DigestError';
    this.expected = expected;
    this.actual = actual;
  }
}

/** A pin whose fields cannot be read is a refusal rather than a download of guessed bytes. */
export function validatePin(fields) {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
    throw new FlaresolverrError('flaresolverr pin', 'is not an object');
  }
  if (typeof fields.repo !== 'string' || !REPO.test(fields.repo)) {
    throw new FlaresolverrError('flaresolverr pin repo', `is not an "owner/name" repository (${fields.repo})`);
  }
  if (typeof fields.version !== 'string' || !VERSION.test(fields.version)) {
    throw new FlaresolverrError('flaresolverr pin version', `is not three dotted numbers (${fields.version})`);
  }
  if (typeof fields.asset !== 'string' || !fields.asset.endsWith('.zip')) {
    throw new FlaresolverrError('flaresolverr pin asset', `is not a .zip archive (${fields.asset})`);
  }
  if (!ASSET.test(fields.asset)) {
    throw new FlaresolverrError(
      'flaresolverr pin asset',
      `is not a plain file name (${JSON.stringify(fields.asset)})`,
    );
  }
  if (typeof fields.sha256 !== 'string' || !SHA256.test(fields.sha256)) {
    throw new FlaresolverrError('flaresolverr pin sha256', `is not 64 lowercase hex characters (${fields.sha256})`);
  }

  return fields;
}

/** The pin, read fresh from beside this module and validated. */
export function readPin(file = PIN_FILE) {
  let fields;
  try {
    fields = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new FlaresolverrError('flaresolverr pin', `cannot be read (${error.message})`);
  }

  return validatePin(fields);
}

/**
 * The release URL is a pure function of the pin, so no fourth copy can disagree with it - and the
 * origin is a literal, proven by parsing the result back before it is handed to the client. A pin
 * read from a file on disk chooses the path under `github.com` and nothing else: `repo`, `version`
 * and `asset` are each validated, so a hand-edited pin that tried to move the request elsewhere is
 * refused here rather than trusted by the fetch that follows.
 */
export function assetUrl(pin = readPin()) {
  const { repo, version, asset } = validatePin(pin);
  const url = `${ORIGIN}/${repo}/releases/download/v${version}/${asset}`;
  const parsed = new URL(url);
  if (parsed.origin !== ORIGIN) {
    throw new FlaresolverrError('flaresolverr pin url', `is not on ${ORIGIN} (${parsed.origin})`);
  }

  return parsed.href;
}

/** The directory the installed binary lives in, under the app data root. */
export function installDir(root) {
  if (typeof root !== 'string' || root === '') {
    throw new FlaresolverrError('flaresolverr install', 'was given no app data root');
  }

  return join(root, 'data', 'flaresolverr');
}

/** The sha256 of a file's bytes, lowercase hex, streamed so a large archive is never held. */
export async function sha256File(file) {
  const hash = createHash('sha256');
  await pipeline(createReadStream(file), hash);
  return hash.digest('hex');
}

/** Zip markers this extractor reads; anything else is refused rather than half-unpacked. */
const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const STORED = 0;
const DEFLATED = 8;

function readAt(fd, position, length, file) {
  const buffer = Buffer.alloc(length);
  const read = readSync(fd, buffer, 0, length, position);
  if (read !== length) {
    throw new FlaresolverrError(file, `ends before the ${length} bytes it says are at ${position}`);
  }
  return buffer;
}

/** An entry name that could escape the destination is refused before a file is created. */
function entryName(raw, file) {
  const name = raw.toString('utf8');
  if (name === '') throw new FlaresolverrError(file, 'holds an entry with no name');
  if (name.includes('\\')) throw new FlaresolverrError(name, 'uses a backslash, so its path is ambiguous');
  if (name.startsWith('/') || /^[a-zA-Z]:/.test(name)) {
    throw new FlaresolverrError(name, 'is an absolute path');
  }
  if (name.split('/').some((part) => part === '..' || part === '.')) {
    throw new FlaresolverrError(name, 'climbs out of the directory it would be written to');
  }

  return name;
}

function isDirectory(name, external) {
  if (name.endsWith('/')) return true;
  if (((external >>> 16) & 0o170000) === 0o040000) return true;
  return (external & 0x10) !== 0;
}

/** Every entry an archive holds, read from its central directory without loading the archive. */
export function zipEntries(file) {
  const size = statSync(file).size;
  const fd = openSync(file, 'r');

  try {
    const tail = Math.min(size, 22 + 0xffff);
    const end = readAt(fd, size - tail, tail, file);

    let at = -1;
    for (let i = end.length - 22; i >= 0; i -= 1) {
      if (end.readUInt32LE(i) === EOCD) {
        at = i;
        break;
      }
    }
    if (at === -1) throw new FlaresolverrError(file, 'has no end of central directory, so it is not a zip');

    const count = end.readUInt16LE(at + 10);
    const directorySize = end.readUInt32LE(at + 12);
    const directoryAt = end.readUInt32LE(at + 16);
    if (count === 0xffff || directoryAt === 0xffffffff) {
      throw new FlaresolverrError(file, 'is a zip64 archive, which this extractor does not read');
    }

    const directory = readAt(fd, directoryAt, directorySize, file);
    const entries = [];
    let cursor = 0;

    while (entries.length < count) {
      if (cursor + 46 > directory.length) {
        throw new FlaresolverrError(file, `stops after ${entries.length} of the ${count} entries it index-counts`);
      }
      if (directory.readUInt32LE(cursor) !== CENTRAL) {
        throw new FlaresolverrError(file, `has an unreadable central directory record at ${cursor}`);
      }

      const method = directory.readUInt16LE(cursor + 10);
      const compressed = directory.readUInt32LE(cursor + 20);
      const unpacked = directory.readUInt32LE(cursor + 24);
      const nameLength = directory.readUInt16LE(cursor + 28);
      const extraLength = directory.readUInt16LE(cursor + 30);
      const commentLength = directory.readUInt16LE(cursor + 32);
      const external = directory.readUInt32LE(cursor + 38);
      const offset = directory.readUInt32LE(cursor + 42);
      const name = entryName(directory.subarray(cursor + 46, cursor + 46 + nameLength), file);

      cursor += 46 + nameLength + extraLength + commentLength;
      entries.push({ name, method, compressed, size: unpacked, offset, directory: isDirectory(name, external) });
    }

    return entries;
  } finally {
    closeSync(fd);
  }
}

/** One entry's bytes, inflated when the archive deflated it. */
export function readZipEntry(file, entry) {
  if (entry.method !== STORED && entry.method !== DEFLATED) {
    throw new FlaresolverrError(entry.name, `is compressed with method ${entry.method}, which this extractor does not read`);
  }

  const fd = openSync(file, 'r');
  try {
    const header = readAt(fd, entry.offset, 30, file);
    if (header.readUInt32LE(0) !== LOCAL) {
      throw new FlaresolverrError(entry.name, 'has no local header where the central directory said it would');
    }

    const at = entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
    const bytes = readAt(fd, at, entry.compressed, file);
    return entry.method === STORED ? bytes : inflateRawSync(bytes);
  } finally {
    closeSync(fd);
  }
}

/**
 * A single top-level directory to strip, when every entry shares it, or `''` to keep the layout.
 *
 * Upstream zips a release under one directory, which is an artefact of its build and not the
 * layout the supervisor reads. A root-level exe beside a support directory keeps its layout, and
 * the exe is looked up at whatever root remains.
 */
function stripRoot(entries) {
  const tops = new Set();
  let rooted = false;

  for (const entry of entries) {
    const parts = entry.name.split('/');
    if (parts.length > 1) tops.add(parts[0]);
    else if (!entry.directory) rooted = true;
  }

  const names = [...tops].sort();
  if (names.length === 1 && !rooted) return names[0];

  return '';
}

/**
 * A verified archive unpacked into `dir`, staging beside it and renaming once the exe is there.
 *
 * A refusal or a crash leaves the previous install whole; nothing is created in `dir` until the
 * exe has been written. Returns the executable path the supervisor will start.
 */
export function extract(archive, dir) {
  const entries = zipEntries(archive);
  const root = stripRoot(entries);
  const staging = `${dir}.staging`;

  rmSync(staging, { recursive: true, force: true });
  mkdirSync(dirname(dir), { recursive: true });
  mkdirSync(staging, { recursive: true });

  try {
    for (const entry of entries) {
      const relative = root === '' ? entry.name : entry.name.slice(root.length + 1);
      if (relative === '') continue;

      const target = join(staging, ...relative.split('/'));
      if (entry.directory) {
        mkdirSync(target, { recursive: true });
        continue;
      }

      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, readZipEntry(archive, entry));
    }

    const binary = join(staging, EXECUTABLE);
    if (!existsSync(binary) || !statSync(binary).isFile()) {
      const where = root === '' ? 'the archive' : `${root}/`;
      throw new FlaresolverrError(
        'flaresolverr',
        `archive carries no ${EXECUTABLE} at the root of ${where}, so the supervisor would have nothing to start`,
      );
    }

    rmSync(dir, { recursive: true, force: true });
    renameSync(staging, dir);
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }

  return join(dir, EXECUTABLE);
}

/**
 * Ensures the pinned binary is installed, downloading and verifying it only when missing.
 *
 * An existing `flaresolverr.exe` is returned untouched: a second call is the same install, not a
 * second 360 MB download. New bytes go to a scratch directory outside the destination, are hashed
 * there, and the destination is only created once the digest matched.
 */
export async function ensureInstall({
  root,
  dir,
  pin = readPin(),
  get = fetch,
  tmp = tmpdir(),
  log = () => {},
} = {}) {
  const target = dir ?? installDir(root);
  const exe = join(target, EXECUTABLE);

  if (existsSync(exe)) return { installed: false, dir: target, exe, version: pin.version };

  mkdirSync(tmp, { recursive: true });
  const scratch = mkdtempSync(join(tmp, 'skipparr-flaresolverr-'));
  const url = assetUrl(pin);

  try {
    log(`fetching flaresolverr ${pin.version} (${pin.asset})`);

    let response;
    try {
      response = await get(url);
    } catch (error) {
      throw new FlaresolverrError('flaresolverr', `${url} could not be reached (${error.message})`);
    }

    if (!response || !response.ok) {
      const status = response?.status === undefined ? 'nothing' : `HTTP ${response.status}`;
      throw new FlaresolverrError('flaresolverr', `${url} answered ${status}`);
    }

    const part = join(scratch, pin.asset);
    await pipeline(Readable.fromWeb(response.body), createWriteStream(part));

    const actual = await sha256File(part);
    if (actual !== pin.sha256) throw new DigestError(pin.sha256, actual);

    const installed = extract(part, target);
    return { installed: true, dir: target, exe: installed, version: pin.version };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
