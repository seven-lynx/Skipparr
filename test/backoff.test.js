import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import test from 'node:test';
import { SupervisorError, createSupervisor } from '../app/services/supervisor.mjs';

/**
 * The watch: a crash is retried with a doubling wait, the waits stop growing at a ceiling, and
 * the attempts stop at a fixed count instead of spinning forever.
 *
 * Everything here is a seam: the spawn answers with an EventEmitter that cannot be a process,
 * the clock is wound by the fake `sleep`, and a crash is an `exit` the test emits when it
 * decides the service died. What is left to prove is the arithmetic and the status - the two
 * things a status bar reads - not that Windows ends a process tree, which the sibling files
 * already prove against a real child.
 */

const EXE = join('vendor', 'radarr', 'Radarr.exe');
const DIR = join('data', 'radarr');
const PORT = 7878;

/** Polls until the predicate holds, or gives up - the caller decides what a timeout means. */
async function until(predicate, { ms = 5000, every = 5 } = {}) {
  const started = Date.now();

  while (Date.now() - started < ms) {
    if (await predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, every));
  }

  return false;
}

/** A spawn that records its children and a tree kill that records its pids. */
function fakeSpawn() {
  const children = [];
  const killed = [];

  const spawn = () => {
    const child = new EventEmitter();
    child.pid = 5000 + children.length;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();

    children.push(child);
    return child;
  };

  const killTree = async (pid) => {
    killed.push(pid);
    return 0;
  };

  return { spawn, killTree, children, killed };
}

/**
 * A supervisor wired to fakes: every wait it asks for is recorded, and so is the attempt the
 * status named while that wait was running - which is what a bar polling mid-retry would see.
 */
function subject(overrides = {}) {
  const fakes = fakeSpawn();
  const waits = [];
  const named = [];
  let supervisor;

  const sleep = async (ms) => {
    waits.push(ms);
    if (supervisor !== undefined) named.push(supervisor.status().attempt);
  };

  supervisor = createSupervisor({
    exe: EXE,
    dir: DIR,
    port: PORT,
    ping: async () => ({ status: 'OK' }),
    spawn: fakes.spawn,
    killTree: fakes.killTree,
    sleep,
    now: () => Date.parse('2026-12-12T00:00:00.000Z'),
    deadlineMs: 2000,
    intervalMs: 500,
    restartMs: 20,
    maxRestartMs: 100,
    ...overrides,
  });

  return { supervisor, children: fakes.children, killed: fakes.killed, waits, named };
}

/**
 * Drops the running child the way a service dies: an exit nobody asked for. The watch's own
 * `attempt` in the status is what the test waits on to know the next start has begun.
 */
async function crash({ supervisor, children }, attempt, code = 7) {
  const up = await until(
    () => supervisor.status().state === 'running' && supervisor.status().attempt === attempt,
  );
  assert.ok(up, `attempt ${attempt} is up before it is crashed`);

  children.at(-1).emit('exit', code, null);
}

test('every crash waits twice as long, up to the ceiling, and the attempts run out', async () => {
  const { supervisor, children, waits } = subject();
  const settled = supervisor.supervise().catch((error) => error);

  for (let attempt = 1; attempt <= 5; attempt++) await crash({ supervisor, children }, attempt);

  const error = await settled;

  assert.ok(error instanceof SupervisorError, 'running out of attempts is a refusal, not a status');
  assert.deepEqual(waits, [20, 40, 80, 100], 'doubling from restartMs, and capped at maxRestartMs');
  assert.match(error.message, /radarr did not stay up after 5 attempts/, 'the default cap is five');
  assert.equal(error.attempts, 5);
  assert.equal(supervisor.status().state, 'failed');
  assert.equal(supervisor.status().attempt, 5, 'the status names the attempt it stopped on');
});

test('the attempt is in the status while the wait runs, so the bar can say which one it is', async () => {
  const { supervisor, children, waits, named } = subject({ maxAttempts: 3 });
  const settled = supervisor.supervise().catch((error) => error);

  await crash({ supervisor, children }, 1);
  await crash({ supervisor, children }, 2);
  await crash({ supervisor, children }, 3);

  await settled;

  assert.deepEqual(waits, [20, 40], 'a wait for each attempt after the first, and none after the last');
  assert.deepEqual(named, [2, 3], 'the status named the attempt the wait was making room for');
});

test('a crash loop ends failed with the attempt count and the last words of the child', async () => {
  const { supervisor, children, killed } = subject({ maxAttempts: 2, restartMs: 1, maxRestartMs: 1 });
  const settled = supervisor.supervise().catch((error) => error);

  await crash({ supervisor, children }, 1);

  const up = await until(() => supervisor.status().state === 'running' && supervisor.status().attempt === 2);
  assert.ok(up, 'the second attempt came up before it was crashed');
  children.at(-1).stderr.emit('data', '2026-12-12 00:00:10.0|Fatal|App|Killed\n');
  children.at(-1).emit('exit', 9, null);

  const error = await settled;
  const status = supervisor.status();

  assert.equal(status.state, 'failed', 'a crash loop reads as failed, never as a tab that spins');
  assert.equal(status.attempt, 2);
  assert.equal(status.code, 9, 'the code the service died with is still the interesting one');
  assert.equal(error.code, 9);
  assert.equal(error.tail.at(-1), '2026-12-12 00:00:10.0|Fatal|App|Killed', 'the evidence is the child\'s');
  assert.deepEqual(killed, [], 'nothing was killed: each child exited on its own');
});

test('a service that never answers ping spends an attempt and the watch tries again', async () => {
  const { supervisor, children, killed } = subject({
    maxAttempts: 3,
    deadlineMs: 20,
    intervalMs: 10,
    restartMs: 0,
    ping: async () => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:7878');
    },
  });

  const error = await supervisor.supervise().catch((thrown) => thrown);

  assert.ok(error instanceof SupervisorError);
  assert.match(error.message, /did not stay up after 3 attempts/);
  assert.equal(children.length, 3, 'one spawn per attempt, not one spawn and a hope');
  assert.equal(killed.length, 3, 'a start that failed leaves no tree behind, per attempt');
  assert.equal(supervisor.status().state, 'failed');
  assert.equal(supervisor.status().attempt, 3);
});

test('a stop during the watch ends it as stopped and is not retried', async () => {
  const { supervisor, children, killed, waits } = subject();
  const settled = supervisor.supervise().catch((error) => error);

  const up = await until(() => supervisor.status().state === 'running');
  assert.ok(up, 'the first attempt came up');

  const stopping = supervisor.stop();
  children.at(-1).emit('exit', 0, null);

  const stopped = await stopping;
  const ended = await settled;

  assert.equal(stopped.state, 'stopped');
  assert.equal(ended.state, 'stopped', 'the watch ends where the caller told it to');
  assert.equal(children.length, 1, 'a stop we asked for is not a crash worth a second start');
  assert.deepEqual(killed, [children[0].pid]);
  assert.deepEqual(waits, [], 'and no backoff wait was spent on it');
});

test('a watch with no attempts is refused at construction and at the call', async () => {
  assert.throws(
    () =>
      createSupervisor({
        exe: EXE,
        dir: DIR,
        port: PORT,
        ping: async () => ({ status: 'OK' }),
        maxAttempts: 0,
      }),
    /was given 0 attempts, and a watch needs one or more/,
  );

  const { supervisor } = subject();

  await assert.rejects(supervisor.supervise({ attempts: 0 }), /was given 0 attempts/);
});
