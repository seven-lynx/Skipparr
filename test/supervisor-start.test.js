import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { SupervisorError, createSupervisor, dataArgument } from '../app/services/supervisor.mjs';

/**
 * A start, driven without a service: the spawn function hands back an EventEmitter that cannot
 * be a process, and the clock is wound by the fake `sleep`. What is left to prove is the order -
 * spawned, then polled, then running only once the ping answered - which is the part a real
 * Radarr would hide behind ten seconds of boot.
 */

/** The paths the supervisor is handed. Nothing in this file touches either of them. */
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

/** A clock a test winds: every `sleep` moves `now` on, so a deadline is reached without waiting. */
function fakeClock() {
  let at = Date.parse('2026-12-12T00:00:00.000Z');

  return {
    now: () => at,
    sleep: async (ms) => {
      at += ms;
    },
  };
}

/** A ping that refuses the first `times` calls, the way a service still binding its port does. */
function pingRefusing(times) {
  const seen = [];

  const ping = async (port) => {
    seen.push(port);
    if (seen.length <= times) throw new Error(`connect ECONNREFUSED 127.0.0.1:${port}`);
    return { status: 'OK' };
  };

  return { ping, seen };
}

/** A ping that never answers: a service that is not coming up, for the cases about that. */
async function refusing(port) {
  throw new Error(`connect ECONNREFUSED 127.0.0.1:${port}`);
}

/** A supervisor wired to fakes, with a deadline small enough for a test to reach it. */
function subject(overrides = {}) {
  const fakes = { ...fakeSpawn(), ...fakeClock() };

  const supervisor = createSupervisor({
    exe: EXE,
    dir: DIR,
    port: PORT,
    ping: pingRefusing(0).ping,
    spawn: fakes.spawn,
    sleep: fakes.sleep,
    now: fakes.now,
    killTree: fakes.killTree,
    deadlineMs: 2000,
    intervalMs: 500,
    ...overrides,
  });

  return { supervisor, ...fakes };
}

test('the pinned exe is spawned with the measured data argument, no window and its log piped', async () => {
  const { supervisor, calls } = subject();

  const status = await supervisor.start();

  assert.equal(calls.length, 1, 'one start is one process');
  assert.equal(calls[0].exe, EXE, 'the vendored exe, not one found on the PATH');
  assert.deepEqual(calls[0].args, [dataArgument(DIR), '/nobrowser'], 'the directory it is told to own, and the switch that keeps a browser shut');
  assert.equal(calls[0].args[0], `/data=${DIR}`, 'the switch the pinned build answers to');
  assert.equal(calls[0].options.cwd, dirname(EXE), 'run beside its own dlls');
  assert.equal(calls[0].options.windowsHide, true, 'no window');
  assert.deepEqual(
    calls[0].options.stdio,
    ['pipe', 'pipe', 'pipe'],
    'its output is the evidence, and its stdin is the job helper\'s parent-death pipe',
  );

  assert.equal(status.state, 'running');
  assert.equal(status.port, PORT);
  assert.equal(status.pid, 4000);
});

test('a start resolves only after the service answered its own ping', async () => {
  const { ping, seen } = pingRefusing(2);
  const { supervisor } = subject({ ping });

  const starting = supervisor.start();

  assert.equal(supervisor.status().state, 'starting', 'a spawned process is not a healthy service');

  const status = await starting;

  assert.deepEqual(seen, [PORT, PORT, PORT], 'two refusals and then the answer');
  assert.equal(status.state, 'running');
});

test('a service that never answers is a start failure carrying its log tail', async () => {
  const { supervisor, children, killed } = subject({ ping: refusing });

  const starting = supervisor.start();
  children[0].stdout.emit('data', '2026-12-12 00:00:00.0|Info|Bootstrap|Starting Radarr\n');
  children[0].stderr.emit('data', '2026-12-12 00:00:01.0|Fatal|Console|Unable to bind\n');

  await assert.rejects(starting, (error) => {
    assert.ok(error instanceof SupervisorError);
    assert.match(error.message, /Radarr\.exe did not answer ping on port 7878 within 2000ms/);
    assert.deepEqual(error.tail, [
      '2026-12-12 00:00:00.0|Info|Bootstrap|Starting Radarr',
      '2026-12-12 00:00:01.0|Fatal|Console|Unable to bind',
    ]);
    return true;
  });

  assert.deepEqual(killed, [4000], 'a start that failed leaves no process tree behind');
  assert.equal(children[0].kills, 0, 'the tree is what is killed, not the one handle we hold');
  assert.equal(supervisor.status().state, 'failed');
  assert.equal(supervisor.status().tail.length, 2, 'the tail outlives the failure');
});

test('a process that exits before answering fails at once, with its code and tail', async () => {
  const { supervisor, children } = subject({ ping: refusing });

  const starting = supervisor.start();
  children[0].stdout.emit('data', 'misconfigured port\n');
  children[0].emit('exit', 1, null);

  await assert.rejects(starting, (error) => {
    assert.ok(error instanceof SupervisorError);
    assert.match(error.message, /exited with code 1 before it answered ping/);
    assert.equal(error.code, 1);
    assert.deepEqual(error.tail, ['misconfigured port']);
    return true;
  });

  assert.equal(supervisor.status().state, 'failed');
});

test('an exe that cannot be spawned fails the start, naming the exe', async () => {
  const { supervisor, children } = subject({ ping: refusing });

  const starting = supervisor.start();
  children[0].emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }));

  await assert.rejects(starting, (error) => {
    assert.ok(error instanceof SupervisorError);
    assert.match(error.message, /Radarr\.exe could not be started \(ENOENT\)/);
    return true;
  });

  assert.equal(supervisor.status().state, 'failed');
});

test('starting a service that is already running is the same process, not a second one', async () => {
  const { supervisor, calls } = subject();

  const first = await supervisor.start();
  const again = await supervisor.start();

  assert.equal(calls.length, 1, 'a lost tick does not become a second Radarr');
  assert.equal(again.pid, first.pid);
  assert.equal(again.state, 'running');
});

test('FlareSolverr starts with no data argument in its own directory, and stops', async () => {
  const dir = join('data', 'flaresolverr');
  const exe = join(dir, 'flaresolverr.exe');
  const { supervisor, calls, children, killed } = subject({ service: 'flaresolverr', exe, dir });

  const status = await supervisor.start();

  assert.equal(calls[0].exe, exe);
  assert.deepEqual(calls[0].args, [], 'FlareSolverr takes no /data= switch');
  assert.equal(calls[0].options.cwd, dir, 'its own directory is the working directory');
  assert.equal(status.state, 'running');

  const stopping = supervisor.stop();
  await Promise.resolve();
  await Promise.resolve();
  children[0].emit('exit', 0, null);
  const stopped = await stopping;

  assert.equal(stopped.state, 'stopped');
  assert.deepEqual(killed, [4000]);
});

test('a supervisor without an exe or a directory refuses rather than spawning one', () => {
  assert.throws(
    () => createSupervisor({ dir: DIR, port: PORT, ping: async () => {} }),
    /supervisor was given no exe to start/,
  );
  assert.throws(
    () => createSupervisor({ exe: EXE, port: PORT, ping: async () => {} }),
    /supervisor was given no data directory to own/,
  );
});
