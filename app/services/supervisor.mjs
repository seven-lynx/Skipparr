import { spawn as spawnProcess } from 'node:child_process';
import { dirname } from 'node:path';

/**
 * The supervisor: one service, one process, one port, and an answer from the service itself.
 *
 * Nothing here starts a process at import time and nothing here reaches the network. The spawn
 * function and the clock are arguments, so the suite drives a start against a fake child and a
 * fake interval instead of a real Radarr and ninety real seconds. The one thing this module will
 * not fake is the health answer: a service is running once its own ping answered, never because
 * the process exists or because a fixed sleep elapsed.
 *
 * A start that fails is a refusal carrying the last lines the child wrote. The only question
 * worth answering after a service that never came up is why, and that answer is in its log
 * rather than in an exception this module could invent.
 */

/** The lines of a service's own output kept for a failure: enough to hold one bad startup. */
const TAIL = 40;

/** Named after the thing that failed, the way `RuntimeError` is, so a message reads as evidence. */
export class SupervisorError extends Error {
  constructor(where, problem, details = {}) {
    super(`${where} ${problem}`);
    this.name = 'SupervisorError';
    this.where = where;
    Object.assign(this, details);
  }
}

/**
 * The argument that moves a Servarr service's data directory.
 *
 * `Radarr.Host`'s own switch table lists `data` beside `nobrowser` and `terminateexisting`, and
 * takes it as `/data=<dir>` on Windows - measured against the pinned build, which wrote its
 * `config.xml` into the directory this argument named and left `%APPDATA%\Radarr` untouched. So
 * the directory the layout hands over is the one the service reads and writes, and a service
 * started here cannot reach a user's own install.
 */
export function dataArgument(dir) {
  return `/data=${dir}`;
}

/** `setTimeout` as a seam: a test hands its own, so a deadline becomes an argument too. */
const SLEEP = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A deadline that keeps the loop alive until it is settled, and stops keeping it alive after.
 *
 * An unref'd timer is the wrong tool here and was measured to be wrong: a stop waiting on one
 * has nothing else holding the loop open, so Node exits with the promise still pending instead
 * of reaching the deadline - a red suite on Node 22, and the last thing a stop should do. A
 * timer that is cleared is what lets a fast stop return without waiting out a deadline it
 * already beat.
 */
function deadline(ms) {
  let timer;
  const promise = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });

  return { promise, cancel: () => clearTimeout(timer) };
}

/**
 * Ends a process and everything it spawned.
 *
 * A Servarr service is not one process: it starts children of its own, and a kill that reaches
 * only the one this module holds leaves a service holding the port and the database after the
 * window says it stopped. `taskkill /T` is how Windows ends a tree, which is the platform this
 * product ships to; a test hands in its own and never starts one.
 */
const KILL_TREE = (pid) =>
  new Promise((resolve) => {
    const killer = spawnProcess('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
    });

    killer.once('exit', (code) => resolve(code));
    killer.once('error', () => resolve(null));
  });

/**
 * One service, started from its pinned exe against a data directory this product owns.
 *
 * `ping(port)` is the service's own health check: it resolves once the service answers and
 * rejects while it does not, so the function the status module exposes is the one a start waits
 * on. A rejection during boot is the expected answer and is not an error here - the deadline is
 * what turns "not yet" into "never", and an exit is what turns it into "not going to".
 */
export function createSupervisor({
  service = 'radarr',
  exe,
  args = [],
  dir,
  port,
  ping,
  spawn = spawnProcess,
  sleep = SLEEP,
  now = Date.now,
  killTree = KILL_TREE,
  deadlineMs = 90_000,
  intervalMs = 500,
  stopMs = 15_000,
  restartMs = 500,
  maxRestartMs = 30_000,
  tail = TAIL,
}) {
  if (typeof exe !== 'string' || exe === '') {
    throw new SupervisorError('supervisor', 'was given no exe to start');
  }
  if (typeof dir !== 'string' || dir === '') {
    throw new SupervisorError('supervisor', 'was given no data directory to own');
  }
  if (typeof ping !== 'function') {
    throw new SupervisorError('supervisor', 'was given no ping to wait on');
  }

  const state = { state: 'idle', pid: null, code: null, since: null };
  let child = null;
  let live = null;
  let lines = [];

  /** Keeps the tail of one stream, line by line, so a failure can quote the child's own words. */
  function watch(stream) {
    if (!stream || typeof stream.on !== 'function') return;

    let partial = '';
    stream.setEncoding?.('utf8');
    stream.on('data', (chunk) => {
      const parts = String(chunk).split(/\r?\n/);
      partial = parts.pop() ?? '';
      for (const line of parts) note(line);
    });
    stream.on('end', () => {
      if (partial !== '') note(partial);
      partial = '';
    });
  }

  function note(line) {
    if (line.trim() === '') return;

    lines.push(line);
    if (lines.length > tail) lines.splice(0, lines.length - tail);
  }

  /** What the status bar renders: a state, a port, a pid and the last words of the log. */
  function status() {
    return {
      service,
      state: state.state,
      port,
      pid: state.pid,
      code: state.code,
      since: state.since,
      tail: [...lines],
    };
  }

  /**
   * Waits for the service's own ping, bounded by the deadline and by the process staying alive.
   *
   * The attempts cap is not cosmetic: `now` and `sleep` are injected, and a clock a test hands in
   * that does not advance would otherwise turn a deadline into an endless loop in the suite.
   */
  async function untilAnswered(life) {
    const deadline = state.since + deadlineMs;
    const attempts = Math.max(1, Math.ceil(deadlineMs / intervalMs));

    for (let attempt = 0; attempt < attempts; attempt++) {
      if (attempt > 0) await sleep(intervalMs);

      if (life.error !== null) {
        return { ok: false, problem: `could not be started (${life.error.code ?? life.error.message})` };
      }
      if (life.exit !== null) {
        return {
          ok: false,
          problem: `exited with code ${life.exit.code} before it answered ping`,
          code: life.exit.code ?? null,
        };
      }
      if (now() >= deadline) break;

      try {
        await ping(port);
        return { ok: true };
      } catch {
        // A refused ping is how a service that is still booting answers; the deadline bounds it.
      }
    }

    return { ok: false, problem: `did not answer ping on port ${port} within ${deadlineMs}ms` };
  }

  /** A failed start leaves no process behind, children included: the tree goes before the record. */
  async function endChild() {
    const ending = live;
    if (ending === null || ending.ended !== null) return;

    ending.asked = true;
    await killTree(ending.child.pid);
  }

  /**
   * Starts the service and resolves with its status once it answered, or refuses with the tail.
   *
   * A start on a service that is already running is that same process rather than a second one:
   * a restart loop that loses a tick must not become two services fighting over one directory.
   */
  async function start() {
    if (state.state === 'running') return status();
    if (state.state === 'starting') {
      throw new SupervisorError(service, 'is already starting');
    }

    lines = [];
    state.state = 'starting';
    state.since = now();
    state.pid = null;
    state.code = null;

    const life = { error: null, exit: null };

    try {
      child = spawn(exe, [...args, dataArgument(dir)], {
        cwd: dirname(exe),
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      state.state = 'failed';
      throw new SupervisorError(exe, `could not be started (${error.code ?? error.message})`, {
        tail: status().tail,
      });
    }

    state.pid = child.pid ?? null;
    watch(child.stdout);
    watch(child.stderr);

    let settle;
    const exit = new Promise((resolve) => {
      settle = resolve;
    });
    const ending = { child, exit, asked: false, ended: null };
    live = ending;

    child.once('error', (error) => {
      life.error = error;
    });
    child.once('exit', (code, signal) => {
      life.exit = { code, signal };
      state.code = code ?? null;
      ending.ended = { code: code ?? null, signal: signal ?? null };
      settle(ending.ended);

      // An exit nobody asked for is a crash, and it keeps the code and the log that say why.
      if (!ending.asked && state.state === 'running') {
        state.state = 'crashed';
        state.since = now();
      }
    });

    const answer = await untilAnswered(life);

    if (!answer.ok) {
      await endChild();
      state.state = 'failed';
      throw new SupervisorError(exe, answer.problem, {
        code: answer.code ?? null,
        tail: status().tail,
      });
    }

    state.state = 'running';
    state.since = now();
    return status();
  }

  /**
   * Stops the service: the tree first, then the exit, and the code it reported.
   *
   * The exit is awaited rather than assumed, because a stop that returns before the process is
   * gone is a stop that lets the next start open a database the last one still holds. A process
   * that refuses to die within the deadline is a refusal rather than a green status: something
   * still owns the port, and saying otherwise would be the lie a blank tab comes from.
   */
  async function stop() {
    const ending = live;

    if (ending === null || ending.ended !== null) {
      state.state = 'stopped';
      state.since = now();
      return status();
    }

    if (!ending.asked) {
      ending.asked = true;
      await killTree(ending.child.pid);
    }

    const guard = deadline(stopMs);
    const exited = await Promise.race([ending.exit, guard.promise]);
    guard.cancel();

    if (exited === null) {
      throw new SupervisorError(
        `${service} (pid ${ending.child.pid})`,
        `did not exit within ${stopMs}ms after its tree was killed`,
      );
    }

    state.state = 'stopped';
    state.code = exited.code;
    state.since = now();
    return status();
  }

  /**
   * Starts the service again, waiting longer before each attempt.
   *
   * A service that dies on boot dies again if it is restarted in the same millisecond: the port
   * it wanted is still held, the file it read is still being written. The wait doubles with each
   * attempt the caller reports and stops doubling at a ceiling, so a permanently broken install
   * costs one start every thirty seconds rather than a spinning disk.
   */
  async function restart({ attempt = 1 } = {}) {
    if (state.state === 'running' || state.state === 'starting') await stop();

    const wait = Math.min(restartMs * 2 ** (Math.max(attempt, 1) - 1), maxRestartMs);
    if (wait > 0) await sleep(wait);

    return start();
  }

  return { service, start, stop, restart, status };
}
