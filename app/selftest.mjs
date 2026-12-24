import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { REQUIRED, boot as startLaunch, probePort } from './boot.mjs';
import { API, apiInfo, systemStatus } from './services/status.mjs';

/**
 * The application's own gate: the three services, started the way a launch starts them, read back
 * against the manifest the build carries.
 *
 * This is the module `Skipparr.exe --selftest` runs, and it is the one gate that starts the
 * application a person downloads rather than the tree an assembly step made: the vendor tree it is
 * handed is `process.resourcesPath\vendor` in a packaged build, so the executable, the asar renderer
 * and the preload beside it are proven before anything is published. `scripts/selftest.mjs` keeps
 * the tree-shaped gate the hand-pin procedure uses and imports `rowFor` and `report` from here, so
 * two gates cannot word the same verdict two ways.
 *
 * Nothing here imports Electron. A module that did would need a display to be proven, which is the
 * opposite of what a gate is for; the windowless part of `--selftest` is `app/main.mjs`'s branch,
 * and `test/selftest-app.test.js` reads that branch rather than trusting it.
 *
 * The launch, the status call and the file read are arguments, the way `boot.mjs` takes its tree, so
 * the suite drives a whole gate against fakes and never spawns a binary, seeds a directory or opens
 * a socket.
 */

/** The record the build writes beside the tree, read rather than assumed. */
export const MANIFEST = 'manifest.json';

/** Named after the argument that could not answer, the way `BootError` is. */
export class SelftestError extends Error {
  constructor(where, problem) {
    super(`${where} ${problem}`);
    this.name = 'SelftestError';
    this.where = where;
    this.problem = problem;
  }
}

/** The last line a refusal printed, which is the only line in it that says why. */
function tailOf(error) {
  return Array.isArray(error?.tail) && error.tail.length > 0 ? ` (last: ${error.tail.at(-1)})` : '';
}

/**
 * One row: what the service reported, what the manifest pinned, and whether the two agree.
 *
 * A row is false when either half is missing - a service that never answered has no version, and a
 * version that disagrees is not a pass - so the caller reads one boolean rather than two nullables.
 */
export function rowFor(service, pinned, { version = null, api = null, problem = null } = {}) {
  return { service, pinned, version, api, ok: problem === null && version === pinned, problem };
}

/**
 * The rows as lines, each naming the service, both version numbers when they disagree and the
 * API prefix the service answered at `/api`.
 */
export function report(rows) {
  return rows.map((row) => {
    const answered = row.version === null ? 'no answer' : row.version;
    const verdict = row.ok ? 'matches the pin' : `does not match the pin's ${row.pinned}`;
    const why = row.problem === null ? '' : ` (${row.problem})`;
    const prefix = row.api === null || row.api === undefined ? '' : `  api ${row.api}`;

    return `${row.service.padEnd(9)}${answered.padEnd(15)}${verdict}${why}${prefix}`;
  });
}

/**
 * The versions the manifest beside a tree pins, one per service, or a refusal.
 *
 * The manifest travels beside the vendor tree rather than at a path of its own: `scripts/package.mjs`
 * assembles `build/Skipparr/{vendor,manifest.json}` and electron-builder unpacks the same two files
 * into `resources\`, so `dirname(tree)` is the one rule that holds in a checkout and in an install
 * alike. A manifest that is missing, is not JSON, or names no version for one service is a refusal
 * rather than a gate that compares against nothing.
 */
export function readPinned(tree, { read = readFileSync } = {}) {
  if (typeof tree !== 'string' || tree === '') {
    throw new SelftestError('selftest', 'was given no tree to read a manifest beside');
  }

  const file = join(dirname(tree), MANIFEST);

  let text;
  try {
    text = read(file, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new SelftestError(MANIFEST, `is not beside ${tree}, so the tree was never assembled`);
    }

    throw new SelftestError(MANIFEST, `cannot be read (${error?.code ?? error?.message})`);
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new SelftestError(MANIFEST, `is not JSON (${error.message})`);
  }

  const apps = parsed?.apps;
  if (apps === null || typeof apps !== 'object' || Array.isArray(apps)) {
    throw new SelftestError(MANIFEST, 'names no apps, so no running version can be compared');
  }

  const pinned = {};
  for (const service of REQUIRED) {
    const version = apps[service]?.version;
    if (typeof version !== 'string' || version.trim() === '') {
      throw new SelftestError(`${MANIFEST}: ${service}`, 'names no version, so a running one cannot be compared');
    }

    pinned[service] = version;
  }

  return { file, pinned };
}

/**
 * Every supervisor a launch registered, stopped, and the ones that refused named by service.
 *
 * A stop failure is a failed gate rather than a note: a gate that leaves a service holding a port
 * has not finished the thing it was asked to prove, and the next run on the same machine would
 * find the port taken. Every stop is attempted even when one refuses, because one service that
 * will not exit is not a reason to leave the other two running.
 */
async function stopEvery(rows) {
  const failures = new Map();

  for (const row of rows) {
    if (row.supervisor === null || row.supervisor === undefined) continue;

    try {
      await row.supervisor.stop();
    } catch (error) {
      failures.set(row.service, `could not be stopped (${error.message})`);
    }
  }

  return failures;
}

/**
 * The gate itself: the three services started from a tree, each one's own version read, the verdict
 * per service, and nothing left running.
 *
 * `launch` is `boot.mjs`'s - the application's own start path, so what is proven is what a launch
 * does - and a service it could not start is a failed row rather than an exception, which is what
 * keeps the other two readable in one run. The status call is `app/services/status.mjs`'s, with the
 * API prefix coming from `API` so no caller guesses `v3` from a `v1`.
 */
export async function runAppSelftest({
  tree,
  data,
  launch = startLaunch,
  status = systemStatus,
  api = apiInfo,
  probe = probePort,
  read = readFileSync,
  log = () => {},
} = {}) {
  if (typeof data !== 'string' || data === '') {
    throw new SelftestError('selftest', 'was given no data directory to start the services against');
  }
  if (typeof launch !== 'function') {
    throw new SelftestError('selftest', 'was given no launch to start a service with');
  }
  if (typeof status !== 'function') {
    throw new SelftestError('selftest', 'was given no status call to read a service with');
  }
  if (typeof api !== 'function') {
    throw new SelftestError('selftest', 'was given no api call to read a service with');
  }

  const { pinned } = readPinned(tree, { read });

  const launched = await launch({ tree, root: data, probe });
  const rows = [];

  try {
    for (const row of launched.services) {
      if (row.state !== 'running') {
        rows.push(rowFor(row.service, pinned[row.service], { problem: row.problem ?? `was ${row.state}` }));
        continue;
      }

      let reported = null;
      let prefix = null;
      let problem = null;

      try {
        reported = await status({ port: row.port, apiKey: row.apiKey, api: API[row.service] });
        prefix = (await api({ port: row.port, apiKey: row.apiKey })).current;
        log(`${row.service} answered ${reported.version} (api ${prefix})`);
        if (prefix !== API[row.service]) {
          log(`warn      ${row.service} advertises /api ${prefix}, while this build calls ${API[row.service]}`);
        }
      } catch (error) {
        problem = `${error.message}${tailOf(error)}`;
      }

      rows.push(
        rowFor(row.service, pinned[row.service], { version: reported?.version ?? null, api: prefix, problem }),
      );
    }
  } finally {
    const failedToStop = await stopEvery(launched.services);

    for (const row of rows) {
      const problem = failedToStop.get(row.service);
      if (problem === undefined) continue;

      row.problem = row.problem === null ? problem : `${row.problem}; ${problem}`;
      row.ok = false;
    }
  }

  return { rows, ok: rows.every((row) => row.ok) };
}
