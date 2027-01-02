import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { UpdaterError, createPendingInstall, runInstaller } from '../app/updater.mjs';

/**
 * The installer a verified download leaves, and the one moment it may run.
 *
 * Nothing here executes anything: the spawn is an argument and every case reads the call it would
 * have made. The rule the whole slice rests on is in this file - only a path this process hashed
 * can be spawned, exactly once, as a silent per-user install.
 */

/** A temp folder with one small file in it, which stands in for a downloaded installer. */
function downloaded(t) {
  const root = mkdtempSync(join(tmpdir(), 'skipparr-install-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const path = join(root, 'Skipparr-9.9.9-win-x64.exe');
  writeFileSync(path, 'the installer, pretend');

  return path;
}

/** The answer `downloadAsset` gives, which is what `remember` accepts and nothing else. */
function verified(path) {
  return {
    path,
    name: 'Skipparr-9.9.9-win-x64.exe',
    sha512: createHash('sha512').update(readFileSync(path)).digest('base64'),
    size: readFileSync(path).length,
    reused: false,
  };
}

/** A spawn that records its call and answers what a started process would. */
function spawner() {
  const calls = [];
  const spawn = (command, args, options) => {
    calls.push({ command, args, options });

    return { once: () => {}, on: () => {} };
  };

  return { spawn, calls };
}

test('a verified download is spawned once, silently, at the path that was hashed', async (t) => {
  const path = downloaded(t);
  const pending = createPendingInstall();
  pending.remember(verified(path));

  const { spawn, calls } = spawner();
  const started = await runInstaller({ pending, spawn });

  assert.equal(started.ran, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, path, 'the file that was hashed, not a name looked up again');
  assert.deepEqual(calls[0].args, ['/S'], 'the NSIS silent switch, which is a per-user install');
  assert.equal(calls[0].options.stdio, 'ignore');
  assert.equal(calls[0].options.shell, undefined, 'no shell parses the path');
});

test('a path this process did not verify is refused, and nothing is started', async (t) => {
  const path = downloaded(t);
  const { spawn, calls } = spawner();

  assert.throws(() => createPendingInstall().remember({ path, name: 'other.exe' }), /no hash/);
  assert.throws(() => createPendingInstall().remember({ path: 'relative.exe', sha512: 'x' }), /did not verify/);
  assert.throws(() => createPendingInstall().remember({ path, sha512: '', name: 'a.exe' }), /no hash/);

  const started = await runInstaller({ pending: createPendingInstall(), spawn });
  assert.equal(started.ran, false);
  assert.deepEqual(calls, [], 'nothing was started for a path nobody hashed');
});

test('the installer runs once, and a second quit runs nothing', async (t) => {
  const path = downloaded(t);
  const pending = createPendingInstall();
  pending.remember(verified(path));

  const { spawn, calls } = spawner();
  await runInstaller({ pending, spawn });
  const second = await runInstaller({ pending, spawn });

  assert.equal(calls.length, 1, 'the same installer is not started twice');
  assert.equal(second.ran, false);
  assert.equal(second.reason, 'nothing to install');
});

test('a file that is no longer there is a refusal rather than a spawn that fails', async (t) => {
  const path = downloaded(t);
  const pending = createPendingInstall();
  pending.remember(verified(path));
  rmSync(path);

  const { spawn, calls } = spawner();

  await assert.rejects(runInstaller({ pending, spawn }), /is no longer there/);
  assert.deepEqual(calls, []);
});

test('a quit with nothing verified runs nothing at all', async () => {
  const { spawn, calls } = spawner();
  const started = await runInstaller({ pending: createPendingInstall(), spawn });

  assert.equal(started.ran, false);
  assert.deepEqual(calls, []);
});

test('the remembered path is the one downloadAsset answered, named as that answer named it', (t) => {
  const path = downloaded(t);
  const pending = createPendingInstall();

  assert.throws(() => pending.remember({ path: 'relative.exe', sha512: 'x' }), /did not verify/);
  assert.equal(pending.pending(), null);

  pending.remember(verified(path));
  assert.deepEqual(pending.pending(), { path, name: 'Skipparr-9.9.9-win-x64.exe' });
});

test('a spawn that throws is a refusal naming the file, not a quit that dies', async (t) => {
  const path = downloaded(t);
  const pending = createPendingInstall();
  pending.remember(verified(path));

  await assert.rejects(
    runInstaller({
      pending,
      spawn: () => {
        throw Object.assign(new Error('denied'), { code: 'EACCES' });
      },
    }),
    /could not be started \(EACCES\)/,
  );
});

/**
 * The drill, and the boundary it holds.
 *
 * The end-to-end path is proven against a loopback server serving a fixture: the feed is read, the
 * file is fetched, hashed, and a tampered copy is refused and deleted. No installer runs - the real
 * one is the owner's to run, and this tree is not allowed to install anything on their machine.
 */

const DRILL = new URL('../scripts/update-drill.mjs', import.meta.url);

test('the drill prints its four lines and refuses to install anything', async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const run = promisify(execFile);

  const { stdout } = await run(process.execPath, [DRILL.pathname.slice(1)], { windowsHide: true });

  assert.match(stdout, /^check: 0\.2\.1 -> 9\.9\.9$/m);
  assert.match(stdout, /^download: \d+ bytes, sha512 ok$/m);
  assert.match(stdout, /^verify: ok, reused the file already there$/m);
  assert.match(stdout, /^refuse: sha512 .*, got .* - deleted$/m);
  assert.match(stdout, /^install: not run - the real-installer drill is the owner's$/m);

  await assert.rejects(
    run(process.execPath, [DRILL.pathname.slice(1), '--install'], { windowsHide: true }),
    (error) => {
      assert.match(error.stderr, /never runs an installer/);
      assert.equal(error.code, 2);

      return true;
    },
  );
});

test('the drill reaches nothing but loopback', async () => {
  const { readFile } = await import('node:fs/promises');
  const { pathToFileURL } = await import('node:url');
  const text = await readFile(pathToFileURL(DRILL.pathname.slice(1)), 'utf8');

  assert.match(text, /listen\(0, '127\.0\.0\.1'/);
  // Anchored at the scheme and the host separator, so this names a URL whose host is GitHub and not
  // any string that happens to carry the word - and a drill that spells `https://github.com/...`
  // anywhere still fails it.
  assert.doesNotMatch(text, /\/\/github\.com(?=[/:'"\s])/, 'the drill never reaches the real feed');
});

/**
 * The rule, as a check over the tree: nothing under `app/` starts an executable it was not given.
 *
 * `installUpdate` was written for electron-updater's `quitAndInstall` and is called by no launch; the
 * path this slice adds runs a file only through `runInstaller`. So the two spawns a shipped launch can
 * take are the service supervisor's own binary - resolved from the pin under the vendor tree - and
 * `runInstaller` in `app/updater.mjs`. Anything else is a second way to execute something, which is
 * exactly what nobody can review.
 */

test('no module in app/ spawns a process the update path did not verify', async () => {
  const { readFile, readdir } = await import('node:fs/promises');
  const { pathToFileURL } = await import('node:url');

  const APP = new URL('../app/', import.meta.url);
  const files = await readdir(pathToFileURL(APP.pathname.slice(1)), { recursive: true });

  const spawners = [];
  for (const file of files) {
    if (!/\.(mjs|js)$/.test(file)) continue;

    const text = await readFile(new URL(file.split('\\').join('/'), APP), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      if (!/\bspawn\w*\s*\(/.test(line)) continue;
      if (/^\s*(?:\/\/|\*)/.test(line)) continue;

      spawners.push({ file: file.split('\\').join('/'), line: line.trim() });
    }
  }

  const offenders = spawners.filter(
    ({ file, line }) =>
      // The updater's one spawn takes the path `runInstaller` was handed, and nothing else.
      !(file === 'updater.mjs' && /spawn\(held\.path, \['\/S'\]/.test(line)) &&
      // The supervisor starts a pinned binary from the vendor tree.
      !(file === 'services/job.mjs' && /spawn\(/.test(line)) &&
      // The supervisor starts the services themselves, from the pinned vendor tree, and nothing else.
      !(file === 'services/supervisor.mjs' && /^\s*child = spawn\(exe,/.test(line)) &&
      // And ends one tree with the operating system's own killer, which runs no file of ours.
      !(file === 'services/supervisor.mjs' && /spawnProcess\('taskkill\.exe'/.test(line)),
  );

  assert.deepEqual(offenders, [], 'a spawn that is not the pinned service or the verified installer');
  assert.ok(spawners.length >= 2, 'the tree was read, not skipped');
});
