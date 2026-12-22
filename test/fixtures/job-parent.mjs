import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { dataDir, seedConfig } from '../../app/services/layout.mjs';
import { ping } from '../../app/services/status.mjs';
import { createSupervisor } from '../../app/services/supervisor.mjs';

/**
 * A shell stand-in for the hard-kill proof: it starts one service through the real supervisor and
 * stays alive until the test kills it, the way the Electron main process would.
 *
 * The real shell is Electron; starting Electron in a test opens a window. The part being proved is
 * the job wrapper under the supervisor, which does not need a window - only a parent process that
 * can be hard-killed while its service is running.
 */

/** A port the OS just handed out and released, so the suite does not race the fallback range. */
function ephemeralPort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const [root, stateFile, fake] = process.argv.slice(2);

// `npm test` loads every file under `test/` as a test file; this fixture is inert without its
// three arguments, and a service shell only when the hard-kill test spawns it.
if (root !== undefined && stateFile !== undefined && fake !== undefined) {
  const dir = dataDir(root, 'sonarr');
  const port = await ephemeralPort();
  seedConfig({ dir, port, apiKey: 'abababababababababababababababab' });
  const supervisor = createSupervisor({
    exe: process.execPath,
    args: [fake],
    dir,
    port,
    ping: (port) => ping({ port }),
    deadlineMs: 30_000,
    intervalMs: 100,
    stopMs: 15_000,
    restartMs: 20,
  });

  const started = await supervisor.start();
  writeFileSync(
    stateFile,
    JSON.stringify({
      port,
      dir,
      helper: started.pid,
      service: Number(readFileSync(join(dir, 'service.pid'), 'utf8')),
    }),
    'utf8',
  );

  process.stdout.write('ready\n');
  setInterval(() => {}, 1000);
}
