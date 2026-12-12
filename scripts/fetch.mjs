import { createHash } from 'node:crypto';
import {
  copyFileSync,
  createReadStream,
  createWriteStream,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { SERVICES, readPin } from './upstream.mjs';

/**
 * The downloader, and the digest check it refuses to skip.
 *
 * `upstream.json` says which bytes are wanted. This module fetches exactly those bytes and
 * hashes them before the archive is allowed anywhere near `vendor/`: a pin whose digest and
 * whose download disagree is a refusal, not a warning, because the build would otherwise ship
 * whatever a redirect, a proxy or a moved tag happened to serve.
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

/** The CLI: `node scripts/fetch.mjs [--dir <path>]`, verified archives into `--dir`. */
async function main(argv) {
  const at = argv.indexOf('--dir');
  const dir =
    at === -1
      ? fileURLToPath(new URL('../vendor/.downloads', import.meta.url))
      : argv[at + 1];

  if (typeof dir !== 'string' || dir === '') {
    console.error('usage: node scripts/fetch.mjs [--dir <path>]');
    process.exit(2);
  }

  try {
    const pin = readPin(fileURLToPath(new URL('../upstream.json', import.meta.url)));
    const paths = await downloadAll(pin, { dir, get: fetch, log: (line) => console.log(line) });
    for (const path of paths) console.log(path);
  } catch (error) {
    if (!(error instanceof FetchError)) throw error;
    console.error(`refused: ${error.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2));
}
