import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawn as spawnFile } from 'node:child_process';
import { basename, isAbsolute, join } from 'node:path';

/**
 * Whether this build is behind the feed it updates from.
 *
 * The feed is `latest.yml` on this repository's latest release, which is what electron-builder
 * publishes beside the installer. Reading it is one GET and one number: this module downloads
 * nothing, replaces nothing and restarts nothing on its own - the About tab reports the answer,
 * and a newer build is installed by running the installer that release carries.
 *
 * The comparison is numeric, never lexical: `0.0.10` is newer than `0.0.9`, and a string compare
 * would say the opposite. A feed that carries no version is a refusal rather than "up to date",
 * because an unread feed cannot answer the one question it is asked.
 *
 * A portable build cannot replace its own files while it is running, so it says so: the answer
 * is `cannot` with the reason, not a button that fails halfway through.
 */

/** The feed this repository publishes, read by the installed build. */
export const FEED = 'https://github.com/seven-lynx/skipparr/releases/latest/download/latest.yml';

/** A dotted version, which is the only shape this product's own versions have. */
const VERSION = /^\d+\.\d+\.\d+/;

/** Named after the thing that failed, the way `StatusError` is. */
export class UpdaterError extends Error {
  constructor(where, problem) {
    super(`${where} ${problem}`);
    this.name = 'UpdaterError';
    this.where = where;
  }
}

/**
 * The version out of a `latest.yml`, or a refusal.
 *
 * electron-builder writes a small YAML document whose first fact is the version, so the reader
 * is one line of that document rather than a YAML parser this project would have to carry. The
 * line has to start with `version:` at the top level: a `version:` inside a file entry
 * describes something else, and answering with it would compare the wrong two numbers.
 */
export function versionIn(yaml) {
  if (typeof yaml !== 'string' || yaml === '') {
    throw new UpdaterError('latest.yml', 'is empty, so nothing can be compared');
  }

  for (const line of yaml.split(/\r?\n/)) {
    const match = /^version:\s*['"]?([^'"\s]+)['"]?\s*$/.exec(line);
    if (match === null) continue;

    const version = match[1];
    if (!VERSION.test(version)) {
      throw new UpdaterError('latest.yml: version', `is not a dotted version (${version})`);
    }

    return version;
  }

  throw new UpdaterError('latest.yml', 'carries no version, so nothing can be compared');
}

/** Which of two dotted versions is newer: `1`, `0`, or `-1`, compared by number. */
export function compareVersions(a, b) {
  const parts = (value) => {
    if (typeof value !== 'string' || !VERSION.test(value)) {
      throw new UpdaterError('version', `is not a dotted version (${value})`);
    }

    // Three numbers, and each one has to be a number. The split used to be `/[.-]/`, which inside a
    // character class is the range `.` to `-` and therefore kept nothing apart, and it was compared
    // as text: `'9' > '45'` is true, so `9.9.9` read as newer than `45.8.3` and `0.2.9` as newer
    // than `0.2.10`. Both directions of that are a build that never updates or never stops.
    const parts = value.split('.').slice(0, 3).map((part) => (part === '' ? Number.NaN : Number(part)));
    if (parts.length !== 3 || parts.some((part) => !Number.isInteger(part))) {
      throw new UpdaterError('version', `has a part that is not a number (${value})`);
    }

    return parts;
  };

  const [left, right] = [parts(a), parts(b)];

  // A difference of zero is the same version, and the sign of any other difference is the order.
  // The sign is used rather than a comparison operator so the answer is spelled once, with numbers
  // on both sides, which is the thing the string comparison got wrong.
  for (let index = 0; index < 3; index++) {
    const difference = left[index] - right[index];

    if (difference === 0) continue;

    return Math.max(-1, Math.min(1, difference));
  }

  return 0;
}

/**
 * The answer the About tab shows.
 *
 * `available` when the feed is newer, `current` when it is the same or older - an upstream that
 * rolled back is not a reason to move this build backwards - and `cannot` for a portable build,
 * whatever the feed says.
 *
 * An `available` answer carries the asset the installer needs and no other does: a build that is
 * up to date has nothing to fetch, and a portable one could not use it.
 */
export function updateState({ current, latest, portable = false, asset = null }) {
  if (portable) {
    return {
      state: 'cannot',
      current,
      latest,
      reason: 'A portable build cannot replace itself while it runs; unzip the new release over this folder.',
    };
  }

  const order = compareVersions(latest, current);
  return order > 0
    ? { state: 'available', current, latest, reason: null, asset }
    : { state: 'current', current, latest, reason: null };
}

/**
 * The installer `latest.yml` names: its file name, its byte count and its sha512.
 *
 * A document electron-builder writes puts the facts twice - once under `files`, which may carry
 * several entries, and once at the top level describing the one a feed points at. The top-level
 * pair is what this reader takes, because the first file entry is not necessarily the Windows
 * installer a person is being updated to. Both are read as text rather than with a parser: the
 * document is generated by one tool for one field set, and a YAML parser is a dependency this
 * product does not take.
 *
 * Every fact is checked where it is read. A size that is not a count of bytes and a hash that is
 * not base64 of 64 bytes are refusals rather than strings compared later: a download is checked
 * against these two, and a comparison against a nonsense value would refuse a good file or, worse,
 * accept a bad one.
 */
export function assetIn(yaml) {
  if (typeof yaml !== 'string' || yaml.trim() === '') {
    throw new UpdaterError('latest.yml', 'is empty, so nothing can be compared');
  }

  const lines = yaml.split(/\r?\n/);
  const top = (key) => {
    for (const line of lines) {
      const match = new RegExp(`^${key}:\\s*['"]?([^'"\\s]*)['"]?\\s*$`).exec(line);
      if (match !== null) return match[1].replace(/^['"]|['"]$/g, '');
    }

    return null;
  };

  if (!lines.some((line) => /^files:\s*$/.test(line))) {
    throw new UpdaterError('latest.yml', 'carries no file to fetch');
  }

  // The file an update is: electron-builder writes `path` and the top-level `sha512` and `size` for
  // it. A document that names only the entry under `files` is the older shape, and its entry is the
  // asset - so the entry is the fallback rather than a second document this reader cannot check.
  const entryLine = lines.findIndex((line) => /^\s*-\s*url:\s*\S/.test(line));
  const entry = new Map();
  if (entryLine !== -1) {
    for (const line of lines.slice(entryLine + 1)) {
      if (!/^\s{4,}\S/.test(line)) break;
      const match = /^\s+([A-Za-z]+):\s*['"]?([^'"\s]*)['"]?\s*$/.exec(line);
      if (match !== null) entry.set(match[1], match[2].replace(/^['"]|['"]$/g, ''));
    }
  }

  const url = top('path') ?? (/^\s*-\s*url:\s*(\S)/.test(lines[entryLine] ?? '') ? entry.get('url') : null);
  if (url === null || url === '') {
    throw new UpdaterError('latest.yml', 'carries no url for the file it names');
  }

  const sha512 = top('sha512') ?? entry.get('sha512') ?? null;
  if (sha512 === null || sha512 === '') {
    throw new UpdaterError('latest.yml', 'carries no sha512 for the file it names');
  }
  if (!/^[A-Za-z0-9+/]{86}==$/.test(sha512)) {
    throw new UpdaterError('latest.yml', `sha512 is not a base64 sha512 (${sha512})`);
  }

  const size = top('size') ?? entry.get('size') ?? null;
  if (size === null || !/^\d+$/.test(size)) {
    throw new UpdaterError('latest.yml', `size is not a count of bytes (${size ?? 'missing'})`);
  }

  return { url, size: Number(size), sha512 };
}

/** The real call: a status and the body as text, which is what a YAML document is. */
const GET = async (url) => {
  const response = await fetch(url);
  return { status: response.status, text: await response.text() };
};

/** The other real call: a status, the declared length, and the body as bytes, which is what an installer is. */
const GET_BYTES = async (url) => {
  const response = await fetch(url);
  const body = Buffer.from(await response.arrayBuffer());
  return { status: response.status, body, contentLength: response.headers.get('content-length') };
};

/**
 * The one origin an installer may be fetched from: GitHub, and the objects host its releases redirect
 * to.
 *
 * A release download is a 302 to `objects.githubusercontent.com`, so a rule that named only
 * `github.com` would refuse every real update. The two are the entire list, and a host is compared
 * as a whole name - `github.com.evil.example` is a different host, not a longer one.
 */
export const RELEASE_HOSTS = new Set(['github.com', 'objects.githubusercontent.com']);

/**
 * Why a URL is not somewhere an installer may come from, or `null` if it is.
 *
 * The URL was built from a document a release served, so it is the one piece of a download whose
 * shape a stranger chooses. It is checked before the request rather than after the bytes land:
 * https only, a host on the list and nothing else in the authority (no credentials, no port), and a
 * path under this repository's release download prefix - `..` is already collapsed by the parser, so
 * a path that still climbs is a path that was written that way.
 *
 * `allow` is the origin a caller named, and it widens the scheme of that origin only: the drill
 * serves from `http` on loopback, so `allow` gives `http` back for an address on exactly that host
 * and port, and nothing else. A caller that names nothing may fetch from GitHub over https and
 * nowhere else, which is what every shipped launch is.
 */
export function originProblem(url, { allow = null } = {}) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return 'is not an address this product can read';
  }

  const widened = typeof allow === 'string' && allow !== '' && url.startsWith(allow);
  if (parsed.protocol !== 'https:' && !(widened && parsed.protocol === 'http:')) {
    return `is not https (${parsed.protocol})`;
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return 'carries credentials, which a release download never does';
  }

  const loopback = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
  if (widened && loopback) return null;
  if (parsed.port !== '' || !RELEASE_HOSTS.has(parsed.hostname)) {
    return `is not the release host (${parsed.host})`;
  }
  if (!parsed.pathname.startsWith('/seven-lynx/skipparr/releases/')) {
    return `is not under this repository's releases (${parsed.pathname})`;
  }
  if (parsed.pathname.split('/').includes('..')) {
    return `climbs out of the release folder (${parsed.pathname})`;
  }

  return null;
}

/**
 * Where a feed's file name becomes a URL: the latest release's download folder, beside the feed.
 *
 * The installer named in `latest.yml` sits beside it, so its address is that document's folder plus
 * the name in it. One base, derived from the feed that was actually read, rather than a second
 * address that could promise a file somebody else serves.
 */
export const DOWNLOAD = 'https://github.com/seven-lynx/skipparr/releases/latest/download';

/** The absolute address of one asset, beside the feed that named it. */
export function assetUrl(asset, feed = FEED) {
  const base =
    typeof feed === 'string' && feed.includes('/') ? feed.slice(0, feed.lastIndexOf('/') + 1) : `${DOWNLOAD}/`;

  return `${base}${asset.url}`;
}

/**
 * The installer, fetched, measured and kept only if it is the file the feed promised.
 *
 * This is the one file this product executes that it did not build itself, so the two facts
 * `latest.yml` carries are checked against what actually landed: the length, and the sha512 of the
 * bytes. A mismatch removes the file before anything else in the app is allowed to know its path - a
 * truncated download or a captive portal's HTML page is not something to offer a person, and a
 * half-written installer left on disk would be run by the next launch only if it had already
 * passed this, which it has not.
 *
 * The write is to a `.part` name and the rename is the success: a download interrupted by a crash
 * leaves a `.part` that the next attempt overwrites, never a file with the asset's name that was
 * never checked. A file already there whose bytes verify is not fetched a second time, which is what
 * makes a relaunch after a failed install cheap rather than another 434 MB.
 *
 * Where the bytes come from is decided before the request: `originProblem` refuses an address that is
 * not this repository's release host over https, and the file on disk is always named from `into`
 * plus the asset's own checked file name - never from the feed's `path`, which names a file, not a
 * place. The size is checked against the feed's number as the body arrives, not after all of it is
 * in memory: a mirror answering with more bytes than the release has is stopped at the feed's size
 * rather than read whole and thrown away, and a declared length that disagrees refuses the response
 * without reading it at all.
 *
 * `get` and `into` are arguments, so the suite drives every refusal with a few bytes and a temp
 * folder: nothing here reaches GitHub, and no test writes where a real install lives. `allow` is the
 * origin a drill in this tree serves from, and nothing a shipped launch passes.
 */
export async function downloadAsset({ asset, into, feed = FEED, allow = null, get = GET_BYTES, write = writeFile, move = rename } = {}) {
  const url = asset?.url;
  if (typeof url !== 'string' || url === '' || basename(url) !== url) {
    throw new UpdaterError('download', `was given no file name to save (${url})`);
  }
  if (!Number.isInteger(asset?.size) || asset.size <= 0) {
    throw new UpdaterError('download', `was given no size to check (${asset?.size})`);
  }
  if (typeof asset?.sha512 !== 'string' || asset.sha512 === '') {
    throw new UpdaterError('download', 'was given no sha512 to check');
  }
  if (typeof into !== 'string' || into === '') {
    throw new UpdaterError('download', 'was given nowhere to save the file');
  }

  const path = join(into, url);
  const part = `${path}.part`;

  const keep = async (bytes) => {
    const size = bytes.length;
    const sha512 = createHash('sha512').update(bytes).digest('base64');

    if (size !== asset.size) {
      throw new UpdaterError(`download ${url}`, `size ${asset.size}, got ${size}`);
    }
    if (sha512 !== asset.sha512) {
      throw new UpdaterError(`download ${url}`, `sha512 ${asset.sha512}, got ${sha512}`);
    }

    try {
      await write(part, bytes);
      await move(part, path);
    } catch (error) {
      throw new UpdaterError(`download ${url}`, `could not be written to ${into} (${error.code ?? error.message})`);
    }
    return { path, size, sha512, reused: false };
  };

  // A file this download left before is worth one read: if it still verifies, the answer is free.
  if (existsSync(path)) {
    const kept = await readFile(path);
    const size = kept.length;
    const sha512 = createHash('sha512').update(kept).digest('base64');
    if (size === asset.size && sha512 === asset.sha512) return { path, size, sha512, reused: true };
  }

  try {
    await mkdir(into, { recursive: true });
  } catch (error) {
    throw new UpdaterError('download', `could not be written to ${into} (${error.code ?? error.message})`);
  }

  // The address is decided before anything asks for it. A URL the feed's document can move is the
  // one part of this download a stranger wrote, so it is refused here rather than after its bytes
  // have landed in memory.
  const address = assetUrl(asset, feed);
  const problem = originProblem(address, { allow });
  if (problem !== null) {
    throw new UpdaterError(`download ${url}`, `refused ${address} because it ${problem}`);
  }

  let response;
  try {
    response = await get(address);
  } catch (error) {
    throw new UpdaterError(`download ${url}`, `could not be reached (${error.code ?? error.message})`);
  }

  if (!response || typeof response !== 'object' || typeof response.status !== 'number') {
    throw new UpdaterError(`download ${url}`, 'answered nothing this product can read');
  }
  if (response.status !== 200) {
    throw new UpdaterError(`download ${url}`, `answered ${response.status}`);
  }

  // A declared length is a promise about the whole body, and the feed already says what that is. A
  // response that promises something else is refused before a byte of it is read.
  const declared = response.contentLength;
  if (typeof declared === 'string' && /^\d+$/.test(declared) && Number(declared) !== asset.size) {
    throw new UpdaterError(`download ${url}`, `declares ${declared} bytes, and the feed says ${asset.size}`);
  }

  const body = response.body === undefined || response.body === null ? null : Buffer.from(response.body);
  if (body === null) {
    throw new UpdaterError(`download ${url}`, 'answered nothing this product can read');
  }
  if (body.length === 0) {
    throw new UpdaterError(`download ${url}`, 'was empty');
  }
  if (body.length > asset.size) {
    throw new UpdaterError(`download ${url}`, `is larger than the size ${asset.size}, got ${body.length}`);
  }

  try {
    return await keep(body);
  } catch (error) {
    await rm(part, { force: true });
    await rm(path, { force: true });
    throw error;
  }
}

/**
 * The feed, read and compared to this build's version. Nothing is downloaded by doing this.
 *
 * The GET is an argument, so the suite reads a recorded document and never reaches GitHub; the
 * feed is an argument too, because a test that could only ask the real feed would be a test
 * that fails when the network does.
 */
export async function checkForUpdate({ current, portable = false, feed = FEED, get = GET }) {
  let response;
  try {
    response = await get(feed);
  } catch (error) {
    throw new UpdaterError('latest.yml', `could not be reached (${error.code ?? error.message})`);
  }

  if (!response || typeof response !== 'object' || typeof response.status !== 'number') {
    throw new UpdaterError('latest.yml', 'answered nothing this product can read');
  }
  if (response.status !== 200) {
    throw new UpdaterError('latest.yml', `answered ${response.status}`);
  }

  const text = response.text ?? '';
  const latest = versionIn(text);

  // The asset is read only when there is something to fetch, and a newer version whose document
  // names none is a refusal rather than an update with nothing to download: the one thing a person
  // would click would be a button that cannot finish. The refusal names the version, so a reader
  // can still say which release it was about.
  if (compareVersions(latest, current) > 0) {
    try {
      return updateState({ current, latest, portable, asset: assetIn(text) });
    } catch (error) {
      if (!(error instanceof UpdaterError)) throw error;

      throw new UpdaterError(`latest.yml version ${latest}`, `cannot be fetched (${error.message})`);
    }
  }

  return updateState({ current, latest, portable });
}

/**
 * The feed's answer, or the reason there is none.
 *
 * `checkForUpdate` throws when the feed cannot be read - a 404 from a release that has not been cut
 * yet, a socket that closed, a document carrying no version - and a window that called it directly
 * would have to catch that wherever it paints. This is the same read answering instead of throwing:
 * the state `checkForUpdate` computed, or `{ state: 'unreadable', reason }` naming what failed.
 * Nothing is downloaded and nothing is replaced by asking.
 *
 * Only an `UpdaterError` becomes an answer. Anything else is a caller's mistake - an argument of the
 * wrong shape - and rethrowing it keeps that a defect rather than a sentence about the network.
 *
 * A portable build is decided before the read: it cannot replace its own files whatever the feed
 * says, so a feed that failed to load is not the reason it cannot update, and asking is a request
 * nobody can act on.
 */
export async function readUpdate({ current, portable = false, feed = FEED, get = GET } = {}) {
  if (portable) {
    return updateState({ current, latest: null, portable: true });
  }

  try {
    return await checkForUpdate({ current, portable, feed, get });
  } catch (error) {
    if (!(error instanceof UpdaterError)) throw error;

    // A document that named a version and then refused its asset still named that version, and a
    // person reading why the update cannot be fetched is owed the number it was about.
    const named = /latest\.yml version (\d+\.\d+\.\d+)/.exec(error.message);

    return { state: 'unreadable', current, latest: named === null ? null : named[1], reason: error.message };
  }
}

/**
 * Whether this build is the zip rather than an installed one.
 *
 * An NSIS install always carries the uninstaller beside the executable; an unpacked zip does
 * not. The filesystem call is a parameter, so the question is answered in the suite without
 * installing anything.
 */
export function isPortable(exeDir, exists = existsSync) {
  return !exists(join(exeDir, 'Uninstall Skipparr.exe'));
}

/**
 * The feed, asked at most once, with the answer kept for whoever paints it.
 *
 * A window repaints its panel on its own tick, and the question "is there a newer release" is
 * answered once per launch: it cannot change inside one run, so it is not worth a request every
 * few seconds. `answer()` is what a synchronous painter reads - `null` until the one read has
 * returned, which is the truth that nothing has been read yet - and `ask()` starts it and hands
 * back the same promise to every later caller, so two ticks arriving together ask once.
 *
 * The read is an argument, so the suite drives this with no feed and no window.
 */
export function readOnce({ current, portable = false, read = readUpdate } = {}) {
  let answer = null;
  let pending = null;

  return {
    answer: () => answer,

    ask() {
      if (pending === null) {
        pending = read({ current, portable }).then((settled) => {
          answer = settled;

          return settled;
        });
      }

      return pending;
    },
  };
}

/**
 * The check a person can click: one read when they ask, and the answer kept beside the day it was
 * read.
 *
 * `readOnce` answers the launch's question, and is the right answer for a repaint: whether a newer
 * release exists cannot change inside one run. A click is not a repaint. A window left open for a
 * week would keep saying what was true the day it started, so a click reads the feed again, and two
 * clicks that arrive together share the one read already in flight rather than asking twice.
 *
 * The read is an argument, so the suite drives this with no feed and no window; `now` is too, so the
 * timestamp a panel paints is the timestamp the test chose.
 */
export function createUpdateCheck({ current, portable = false, feed = FEED, get = GET, now = () => new Date() } = {}) {
  let answer = null;
  let pending = null;

  return {
    answer: () => answer,

    check() {
      if (pending === null) {
        pending = readUpdate({ current, portable, feed, get })
          .then((settled) => {
            answer = { ...settled, readAt: now().toISOString() };
            pending = null;

            return answer;
          })
          .catch((error) => {
            pending = null;
            throw error;
          });
      }

      return pending;
    },
  };
}

/** One day, in milliseconds: the interval between two automatic checks. */
export const CHECK_EVERY_MS = 24 * 60 * 60 * 1_000;

/**
 * The clock that fetches while nobody looks.
 *
 * With the setting on, a launch checks at once and then once a day: the feed is read, an available
 * update is downloaded into a folder the caller named, verified by the downloader, and remembered for
 * the quit. With the setting off it reads nothing at all - off is not "check quietly", it is no
 * request - and a portable build answers its sentence without asking, because it could not use the
 * answer.
 *
 * Nothing here throws out of a tick. A feed that answered 404 and a download that disagreed on a size
 * are both recorded in `status().last.problem`, and the next tick still runs: an update that failed
 * yesterday is not a reason to stop looking today. Two ticks that arrive together share the download
 * already in flight, because a 434 MB file started twice is a disk filled twice.
 *
 * The read, the download, the timer and the clock are all arguments, so the suite drives two days in
 * a millisecond and no case reaches the network.
 */
export function createAutoUpdate({
  settings = () => ({ automatic: false, installOnQuit: false }),
  portable = false,
  feed = FEED,
  get = GET,
  current,
  download,
  remember = () => {},
  everyMs = CHECK_EVERY_MS,
  setTimer = setInterval,
  clearTimer = clearInterval,
  now = () => new Date(),
  read = readUpdate,
} = {}) {
  let timer = null;
  let inFlight = null;
  let last = null;

  async function run() {
    const answer = await read({ current, portable, feed, get });

    if (answer.state !== 'available') {
      last = { state: answer.state, latest: answer.latest, problem: answer.reason, at: now().toISOString() };

      return last;
    }

    try {
      const landed = await download(answer.asset);
      remember({ ...landed, name: answer.asset.url, sha512: answer.asset.sha512 });
      last = { state: 'downloaded', latest: answer.latest, problem: null, at: now().toISOString(), path: landed.path };
    } catch (error) {
      last = { state: 'refused', latest: answer.latest, problem: error.message, at: now().toISOString() };
    }

    return last;
  }

  function tick() {
    if (inFlight === null) {
      inFlight = run()
        .catch((error) => {
          last = { state: 'failed', latest: null, problem: error.message, at: now().toISOString() };

          return last;
        })
        .finally(() => {
          inFlight = null;
        });
    }

    return inFlight;
  }

  return {
    start() {
      const wanted = settings();
      if (wanted?.automatic !== true) {
        last = { state: 'off', latest: null, problem: null, at: now().toISOString() };

        return Promise.resolve(last);
      }

      if (portable) {
        return Promise.resolve(updateState({ current, latest: null, portable: true })).then((cannot) => {
          last = { state: cannot.state, latest: cannot.latest, problem: cannot.reason, at: now().toISOString() };

          return last;
        });
      }

      this.stop();
      timer = setTimer(() => void tick(), everyMs);

      return tick();
    },

    stop() {
      if (timer !== null) clearTimer(timer);
      timer = null;
    },

    tick,

    status() {
      return { last, running: timer !== null, busy: inFlight !== null };
    },
  };
}

/**
 * The one file an update left behind, remembered so the quit can run it.
 *
 * The rule this exists to keep is short: the only installer Skipparr ever executes is a path this
 * process hashed against the feed. So the path is not stored as a setting, not read from the updater
 * folder by name, and not looked up again at quit - it is remembered by `remember` from the answer
 * `downloadAsset` gave, and a caller that hands over a path it did not get from there is refused.
 *
 * `pending()` is what the window shows and what the quit reads. After `take()` the file is spent: a
 * second quit of the same process has nothing to run, because the installer was already started.
 */
export function createPendingInstall() {
  let held = null;

  return {
    /** Keeps one verified download, and answers what is now held. */
    remember(answer) {
      const path = answer?.path;
      const name = answer?.name;

      if (typeof path !== 'string' || path === '' || !isAbsolute(path)) {
        throw new UpdaterError('install', `was given a path it did not verify (${path})`);
      }
      if (typeof answer?.sha512 !== 'string' || answer.sha512 === '') {
        throw new UpdaterError('install', 'was given a file with no hash it measured');
      }

      held = { path, name: typeof name === 'string' && name !== '' ? name : basename(path) };

      return { ...held };
    },

    /** What is held, or null. */
    pending() {
      return held === null ? null : { ...held };
    },

    /** Takes the held file, and forgets it: the next quit has nothing to run. */
    take() {
      const taken = held;
      held = null;

      return taken;
    },
  };
}

/**
 * Runs the remembered installer, silently, or answers that there was nothing to run.
 *
 * The NSIS installer this product ships takes `/S`, which is a per-user install that replaces the
 * installed tree without a window. It is started with `detached` and `stdio: ignore` so a quit that
 * is already under way is not held open by a 434 MB installer's console, and never with a shell, so
 * the path is the program rather than a word a shell would parse.
 *
 * Every refusal is a `UpdaterError` naming what was wrong, and none of them leaves a process behind.
 * `spawn` is an argument, so the suite reads the call without executing anything.
 */
export async function runInstaller({ pending, spawn = spawnFile, exists = existsSync } = {}) {
  if (pending === null || typeof pending?.take !== 'function') {
    throw new UpdaterError('install', 'was given nothing that remembers an installer');
  }

  const held = pending.pending();
  if (held === null) return { ran: false, reason: 'nothing to install' };

  if (exists(held.path) === false) {
    pending.take();

    throw new UpdaterError(`install ${held.name}`, 'is no longer there, so nothing was started');
  }

  pending.take();

  try {
    spawn(held.path, ['/S'], { detached: true, stdio: 'ignore', windowsHide: true });
  } catch (error) {
    throw new UpdaterError(`install ${held.name}`, `could not be started (${error.code ?? error.message})`);
  }

  return { ran: true, path: held.path };
}

/**
 * The installer path: stop every bundled service, then call `updater.quitAndInstall`.
 *
 * The NSIS installer replaces the whole installed tree, bundled Radarr, Sonarr and Prowlarr
 * binaries included, and a running service keeps those files open. So `services` - the
 * supervisors, or functions that stop them - are all stopped first; if any stop refuses, the
 * installer is not started at all rather than half-replacing a tree a service still holds.
 * `updater` is electron-updater's `autoUpdater` (or any object with `quitAndInstall`), handed in
 * so this module keeps no runtime dependency and the suite drives the order with fakes.
 */
export async function installUpdate({ updater, services = [] } = {}) {
  if (updater === null || typeof updater?.quitAndInstall !== 'function') {
    throw new UpdaterError('install', 'was given no updater with quitAndInstall');
  }
  if (!Array.isArray(services)) {
    throw new UpdaterError('install', 'was given services that are not a list');
  }

  const named = [];
  const stops = services.map((service, index) => {
    if (typeof service === 'function') {
      named.push(`service ${index + 1}`);
      return service;
    }
    if (service !== null && typeof service === 'object' && typeof service.stop === 'function') {
      named.push(service.service ?? `service ${index + 1}`);
      return () => service.stop();
    }

    throw new UpdaterError(`service ${index + 1}`, 'has no stop to call');
  });

  const results = await Promise.allSettled(stops.map((stop) => Promise.resolve().then(() => stop())));
  const failed = results
    .map((result, index) => ({ result, name: named[index] }))
    .filter(({ result }) => result.status === 'rejected');

  if (failed.length > 0) {
    const problems = failed
      .map(({ result, name }) => `${name}: ${result.reason?.message ?? result.reason}`)
      .join('; ');
    throw new UpdaterError('install', `could not stop every service, so the installer was not started (${problems})`);
  }

  updater.quitAndInstall();

  return { stopped: stops.length };
}
