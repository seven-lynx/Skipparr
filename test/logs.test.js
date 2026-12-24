import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { LogsError, redact, tailFile } from '../app/logs.mjs';
import { createSupervisor } from '../app/services/supervisor.mjs';
import { createTabHost } from '../app/tabs.mjs';

/**
 * The tail is what a tab shows when a service misbehaves, and it is returned rather than
 * rendered here, so every shape below is the one a caller sees. Nothing here touches the real
 * log of a real service: the reads are stubs, the one real file is a temp directory the test
 * deletes, and the supervisors are driven by fake children that answer ping at once.
 */

/** A child that is only an event emitter, for a case about lines rather than about processes. */
function fakeChild(pid) {
  const child = new EventEmitter();
  child.pid = pid;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => true;

  return child;
}

/** A read that answers text no matter which file it is asked about. */
function readOf(text) {
  return () => text;
}

/** A read that fails the way `readFileSync` fails, with a code on the error. */
function readFails(code) {
  return () => {
    throw Object.assign(new Error(code), { code });
  };
}

test('a tail keeps the last lines, in the order they were written', () => {
  const text = Array.from({ length: 25 }, (_, i) => `line ${i + 1}`).join('\n');

  assert.deepEqual(
    tailFile({ file: 'radarr.txt', size: 10, read: readOf(text) }),
    ['line 16', 'line 17', 'line 18', 'line 19', 'line 20', 'line 21', 'line 22', 'line 23', 'line 24', 'line 25'],
  );
});

test('a short log answers whole, and a Windows file answers the same as a Unix one', () => {
  assert.deepEqual(tailFile({ file: 'radarr.txt', size: 10, read: readOf('a\nb') }), ['a', 'b']);
  assert.deepEqual(tailFile({ file: 'radarr.txt', size: 10, read: readOf('a\r\nb\r\nc') }), ['a', 'b', 'c']);
});

test('a blank line is not one of the lines a tail keeps', () => {
  assert.deepEqual(tailFile({ file: 'radarr.txt', size: 10, read: readOf('a\n\n\nb\n') }), ['a', 'b']);
});

test('a value whose key looks like a key, token or password is redacted, and the key name survives', () => {
  assert.equal(redact('ApiKey=abc123def4567890'), 'ApiKey=[redacted]');
  assert.equal(redact('Password: hunter2'), 'Password:[redacted]');
  assert.equal(redact('auth_token: "abc def ghi"'), 'auth_token:[redacted]');
  assert.equal(redact('{"ApiKey":"9f8e7d6c5b4a"}'), '{ApiKey:[redacted]}');

  // A query parameter: the key goes, the rest of the URL stays.
  assert.equal(
    redact('GET /api/v3/indexer?apikey=deadbeefcafe&sort=title'),
    'GET /api/v3/indexer?apikey=[redacted]&sort=title',
  );

  // Two secrets on one line both go.
  assert.equal(redact('ApiKey=a&password=b'), 'ApiKey=[redacted]&password=[redacted]');

  // A name with nothing after it is prose, not a value.
  assert.equal(redact('the indexer token was rejected by Prowlarr'), 'the indexer token was rejected by Prowlarr');
  assert.equal(redact('[Info] Indexer check completed'), '[Info] Indexer check completed');
});

test('a tail comes back redacted, so a key a service printed never reaches the window', () => {
  const text = [
    '[Info] Import completed for S01E01',
    '[Warn] Prowlarr answered ApiKey=cafebabe12345678 for the app it provisioned',
    '[Info] Refresh completed',
  ].join('\n');

  assert.deepEqual(tailFile({ file: 'radarr.txt', size: 3, read: readOf(text) }), [
    '[Info] Import completed for S01E01',
    '[Warn] Prowlarr answered ApiKey=[redacted] for the app it provisioned',
    '[Info] Refresh completed',
  ]);
});

test('a service that has not written a log yet is an empty tail, not a refusal', () => {
  assert.deepEqual(tailFile({ file: 'radarr.txt', read: readFails('ENOENT') }), []);
});

test('a log that is there but unreadable is a refusal, not a blank', () => {
  assert.throws(
    () => tailFile({ service: 'radarr', file: 'radarr.txt', read: readFails('EACCES') }),
    (error) => error instanceof LogsError && /radarr cannot be read \(EACCES\)/.test(error.message),
  );
});

test('a tail with no file or no usable size is refused before it reads anything', () => {
  assert.throws(
    () => tailFile({ read: readOf('') }),
    (error) => error instanceof LogsError && /was given no log file/.test(error.message),
  );
  assert.throws(
    () => tailFile({ file: 'radarr.txt', size: 0, read: readOf('') }),
    (error) => error instanceof LogsError && /no usable tail size \(0\)/.test(error.message),
  );
});

test('the real read is the one a real log file goes through, redacted and capped', () => {
  const root = mkdtempSync(join(tmpdir(), 'skipparr-logs-'));

  try {
    const file = join(root, 'radarr.txt');
    const lines = Array.from({ length: 15 }, (_, i) => `[Info] Import completed, line ${i + 1}`);
    lines.push('[Warn] Prowlarr answered ApiKey=cafebabe12345678 for the app it provisioned');
    writeFileSync(file, lines.join('\n'), 'utf8');

    const tail = tailFile({ service: 'radarr', file, size: 5 });

    assert.equal(tail.length, 5);
    assert.equal(tail[0], '[Info] Import completed, line 12', 'the cap keeps the last lines, not the first');
    assert.equal(tail[4], '[Warn] Prowlarr answered ApiKey=[redacted] for the app it provisioned');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the tail a supervisor keeps is redacted before it is returned', async () => {
  const child = fakeChild(4100);
  const supervisor = createSupervisor({
    exe: 'Radarr.exe',
    dir: 'data',
    port: 7878,
    ping: async () => ({ status: 'OK' }),
    spawn: () => child,
    killTree: async () => 0,
    sleep: async () => {},
  });

  await supervisor.start();
  child.stdout.emit('data', '[Info] Prowlarr provisioned with ApiKey=cafebabe12345678\n');

  assert.deepEqual(supervisor.status().tail, ['[Info] Prowlarr provisioned with ApiKey=[redacted]']);
});

test('a restart asks one supervisor, and the other service keeps its status and its view', async () => {
  let tick = 0;
  const now = () => Date.parse('2026-12-12T00:00:00Z') + tick++ * 1000;

  const views = [];
  const host = createTabHost({
    ports: { radarr: 7878, sonarr: 8989, prowlarr: 9696, flaresolverr: 8191 },
    createView(tab) {
      const view = { tab: tab.id };
      views.push(view);

      return view;
    },
  });
  host.activate('radarr');
  host.activate('sonarr');

  const made = { radarr: 0, sonarr: 0 };
  const supervisorFor = (service) => {
    const base = { radarr: 1000, sonarr: 2000 }[service];
    let current = null;

    return createSupervisor({
      exe: `${service}.exe`,
      dir: `data\\${service}`,
      port: { radarr: 7878, sonarr: 8989 }[service],
      ping: async () => ({ status: 'OK' }),
      spawn: () => {
        current = fakeChild(base + ++made[service]);

        return current;
      },
      killTree: async () => {
        current.emit('exit', 0, null);

        return 0;
      },
      sleep: async () => {},
      now,
    });
  };

  const radarr = supervisorFor('radarr');
  const sonarr = supervisorFor('sonarr');
  await radarr.start();
  await sonarr.start();

  const sonarrBefore = sonarr.status();
  const radarrBefore = radarr.status();

  const restarted = await radarr.restart({ attempt: 1 });

  assert.equal(restarted.pid, radarrBefore.pid + 1, 'the restart is a new process for the one service');
  assert.deepEqual(sonarr.status(), sonarrBefore, 'the other service keeps its state, its pid and its clock');
  assert.equal(views.length, 2, 'a restart created no view and replaced none');
  assert.equal(host.view('radarr'), views[0]);
  assert.equal(host.view('sonarr'), views[1]);
});
