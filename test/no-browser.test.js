import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { WEB_PREFERENCES, applyPolicy } from '../app/policy.mjs';
import { prepareService, readConfig } from '../app/services/layout.mjs';
import { createSupervisor } from '../app/services/supervisor.mjs';

/**
 * The one promise this product makes about a browser: it never opens one, and it never asks the
 * person in front of it to sign in to a service it started.
 *
 * The directory these tests prepare is a copy of a state an earlier version leaves behind - a
 * `config.xml` with `LaunchBrowser` True and a Forms sign-in required - because that file is the
 * whole defect: the seed only decides for a file nobody has written yet, and an install that
 * upgraded over one kept the switch on and started a browser tab on the desktop.
 *
 * Where a browser can be reached, and what this file does about each:
 *
 * - The service's own `LaunchBrowser` key, read at start: the service launches the desktop's
 *   default browser itself. Fixed by the key, and by the build's own `nobrowser` switch, which
 *   `docs/plan.md` reads from `Radarr.Host`'s switch table.
 * - `shell.openExternal`, the Electron shell's way to hand a URL to the desktop: `app/` has no
 *   call to it, and the gate below fails the tree if one is added.
 * - `window.open` from a service page, which Electron turns into a second `BrowserWindow`:
 *   `policy.mjs` answers a loopback URL with `allow`, so a service's own page can still open its
 *   own loopback window and never a browser, and `applyPolicy` denies anything else.
 * - Our own chrome's navigation: `main.mjs` refuses every navigation but `app://skipparr`.
 *
 * What no test here can see is a service that launches a browser some other way than the key or
 * the switch; the pinned binaries are the authority, and the switch is why the key alone is not
 * relied on.
 */

/** A root a test owns, removed even when the test fails. */
function root(t) {
  const dir = mkdtempSync(join(tmpdir(), 'skipparr-nobrowser-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  return dir;
}

/** The file an earlier version leaves: every key the pinned build writes, browser and forms on. */
const OLD_STATE = [
  '<Config>',
  '<BindAddress>127.0.0.1</BindAddress>',
  '<Port>7878</Port>',
  '<SslPort>9898</SslPort>',
  '<EnableSsl>False</EnableSsl>',
  '<LaunchBrowser>True</LaunchBrowser>',
  '<ApiKey>0123456789abcdef0123456789abcdef</ApiKey>',
  '<AuthenticationMethod>Forms</AuthenticationMethod>',
  '<AuthenticationRequired>Enabled</AuthenticationRequired>',
  '<Branch>master</Branch>',
  '<LogLevel>info</LogLevel>',
  '<InstanceName>Radarr</InstanceName>',
  '<AnalyticsEnabled>False</AnalyticsEnabled>',
  '</Config>',
  '',
].join('\r\n');

/** The directory a service reads, holding the file an upgrade found there, under a root a test owns. */
function oldState(t, service = 'radarr', port = 7878) {
  const base = root(t);
  const dir = join(base, 'data', service);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'config.xml'), OLD_STATE.replace('<Port>7878</Port>', `<Port>${port}</Port>`), 'utf8');

  return { base, dir, file: join(dir, 'config.xml') };
}

/** A probe that answers with the verdict a test names, so nothing opens a socket. */
function probeAnswering(verdict) {
  return async () => verdict;
}

/** A spawn that records its arguments and answers a live-looking child, so no process starts. */
function spawnSpy() {
  const calls = [];
  const spawn = (exe, args, options) => {
    calls.push({ exe, args, options });
    const { EventEmitter } = process.getBuiltinModule('node:events');
    const child = new EventEmitter();
    child.pid = 4242;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = { on() {}, end() {}, write() {} };
    Object.assign(child.stdout, { setEncoding() {} });
    Object.assign(child.stderr, { setEncoding() {} });

    return child;
  };

  return { calls, spawn };
}

test('a start that finds the old file switches the browser off in it and on the start line', async (t) => {
  const found = root(t);
  const base = join(found, 'data', 'radarr');
  mkdirSync(base, { recursive: true });
  const file = join(base, 'config.xml');
  writeFileSync(file, OLD_STATE, 'utf8');

  const prepared = await prepareService({ service: 'radarr', root: found, probe: probeAnswering('free') });

  const onDisk = readFileSync(file, 'utf8');
  assert.match(onDisk, /<LaunchBrowser>False<\/LaunchBrowser>/, 'the switch the old file carried is off');
  assert.match(onDisk, /<InstanceName>Radarr<\/InstanceName>/, 'and the rest of the file is the file it was');
  assert.equal(prepared.created, false, 'nothing was seeded: the file was already there');

  const { calls, spawn } = spawnSpy();
  const supervisor = createSupervisor({
    service: 'radarr',
    exe: join(base, 'vendor', 'Radarr.exe'),
    dir: prepared.dir,
    port: prepared.port,
    ping: async () => {},
    spawn,
    sleep: async () => {},
    now: () => 0,
  });

  await supervisor.start();

  const [call] = calls;
  assert.ok(call, 'the service was started once');
  assert.ok(
    call.args.includes('/nobrowser'),
    `the start line carries the build's own nobrowser switch (got ${JSON.stringify(call.args)})`,
  );
});

test('a start that finds a Forms sign-in turns it off for loopback, and only for loopback', async (t) => {
  const { base, file } = oldState(t);

  await prepareService({ service: 'radarr', root: base, probe: probeAnswering('free') });

  const values = readConfig(join(base, 'data', 'radarr'));
  assert.equal(values.AuthenticationMethod, 'Forms', 'the method the user chose is theirs, and stays');
  assert.equal(
    values.AuthenticationRequired,
    'DisabledForLocalAddresses',
    'the build answers a loopback request without a form, and still asks from anywhere else',
  );
  assert.equal(values.BindAddress, '127.0.0.1', 'and the service is still loopback only');
  assert.match(readFileSync(file, 'utf8'), /\r\n/, 'the endings the service wrote survive the rewrite');
});

/**
 * The rule, as a check over the tree rather than a promise in a header.
 *
 * A module under `app/` is what ships, so one that reaches for the desktop's browser is the
 * defect back. The patterns below are the three ways a Node or Electron module does it, and any
 * of them anywhere in `app/` is a failure, not a warning - the fix is the loopback URL the app
 * already has a view for. `test/` is not read: a test that names a pattern to prove it is
 * refused is the proof, not the defect.
 *
 * What this check cannot see is a service opening a browser itself. That is the pinned build's
 * `LaunchBrowser` key and its `nobrowser` switch, which the two tests above read, and the switch
 * is why this file's name is not the only thing standing between the tree and a Firefox tab.
 */
const APP = join(dirname(fileURLToPath(import.meta.url)), '..', 'app');

const REACHES = [
  { name: 'shell.openExternal', pattern: /\bopenExternal\s*\(/ },
  { name: 'a spawned browser or URL opener', pattern: /\b(?:spawn|spawnSync|exec|execSync|execFile|execFileSync)\s*\(\s*['"`](?:cmd|cmd\.exe|start|open|xdg-open|explorer|explorer\.exe)['"`]/i },
  { name: 'a named browser process', pattern: /\b(?:spawn|exec[A-Za-z]*)\s*\(\s*['"`](?:firefox|msedge|brave|chromium|chrome)(?:\.exe)?['"`]/i },
  { name: 'a shell start of a URL', pattern: /['"`]start['"`]\s*,?\s*\[?\s*['"`]?https?:/i },
];

/** Every module that ships, read as text, so one file cannot hide behind another's header. */
function shipped() {
  const found = [];
  for (const entry of readdirSync(APP, { withFileTypes: true, recursive: true })) {
    if (entry.isFile() === false) continue;
    if (entry.name.endsWith('.mjs') === false && entry.name.endsWith('.js') === false) continue;

    const file = join(entry.parentPath ?? entry.path, entry.name);
    found.push({ file, text: readFileSync(file, 'utf8') });
  }

  return found;
}

test('no module in app/ can open the desktop browser, and a loopback window.open stays a window', () => {
  const modules = shipped();
  assert.ok(modules.length > 5, 'the tree under app/ was read, not skipped');

  const offenders = [];
  for (const { file, text } of modules) {
    for (const { name, pattern } of REACHES) {
      if (pattern.test(text)) offenders.push(`${file.replace(APP, 'app')}: ${name}`);
    }
  }

  assert.deepEqual(offenders, [], 'a module reaching a browser is the defect this file exists to refuse');
});

test('the window-open policy lets a service page open a loopback window and denies anything else', () => {
  const handlers = [];
  const webContents = { on: () => {}, setWindowOpenHandler: (handler) => handlers.push(handler) };

  applyPolicy(webContents);

  assert.equal(handlers.length, 1, 'the view answers window.open through the policy');
  assert.deepEqual(handlers[0]({ url: 'http://127.0.0.1:7878/activity' }), { action: 'allow' });
  assert.deepEqual(handlers[0]({ url: 'https://example.com/signin' }), { action: 'deny' });
  assert.deepEqual(handlers[0]({ url: 'http://localhost:7878/' }), { action: 'deny' }, 'a name is not loopback');
  assert.equal(WEB_PREFERENCES.nodeIntegration, false, 'and nothing a page runs can reach Node');
});
