import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { JOB_SCRIPT, createJobSpawn } from '../app/services/job.mjs';

/**
 * The job wrapper around a service: the arguments it hands PowerShell, and the proof that killing
 * the shell hard takes the service and its own child with it.
 *
 * The unit case hands a fake spawn and never starts PowerShell. The integration case starts the
 * real wrapper under a parent Node process and kills that parent with SIGKILL (TerminateProcess on
 * Windows), which is the crash path a graceful `stop()` never exercises: the fake service and its
 * grandchild must both be gone.
 */

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const FAKE = fileURLToPath(new URL('./fixtures/fake-service.mjs', import.meta.url));
const PARENT = fileURLToPath(new URL('./fixtures/job-parent.mjs', import.meta.url));

/** A directory under the OS temp that the test deletes when it ends. */
function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'skipparr-job-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Whether a pid still exists, without touching it. */
function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;

  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/** Polls until the predicate holds, or gives up - the caller decides what a timeout means. */
async function until(predicate, { ms = 15_000, every = 50 } = {}) {
  const started = Date.now();

  while (Date.now() - started < ms) {
    if (await predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, every));
  }

  return false;
}

test('the job spawn wraps the service in PowerShell with its arguments in the environment', () => {
  const calls = [];

  const spawn = (program, argv, options) => {
    calls.push({ program, argv, options });
    return { pid: 42 };
  };

  const jobSpawn = createJobSpawn({
    spawn,
    env: { SystemRoot: 'C:\\Windows' },
    powershell: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
  });

  jobSpawn('C:\\vendor\\radarr\\Radarr.exe', ['/data=C:\\Users\\me\\Skipparr\\data\\radarr'], {
    cwd: 'C:\\vendor\\radarr',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  assert.equal(calls.length, 1);
  assert.equal(basename(calls[0].program), 'powershell.exe');
  assert.deepEqual(
    calls[0].argv.slice(0, 5),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass'],
  );
  assert.equal(calls[0].argv[5], '-EncodedCommand');

  const script = Buffer.from(calls[0].argv[6], 'base64').toString('utf16le');
  assert.match(script, /KILL_ON_JOB_CLOSE/, 'the job kills its processes when the last handle closes');
  assert.equal(script, JOB_SCRIPT);

  assert.equal(calls[0].options.env.SKIPPARR_JOB_EXE, 'C:\\vendor\\radarr\\Radarr.exe');
  assert.deepEqual(JSON.parse(calls[0].options.env.SKIPPARR_JOB_ARGS), [
    '/data=C:\\Users\\me\\Skipparr\\data\\radarr',
  ]);
  assert.equal(calls[0].options.env.SKIPPARR_JOB_CWD, 'C:\\vendor\\radarr');
  assert.notEqual(
    calls[0].options.cwd,
    'C:\\vendor\\radarr',
    'the helper compiles outside the service folder, whose .NET Core facades break Add-Type',
  );
  assert.equal(calls[0].options.windowsHide, true);
  assert.deepEqual(
    calls[0].options.stdio,
    ['pipe', 'pipe', 'pipe'],
    'stdin is a pipe even when the caller asked to ignore it, because it is the parent-death signal',
  );
});

test('a job spawn without an executable is refused before PowerShell is started', () => {
  const jobSpawn = createJobSpawn({
    spawn: () => assert.fail('nothing may be spawned'),
    powershell: 'powershell.exe',
  });

  assert.throws(() => jobSpawn('', [], {}), /job spawn was given no executable to start/);
});

test('a hard kill of the parent process takes the supervised service and its grandchild down', async (t) => {
  const root = scratch(t);
  const stateFile = join(root, 'state.json');

  const parent = spawn(process.execPath, [PARENT, root, stateFile, FAKE], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let stderr = '';
  parent.stderr.on('data', (chunk) => {
    stderr += String(chunk);
  });
  parent.stdout.on('data', () => {});

  let state = null;
  t.after(() => {
    try {
      if (parent.exitCode === null) parent.kill('SIGKILL');
    } catch {
      // The case may have killed it already; cleanup must not throw over a red assertion.
    }
    if (state !== null) {
      for (const pid of [state.helper, state.service, state.grandchild]) {
        if (alive(pid)) {
          try {
            process.kill(pid, 'SIGKILL');
          } catch {
            // Nothing left to end.
          }
        }
      }
    }
  });

  const ready = await until(() => existsSync(stateFile));
  assert.ok(ready, `the parent shell never became ready: ${stderr}`);

  state = JSON.parse(readFileSync(stateFile, 'utf8'));
  const grandchild = Number(readFileSync(join(state.dir, 'grandchild.pid'), 'utf8'));
  state.grandchild = grandchild;

  assert.equal(alive(state.service), true, 'the fake service is running before the parent is killed');
  assert.equal(alive(state.grandchild), true, 'and the grandchild it spawned is running too');
  assert.equal(alive(parent.pid), true);

  process.kill(parent.pid, 'SIGKILL');

  const gone = await until(() => !alive(state.service) && !alive(state.grandchild));
  assert.ok(
    gone,
    `the service tree outlived a hard-killed shell (service ${state.service}: ${alive(state.service)}, grandchild ${state.grandchild}: ${alive(state.grandchild)})`,
  );
  assert.equal(alive(state.service), false);
  assert.equal(alive(state.grandchild), false);
  assert.equal(alive(state.helper), false, 'the job helper exits when its stdin closes');
});
