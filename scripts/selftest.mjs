import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { prepareService } from '../app/services/layout.mjs';
import { report, rowFor } from '../app/selftest.mjs';
import { API, apiInfo, ping, systemStatus } from '../app/services/status.mjs';
import { createSupervisor } from '../app/services/supervisor.mjs';
import { PackageError, readManifest } from './package.mjs';
import { SERVICES } from './upstream.mjs';

export { report, rowFor };

/**
 * The gate a build passes before anything is published: three services, from the packaged tree,
 * headless, each one's own version read back and compared to the pin the manifest carries.
 *
 * This is the only place in the project where the real binaries run. The suite never starts a
 * service, but a release that has not been started has not been proven, so the release job runs
 * this file between the build and the tag. Everything it reads is the service's own answer -
 * `/ping` for "listening", `/api/vN/system/status` for "this is the version I am running" - and
 * nothing here reads a database or a config file for a number it could be told wrongly.
 *
 * A disagreement exits non-zero and names the service, because the caller is a workflow whose
 * next step publishes: an exit code is the only claim it can read. The data directories live in
 * a scratch directory, so a gate run on a person's machine cannot touch their own install, and
 * every service this file started is stopped before it returns - including when a later one
 * fails.
 */

/** Answers `free` unless something is already listening, which is all a gate needs to know. */
function probePort(port) {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port });
    socket.setTimeout(500);

    socket.once('connect', () => {
      socket.destroy();
      resolve('taken');
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolve('taken');
    });
    socket.once('error', () => resolve('free'));
  });
}

/**
 * One row: what the service reported, what the manifest pinned, and whether the two agree - and
 * the line it prints. `rowFor` and `report` live in `app/selftest.mjs` because the application's own
 * gate (`Skipparr.exe --selftest`) reads the same manifest and must word the verdict the same way;
 * this file re-exports them so a caller of the tree-shaped gate keeps one import.
 */

/**
 * The three services, started in the pin's order and read back, one row each.
 *
 * A service that cannot be prepared or started, or that answers a version other than the pin's,
 * is a failed row and the walk continues: a caller wants every disagreement in one run rather
 * than the first one. Whatever started is stopped in a `finally`, and a stop that failed is a
 * failed row too - a gate that leaves a service holding a port is not one a release may pass.
 *
 * `get` is a seam, not a default: omit it and the status module makes its own loopback call,
 * which answers `{ status, body }` already parsed. A caller that hands in `fetch` instead hands
 * in a `Response`, whose `body` is a stream, and every ping then reads as "not yet" until the
 * deadline - which is a gate that fails a healthy build, the worst failure this file can have.
 */
export async function runSelftest({
  tree,
  data,
  get,
  prepare = prepareService,
  supervisor = createSupervisor,
  probe = probePort,
  log = () => {},
}) {
  const manifest = readManifest(tree);
  const rows = [];

  for (const service of SERVICES) {
    const app = manifest.apps[service];
    const exe = join(tree, ...app.exe.split('/'));

    if (!existsSync(exe)) {
      rows.push(rowFor(service, app.version, { problem: `the packaged tree holds no ${app.exe}` }));
      continue;
    }

    let started = null;
    let reported = null;
    let prefix = null;
    let problem = null;

    try {
      const prepared = await prepare({ service, root: data, probe });
      started = supervisor({
        service,
        exe,
        dir: prepared.dir,
        port: prepared.port,
        ping: (port) => ping({ port, get }),
      });

      log(`starting ${service} ${app.version} on port ${prepared.port}`);
      await started.start();
      reported = await systemStatus({ port: prepared.port, apiKey: prepared.apiKey, api: API[service], get });
      prefix = (await apiInfo({ port: prepared.port, apiKey: prepared.apiKey, get })).current;
      log(`${service} answered ${reported.version} (api ${prefix})`);
      if (prefix !== API[service]) {
        log(`warn      ${service} advertises /api ${prefix}, while this build calls ${API[service]}`);
      }
    } catch (error) {
      const tail = Array.isArray(error.tail) && error.tail.length > 0 ? ` (last: ${error.tail.at(-1)})` : '';
      problem = `${error.message}${tail}`;
    } finally {
      if (started !== null) {
        try {
          await started.stop();
        } catch (error) {
          const stopped = `could not be stopped (${error.message})`;
          problem = problem === null ? stopped : `${problem}; ${stopped}`;
        }
      }
    }

    rows.push(rowFor(service, app.version, { version: reported?.version ?? null, api: prefix, problem }));
  }

  return { rows, ok: rows.every((row) => row.ok) };
}

/** One flag's value, or a usage refusal when the flag is there with nothing after it. */
function flag(argv, name) {
  const at = argv.indexOf(name);
  if (at === -1) return null;

  const value = argv[at + 1];
  if (typeof value !== 'string' || value === '') {
    console.error('usage: node scripts/selftest.mjs [--tree <dir>] [--data <dir>]');
    process.exit(2);
  }

  return value;
}

/** The CLI: `node scripts/selftest.mjs [--tree <dir>] [--data <dir>]`, exit 0 only on agreement. */
async function main(argv) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const tree = flag(argv, '--tree') ?? join(root, 'build', 'Skipparr');
  const named = flag(argv, '--data');
  const data = named ?? mkdtempSync(join(tmpdir(), 'skipparr-selftest-'));

  try {
    const { rows, ok } = await runSelftest({ tree, data, log: (line) => console.log(line) });
    for (const line of report(rows)) console.log(line);

    if (!ok) {
      const failed = rows.filter((row) => !row.ok).map((row) => row.service);
      console.error(`selftest failed: ${failed.join(', ')}`);
      process.exitCode = 1;
      return;
    }

    console.log(`selftest ok - ${rows.length} services, versions equal the pin`);
  } catch (error) {
    if (!(error instanceof PackageError)) throw error;
    console.error(`refused: ${error.message}`);
    process.exitCode = 1;
  } finally {
    if (named === null) rmSync(data, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2));
}
