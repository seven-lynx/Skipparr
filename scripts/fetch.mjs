import { createHash } from 'node:crypto';
import {
  closeSync,
  copyFileSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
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
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inflateRawSync } from 'node:zlib';

import { pause, renameIntoPlace } from './rename.mjs';
import { EXECUTABLES, SERVICES, readPin } from './upstream.mjs';

/**
 * The downloader, the digest check it refuses to skip, and the extractor that puts a verified
 * archive where the supervisor reads it.
 *
 * `upstream.json` says which bytes are wanted. This module fetches exactly those bytes and
 * hashes them before the archive is allowed anywhere near `vendor/`: a pin whose digest and
 * whose download disagree is a refusal, not a warning, because the build would otherwise ship
 * whatever a redirect, a proxy or a moved tag happened to serve.
 *
 * Extraction is the second half. The archives carry one top-level directory - `Radarr/` -
 * which is an artefact of how upstream zips a release, not a layout this product wants, so it
 * is stripped and `vendor/<service>/<Service>.exe` becomes the path every later phase reads.
 * The zip is read here rather than through a tool on the PATH, because a build step that
 * depends on what a machine happens to have installed is a build step that fails on a clean
 * runner.
 *
 * The HTTP client is injected, so the suite's bad-bytes case is a fake response and not a
 * network call. The scratch file lives outside `vendor/` - the destination directory is not
 * created until a digest has matched.
 */

/**
 * A refusal that names the service it belongs to, so a build log reads
 * `radarr: ... answered 404` rather than `fetch failed`.
 */
export class FetchError extends Error {
  constructor(service, problem) {
    super(`${service}: ${problem}`);
    this.name = 'FetchError';
    this.service = service;
  }
}

/**
 * The bytes we got are not the bytes the pin describes. Both digests travel with the error:
 * the expected one is what a maintainer compares against the release page, the actual one is
 * what tells them whether they got a redirect, a partial file or the wrong asset.
 */
export class DigestError extends FetchError {
  constructor(service, expected, actual) {
    super(service, `sha256 ${actual} does not match the pin's ${expected}`);
    this.name = 'DigestError';
    this.expected = expected;
    this.actual = actual;
  }
}

/**
 * An archive this product will not extract: a layout it cannot account for, a compression
 * method it does not read, or an entry that would land outside the directory it was given.
 * Named like the other refusals, so a build log says which rule refused which archive.
 */
export class VendorError extends Error {
  constructor(where, problem) {
    super(`${where}: ${problem}`);
    this.name = 'VendorError';
    this.where = where;
  }
}

/**
 * The release URL of a pinned archive, derived rather than stored.
 *
 * The pin carries `repo`, `version` and `asset`, and GitHub's download URL is a pure function
 * of those three. A fourth copy in `upstream.json` could disagree with the other three.
 */
export function assetUrl(app) {
  return `https://github.com/${app.repo}/releases/download/v${app.version}/${app.asset}`;
}

/** The sha256 of a file's bytes, lowercase hex. Streamed, so a 100 MB archive is never held. */
export async function sha256File(file) {
  const hash = createHash('sha256');
  await pipeline(createReadStream(file), hash);
  return hash.digest('hex');
}

/**
 * One pinned archive: download it to a scratch directory outside `dir`, hash it, and only a
 * match moves it into `dir`.
 *
 * The order is the whole point. A mismatch throws `DigestError` from inside the `try`, the
 * `finally` unlinks the scratch directory, and `dir` has not been created - so a refused
 * download leaves no file behind and no half-written archive is ever mistaken for the real
 * one. `tmp` is a parameter because a caller that knows its volumes can keep the scratch file
 * on the destination's, which turns the final `rename` into a move instead of a copy.
 */
export async function downloadAsset(service, app, { dir, get, tmp = tmpdir() }) {
  const url = assetUrl(app);

  let response;
  try {
    response = await get(url);
  } catch (error) {
    throw new FetchError(service, `${url} could not be reached (${error.message})`);
  }

  if (!response || !response.ok) {
    const status = response?.status === undefined ? 'nothing' : `HTTP ${response.status}`;
    throw new FetchError(service, `${url} answered ${status}`);
  }

  mkdirSync(tmp, { recursive: true });
  const scratch = mkdtempSync(join(tmp, 'skipparr-fetch-'));
  const part = join(scratch, app.asset);

  try {
    await pipeline(Readable.fromWeb(response.body), createWriteStream(part));

    const actual = await sha256File(part);
    if (actual !== app.sha256) throw new DigestError(service, app.sha256, actual);

    mkdirSync(dir, { recursive: true });
    const dest = join(dir, app.asset);
    try {
      renameSync(part, dest);
    } catch (error) {
      // A scratch directory on another volume cannot be renamed onto this one.
      if (error.code !== 'EXDEV') throw error;
      copyFileSync(part, dest);
    }

    return dest;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * All three pinned archives, in the pin's order, stopping at the first refusal.
 *
 * A bad radarr digest means the build is over: downloading sonarr and prowlarr as well would
 * spend three minutes and 300 MB to arrive at the same exit code.
 */
export async function downloadAll(pin, { dir, get, tmp, log = () => {} }) {
  const paths = [];

  for (const service of SERVICES) {
    const app = pin.apps[service];
    log(`fetching ${service} ${app.version} (${app.asset})`);
    paths.push(await downloadAsset(service, app, { dir, get, tmp }));
  }

  return paths;
}

/**
 * The zip markers this extractor reads. A .NET release archive is a deflate zip under 4 GB,
 * and anything outside that is a refusal rather than a guess: a reader that quietly wrote the
 * wrong bytes would put a broken service in `vendor/` under a good digest.
 */
const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const STORED = 0;
const DEFLATED = 8;

/** `length` bytes at `position`, or a refusal when the file is shorter than its headers claim. */
function readAt(fd, position, length, file) {
  const buffer = Buffer.alloc(length);
  const read = readSync(fd, buffer, 0, length, position);
  if (read !== length) {
    throw new VendorError(file, `ends before the ${length} bytes it says are at ${position}`);
  }
  return buffer;
}

/**
 * The archive's own name for an entry, refused when it would escape the destination.
 *
 * An archive is bytes from someone else's build, so its names are input and not a promise: a
 * `../` segment writes outside `vendor/`, an absolute path ignores the destination entirely,
 * and a backslash means one path to the writer and another to Windows. All three are refused
 * before a single file is created.
 */
function entryName(raw, file) {
  const name = raw.toString('utf8');

  if (name === '') throw new VendorError(file, 'holds an entry with no name');
  if (name.includes('\\')) throw new VendorError(name, 'uses a backslash, so its path is ambiguous');
  if (name.startsWith('/') || /^[a-zA-Z]:/.test(name)) {
    throw new VendorError(name, 'is an absolute path');
  }
  if (name.split('/').some((part) => part === '..' || part === '.')) {
    throw new VendorError(name, 'climbs out of the directory it would be written to');
  }

  return name;
}

/** A directory entry, by its trailing slash, its Unix mode or the MS-DOS attribute. */
function isDirectory(name, external) {
  if (name.endsWith('/')) return true;
  if (((external >>> 16) & 0o170000) === 0o040000) return true;
  return (external & 0x10) !== 0;
}

/**
 * Every entry an archive holds, read from its central directory.
 *
 * The central directory is the archive's index - names, methods and offsets in one place at
 * the end - which is why the whole 130 MB archive is never held to list it. Zip64 and a
 * method other than stored or deflated are refused rather than half-read.
 */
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
    if (at === -1) throw new VendorError(file, 'has no end of central directory, so it is not a zip');

    const count = end.readUInt16LE(at + 10);
    const directorySize = end.readUInt32LE(at + 12);
    const directoryAt = end.readUInt32LE(at + 16);
    if (count === 0xffff || directoryAt === 0xffffffff) {
      throw new VendorError(file, 'is a zip64 archive, which this extractor does not read');
    }

    const directory = readAt(fd, directoryAt, directorySize, file);
    const entries = [];
    let cursor = 0;

    while (entries.length < count) {
      if (cursor + 46 > directory.length) {
        throw new VendorError(file, `stops after ${entries.length} of the ${count} entries it index-counts`);
      }
      if (directory.readUInt32LE(cursor) !== CENTRAL) {
        throw new VendorError(file, `has an unreadable central directory record at ${cursor}`);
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

/**
 * One entry's bytes, inflated when the archive deflated it.
 *
 * The length comes from the central directory and the start from the entry's own local
 * header, because the two headers can disagree about the name and extra field and only the
 * local one says where the data actually begins.
 */
export function readZipEntry(file, entry) {
  if (entry.method !== STORED && entry.method !== DEFLATED) {
    throw new VendorError(`${file}: ${entry.name}`, `is compressed with method ${entry.method}, which this extractor does not read`);
  }

  const fd = openSync(file, 'r');
  try {
    const header = readAt(fd, entry.offset, 30, file);
    if (header.readUInt32LE(0) !== LOCAL) {
      throw new VendorError(entry.name, 'has no local header where the central directory said it would');
    }

    const at = entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
    const bytes = readAt(fd, at, entry.compressed, file);
    return entry.method === STORED ? bytes : inflateRawSync(bytes);
  } finally {
    closeSync(fd);
  }
}

/**
 * The single top-level directory an archive carries, which extraction strips.
 *
 * `Radarr/` is how upstream zips a release, and it is not the layout this product wants: the
 * supervisor reads `vendor/radarr/Radarr.exe`. One directory is stripped, an archive that is
 * already flat is left alone, and anything else is a refusal - two top-level directories, or a
 * file beside one, means the exe's path would be a guess.
 */
export function serviceRoot(entries) {
  const tops = new Set();
  const atRoot = [];

  for (const entry of entries) {
    const [top, ...rest] = entry.name.split('/');
    if (rest.length === 0) {
      if (!entry.directory) atRoot.push(entry.name);
      continue;
    }
    tops.add(top);
  }

  const names = [...tops].sort();

  if (names.length === 0) return '';
  if (atRoot.length > 0) {
    throw new VendorError('archive', `holds ${atRoot[0]} beside ${names.join(', ')}, so its layout is not one this extractor reads`);
  }
  if (names.length > 1) {
    throw new VendorError('archive', `holds ${names.length} top-level directories (${names.join(', ')}), so the exe's path would be a guess`);
  }

  return names[0];
}

/**
 * A verified archive into `dir`, with upstream's top-level directory stripped.
 *
 * Extraction writes into a staging directory beside the destination and renames it into place
 * once the exe is there, so a refusal or a crash leaves the previous install whole rather than
 * half replaced. That rename goes through `renameIntoPlace`, because Windows answers `EPERM`
 * while a scanner or an indexer still holds the directory the extraction just closed - the same
 * lock `assemble` meets, and the reason a green suite went red on 2026-12-30. The returned `exe`
 * is the path the supervisor will start.
 */
export function extractService(service, archive, dir, { rename = renameSync, wait = pause } = {}) {
  const exe = EXECUTABLES[service];
  if (exe === undefined) throw new VendorError(service, 'is not one of the three services');

  const entries = zipEntries(archive);
  const root = serviceRoot(entries);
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

    const binary = join(staging, exe);
    if (!existsSync(binary) || !statSync(binary).isFile()) {
      const where = root === '' ? 'the archive' : `${root}/`;
      throw new VendorError(service, `carries no ${exe} at the root of ${where}, so the supervisor would have nothing to start`);
    }

    rmSync(dir, { recursive: true, force: true });
    renameIntoPlace(staging, dir, { rename, wait });
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }

  return { dir, exe: join(dir, exe) };
}

/**
 * All three pinned archives fetched, verified and extracted under `root/<service>`.
 *
 * The digest still runs before anything is unpacked: `downloadAsset` writes the archive into a
 * scratch directory this function owns, and a refused digest ends the walk with `root` not
 * created. Each archive leaves with its scratch directory, because the extracted tree is what
 * the product ships and the 130 MB zip is not.
 */
export async function installAll(pin, { root, get, tmp = tmpdir(), log = () => {} }) {
  mkdirSync(tmp, { recursive: true });
  const installed = [];

  for (const service of SERVICES) {
    const app = pin.apps[service];
    const scratch = mkdtempSync(join(tmp, 'skipparr-install-'));

    try {
      log(`fetching ${service} ${app.version} (${app.asset})`);
      const archive = await downloadAsset(service, app, { dir: scratch, get, tmp });
      log(`extracting ${service} ${app.asset}`);
      installed.push(extractService(service, archive, join(root, service)));
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }

  return installed;
}

/** The CLI: `node scripts/fetch.mjs [--dir <root>]`, each service extracted under `--dir`. */
async function main(argv) {
  const at = argv.indexOf('--dir');
  const root = at === -1 ? fileURLToPath(new URL('../vendor', import.meta.url)) : argv[at + 1];

  if (typeof root !== 'string' || root === '') {
    console.error('usage: node scripts/fetch.mjs [--dir <root>]');
    process.exit(2);
  }

  try {
    const pin = readPin(fileURLToPath(new URL('../upstream.json', import.meta.url)));
    const installed = await installAll(pin, { root, get: fetch, log: (line) => console.log(line) });
    for (const { exe } of installed) console.log(exe);
  } catch (error) {
    if (!(error instanceof FetchError) && !(error instanceof VendorError)) throw error;
    console.error(`refused: ${error.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2));
}
