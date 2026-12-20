// The dependency that ages without an upstream: Electron.
//
// The register in `docs/plan.md` says the Electron pin is bumped on a monthly cadence whether or not
// Radarr, Sonarr or Prowlarr moved, because a pinned Electron is a pinned Chromium with a CVE calendar
// of its own. `scripts/upstream.mjs` reads the three service feeds and `.github/workflows/release.yml`
// runs it every six hours; nothing read Electron's feed, and `test/electron.test.js` proves the pin is
// exact rather than current. This module is that read.
//
// It is deliberately not a bumper. A Chromium swap is a commit that clears the selftest like any other
// release, so the product here is an answer - a version, a date, and the exit code a schedule reads -
// and the bump stays a person's commit on the day it is taken.

import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { feedClient } from './upstream.mjs';

/** The repository whose latest release the pin is measured against. */
export const REPO = 'electron/electron';

/** A version, and only a version: a range is what `test/electron.test.js` refuses in the pin. */
const EXACT = /^\d+\.\d+\.\d+$/;

/** A release tag, with or without the `v` the repository writes in front of it. */
const TAG = /^v?(\d+\.\d+\.\d+)$/;

/**
 * A question this module will not answer: a pin that is not a version, or a feed that is not a
 * release. Refused rather than guessed, for the same reason a digest mismatch is: an answer invented
 * from bytes nobody read is worse than a red run.
 */
export class DepsError extends Error {
  constructor(problem) {
    super(problem);
    this.name = 'DepsError';
  }
}

/**
 * The version `package.json` pins, which is the only place this build's Electron lives.
 *
 * A caret or a tilde here is refused rather than resolved: a range lets a rebuild pick a different
 * Chromium inside one release, which is the thing the pin exists to prevent.
 */
export function pinnedElectron(pkg) {
  const pinned = pkg?.devDependencies?.electron;

  if (typeof pinned !== 'string' || !EXACT.test(pinned)) {
    throw new DepsError(`package.json pins ${JSON.stringify(pinned)}, which is not a version`);
  }

  return pinned;
}

/** Electron's latest-release endpoint, derived from the one constant rather than stored again. */
export function latestUrl() {
  return `https://api.github.com/repos/${REPO}/releases/latest`;
}

/**
 * Three dotted numbers compared as numbers, so `45.8.10` is ahead of `45.8.9`.
 *
 * A string comparison would order those the other way and call a stale pin current for a month, which
 * is the one mistake this module exists to make impossible.
 */
export function compareVersions(a, b) {
  const left = String(a).split('.').map(Number);
  const right = String(b).split('.').map(Number);

  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] < right[index] ? -1 : 1;
  }

  return 0;
}

/**
 * Electron's latest release, read through the injected client and answered as two facts.
 *
 * The client is the same seam `scripts/fetch.mjs` and `scripts/upstream.mjs` take: `feedClient()` in
 * the CLI, a fake in the suite. Everything the payload says is checked here, so the caller never
 * holds bytes it has to trust.
 */
export async function latestElectron({ get }) {
  const url = latestUrl();

  let response;
  try {
    response = await get(url);
  } catch (error) {
    throw new DepsError(`${url} could not be reached (${error.message})`);
  }

  if (!response || !response.ok) {
    const status = response?.status === undefined ? 'nothing' : `HTTP ${response.status}`;
    throw new DepsError(`${url} answered ${status}`);
  }

  let payload;
  try {
    payload = await response.json();
  } catch (error) {
    throw new DepsError(`${url} answered bytes that are not JSON (${error.message})`);
  }

  if (payload?.draft === true || payload?.prerelease === true) {
    throw new DepsError(`${url} answered a release that is not published yet`);
  }

  const tag = TAG.exec(typeof payload?.tag_name === 'string' ? payload.tag_name : '');
  if (!tag) {
    throw new DepsError(
      `${url} answered a tag this module cannot read (${JSON.stringify(payload?.tag_name)})`,
    );
  }

  const published = typeof payload.published_at === 'string' ? payload.published_at.slice(0, 10) : null;

  return { version: tag[1], published };
}

/**
 * The pin against the feed, as the three states a schedule has to tell apart.
 *
 * `current` is the green month. `behind` is a red run naming both numbers - the pin is older than the
 * browser it ships. `ahead` is the quiet case a hand bump creates: a version taken before the feed
 * published it, which is not something to fail a cadence check over.
 */
export function cadence({ pinned, latest, published }) {
  const order = compareVersions(pinned, latest);
  const since = published ? ` (published ${published})` : '';

  if (order === 0) {
    return { state: 'current', code: 0, line: `electron  ${pinned}  is the latest release${since}` };
  }

  if (order < 0) {
    return {
      state: 'behind',
      code: 1,
      line: `electron  ${pinned} -> ${latest}${since}, so the pin is older than the feed`,
    };
  }

  return {
    state: 'ahead',
    code: 0,
    line: `electron  ${pinned}  is ahead of the feed's ${latest}${since}, so the bump is already taken`,
  };
}

/** One answer: the two versions, the state, the exit code and the line a person reads. */
export async function checkElectron(pkg, { get }) {
  const pinned = pinnedElectron(pkg);
  const { version, published } = await latestElectron({ get });

  return { pinned, latest: version, published, ...cadence({ pinned, latest: version, published }) };
}

/**
 * The CLI: `node scripts/deps.mjs` prints the answer, and `--check` is the exit code of that read -
 * 0 when the pin is the latest release, 1 when it is behind.
 */
async function main(argv) {
  const check = argv.includes('--check');
  const file = fileURLToPath(new URL('../package.json', import.meta.url));

  try {
    const pkg = JSON.parse(readFileSync(file, 'utf8'));
    const answer = await checkElectron(pkg, { get: feedClient() });

    console.log(answer.line);
    if (check) process.exitCode = answer.code;
  } catch (error) {
    if (!(error instanceof DepsError)) throw error;
    console.error(`refused: ${error.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2));
}


