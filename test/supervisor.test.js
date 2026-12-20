import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { prepareService } from '../app/services/layout.mjs';
import { ping, systemStatus } from '../app/services/status.mjs';
import { createSupervisor } from '../app/services/supervisor.mjs';

/**
 * The lifecycle, proven against a stand-in rather than against Radarr: a Node script that reads
 * the `config.xml` this product seeds, binds the port named in it on loopback, answers its own
 * `/ping` and API, and leaves a child behind so a tree kill can be told apart from a kill.
 *
 * What this file buys over the three files before it is the part a fake spawn cannot: a real
 * process, a real socket on 127.0.0.1, a real exit code and a real grandchild. Nothing leaves the
 * machine: the stand-in binds loopback only, and the only thing fetched is that socket.
 */

const FAKE = fileURLToPath(new URL('./fixtures/fake-service.mjs', import.meta.url));

/** How long the whole fake Radarr takes to come up on a loaded CI runner, generously. */
const PATIENCE = 30_000;

/** Polls until the predicate holds, or gives up - the caller decides what a timeout means. */
async function until(predicate, { ms = 10_000, every = 25 } = {}) {
  const started = Date.now();

  while (Date.now() - started < ms) {
    if (await predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, every));
  }

  return false;
}

/** Whether a pid still exists: signal 0 asks the OS without touching the process. */
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * A real probe: a refused connection is a free port, anything else is somebody's.
 *
 * It answers `taken` rather than `service` because telling a service from a stranger means
 * asking it for its ping, and this test only has to keep off an occupied port on the machine
 * that runs it.
 */
function liveProbe() {
  return (port) =>
    new Promise((resolve) => {
      const socket = connect({ port, host: '127.0.0.1' });
      const answer = (verdict) => {
        socket.destroy();
        resolve(verdict);
      };

      socket.setTimeout(1000);
      socket.once('connect', () => answer('taken'));
      socket.once('timeout', () => answer('taken'));
      socket.once('error', () => answer('free'));
    });
}

/** A child that is only an event, for the case about waiting rather than about processes. */
function fakeChild(pid) {
  const child = new EventEmitter();
  child.pid = pid;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => true;

  return child;
}

test('a restart waits twice as long for each attempt, and stops doubling at the ceiling', async () => {
  const waited = [];
  const children = [];

  const supervisor = createSupervisor({
    exe: 'Radarr.exe',
    dir: 'data',
    port: 7878,
    ping: async () => ({ status: 'OK' }),
    spawn: () => {
      const child = fakeChild(5000 + children.length);
      children.push(child);
      return child;
    },
    killTree: async () => 0,
    sleep: async (ms) => {
      waited.push(ms);
    },
    now: () => Date.parse('2026-12-12T00:00:00Z'),
    restartMs: 20,
    maxRestartMs: 100,
  });

  await supervisor.start();

  for (const attempt of [2, 3, 4, 5]) {
    children[children.length - 1].emit('exit', 1, null);
    assert.equal(supervisor.status().state, 'crashed', `attempt ${attempt} starts from a crash`);
    await supervisor.restart({ attempt });
  }

  assert.deepEqual(waited, [20, 40, 80, 100], 'doubling, and capped at thirty seconds by default');
});

test('the lifecycle runs against a fake service on loopback and leaves nothing running', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'skipparr-lifecycle-'));
  const prepared = await prepareService({ service: 'radarr', root, probe: liveProbe() });

  const supervisor = createSupervisor({
    exe: process.execPath,
    args: [FAKE],
    dir: prepared.dir,
    port: prepared.port,
    ping: (port) => ping({ port }),
    deadlineMs: PATIENCE,
    intervalMs: 100,
    stopMs: 15_000,
    restartMs: 20,
  });

  t.after(async () => {
    try {
      await supervisor.stop();
    } catch {
      // A case that failed may have stopped it already; the suite must not hang on the retry.
    }
  });
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const started = await supervisor.start();

  assert.equal(started.state, 'running', 'running only after the fake answered its own ping');
  assert.equal(started.port, prepared.port);

  const status = await systemStatus({ port: prepared.port, apiKey: prepared.apiKey, api: 'v3' });

  assert.equal(status.version, '9.9.9.9999', 'the version the service reported, not the pin');
  assert.deepEqual(status.health, [], 'the fake reports nothing wrong with itself');

  const child = Number(readFileSync(join(prepared.dir, 'grandchild.pid'), 'utf8'));
  assert.equal(alive(child), true, 'the fake has a child of its own, so a tree kill is visible');

  await fetch(`http://127.0.0.1:${prepared.port}/crash`).catch(() => null);

  assert.ok(await until(() => supervisor.status().state === 'crashed'), 'a crash reads as crashed');
  assert.equal(supervisor.status().code, 7, 'with the code the service died with');

  const restarted = await supervisor.restart({ attempt: 2 });

  assert.equal(restarted.state, 'running', 'it comes back up on the port the file names');

  const current = Number(readFileSync(join(prepared.dir, 'grandchild.pid'), 'utf8'));
  const stopped = await supervisor.stop();

  assert.equal(stopped.state, 'stopped');
  assert.ok(await until(() => !alive(current)), 'no child outlives the stop');
  assert.equal(alive(current), false);
});
