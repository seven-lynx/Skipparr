import { existsSync } from 'node:fs';
import { join } from 'node:path';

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

    return value.split(/[.-]/).slice(0, 3).map(Number);
  };

  const [left, right] = [parts(a), parts(b)];

  for (let index = 0; index < 3; index++) {
    if (left[index] !== right[index]) return left[index] > right[index] ? 1 : -1;
  }

  return 0;
}

/**
 * The answer the About tab shows.
 *
 * `available` when the feed is newer, `current` when it is the same or older - an upstream that
 * rolled back is not a reason to move this build backwards - and `cannot` for a portable build,
 * whatever the feed says.
 */
export function updateState({ current, latest, portable = false }) {
  if (portable) {
    return {
      state: 'cannot',
      current,
      latest,
      reason: 'A portable build cannot replace itself while it runs; unzip the new release over this folder.',
    };
  }

  const order = compareVersions(latest, current);
  return { state: order > 0 ? 'available' : 'current', current, latest, reason: null };
}

/** The real call: a status and the body as text, which is what a YAML document is. */
const GET = async (url) => {
  const response = await fetch(url);
  return { status: response.status, text: await response.text() };
};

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

  return updateState({ current, latest: versionIn(response.text ?? ''), portable });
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

    return { state: 'unreadable', current, latest: null, reason: error.message };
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
