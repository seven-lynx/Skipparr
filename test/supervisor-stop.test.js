import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import test from 'node:test';
import { SupervisorError, createSupervisor } from '../app/services/supervisor.mjs';

/**
 * Stopping and crashing, driven without a process: the kill is a function the test counts, and
 * the exit is an event the test emits when it decides the service is gone.
 *
 * The distinction these cases exist to hold is the one a status bar shows: a stop is a code we
 * asked for and a tree that is gone, a crash is a code nobody asked for and a log that says why.
 */

const EXE = join('vendor', 'radarr', 'Radarr.exe');
const DIR = join('data', 'radarr');
const PORT = 7878;

/** A spawn that records what it was asked for and answers with a child that is only an event. */
function fakeSpawn() {
  const calls = [];
  const children = [];
  const killed = [];

  const spawn = (exe, args, options) => {
    const child = new EventEmitter();
    child.pid = 4000 + children.length;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kills = 0;
    child.kill = () => {
      child.kills += 1;
      return true;
    };

    calls.push({ exe, args, options });
    children.push(child);
    return child;
  };

  const killTree = async (pid) => {
    killed.push(pid);
    return 0;
  };

  return { spawn, killTree, calls, children, killed };
}

/** A clock a test winds, so a deadline is a number rather than a wait. */
function fakeClock() {
  let at = Date.parse('2026-12-12T00:00:00.000Z');

  return {
    now: () => at,
    sleep: async (ms) => {
      at += ms;
    },
  };
}

/** A supervisor wired to fakes; the ping answers at once unless a case says otherwise. */
function subject(overrides = {}) {
  const fakes = { ...fakeSpawn(), ...fakeClock() };

  const supervisor = createSupervisor({
    exe: EXE,
    dir: DIR,
    port: PORT,
    ping: async () => ({ status: 'OK' }),
    spawn: fakes.spawn,
    sleep: fakes.sleep,
    now: fakes.now,
    killTree: fakes.killTree,
    deadlineMs: 2000,
    intervalMs: 500,
    stopMs: 20,
    ...overrides,
  });

  return { supervisor, ...fakes };
}

test('stopping a running service kills its tree, waits for the exit and reports the code', async () => {
  const { supervisor, children, killed } = subject();
  await supervisor.start();

  let finished = false;
  const stopping = supervisor.stop().then((status) => {
    finished = true;
    return status;
  });
  await Promise.resolve();
  await Promise.resolve();

  assert.deepEqual(killed, [4000], 'the tree is ended by pid');
  assert.equal(finished, false, 'a stop that has not seen the exit has not finished');

  children[0].emit('exit', 0, null);
  const status = await stopping;

  assert.equal(finished, true);
  assert.equal(status.state, 'stopped');
  assert.equal(status.code, 0);
  assert.equal(children[0].kills, 0, 'no lone kill: the tree is the unit that ends');
});

test('a service that will not exit within the deadline is refused, not reported stopped', async () => {
  const { supervisor } = subject({ stopMs: 20 });
  await supervisor.start();

  await assert.rejects(supervisor.stop(), (error) => {
    assert.ok(error instanceof SupervisorError);
    assert.match(error.message, /\(pid 4000\) did not exit within 20ms after its tree was killed/);
    return true;
  });

  assert.equal(supervisor.status().state, 'running', 'it is still running, so it still says so');
});

test('an exit nobody asked for reads as crashed, with its code and its last lines', async () => {
  const { supervisor, children, killed } = subject();
  await supervisor.start();

  children[0].stdout.emit('data', '2026-12-12 00:00:09.0|Info|Lifecycle|shutting down the hard way\n');
  children[0].stderr.emit('data', '2026-12-12 00:00:10.0|Fatal|App|Killed\n');
  children[0].emit('exit', 3, null);

  const status = supervisor.status();

  assert.equal(status.state, 'crashed');
  assert.equal(status.code, 3, 'the code is the service\'s, not ours');
  assert.deepEqual(status.tail, [
    '2026-12-12 00:00:09.0|Info|Lifecycle|shutting down the hard way',
    '2026-12-12 00:00:10.0|Fatal|App|Killed',
  ]);
  assert.deepEqual(killed, [], 'a crash is not something we killed');
});

test('stopping a service that already crashed does not kill what is gone', async () => {
  const { supervisor, children, killed } = subject();
  await supervisor.start();
  children[0].emit('exit', 2, null);

  const status = await supervisor.stop();

  assert.equal(status.state, 'stopped');
  assert.equal(status.code, 2, 'the code it died with is still the interesting one');
  assert.deepEqual(killed, [], 'nothing was there to end');
});

test('a start that failed is already ended, so stopping it kills nothing twice', async () => {
  const { supervisor, children, killed } = subject({
    ping: async () => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:7878');
    },
  });

  await assert.rejects(supervisor.start(), /did not answer ping/);
  assert.deepEqual(killed, [4000], 'the failure ended the tree');

  children[0].emit('exit', 1, null);

  const status = await supervisor.stop();

  assert.equal(status.state, 'stopped');
  assert.deepEqual(killed, [4000], 'and stopping it again does not kill it again');
});

test('stopping a service that was never started is a stopped service, not an error', async () => {
  const { supervisor, killed } = subject();

  const status = await supervisor.stop();

  assert.equal(status.state, 'stopped');
  assert.equal(status.pid, null);
  assert.deepEqual(killed, [], 'nothing was started, so nothing is ended');
});
