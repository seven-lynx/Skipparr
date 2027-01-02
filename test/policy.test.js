import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import {
  CHROME_URL,
  WEB_PREFERENCES,
  applyPolicy,
  chromeFile,
  isAllowedUrl,
  isChromeUrl,
  viewPreferences,
} from '../app/policy.mjs';

/**
 * The shell's policy, proven as data.
 *
 * A fake `webContents` records the three listeners the policy attaches and the window-open
 * handler it installs, so no Electron process is launched and no page is loaded. The main
 * process is read as source, because the one thing a test cannot construct is a real view, and
 * "every view is given it" would otherwise be a claim about a line nobody checks.
 */

/** A `webContents` stand-in that only records what the policy registers. */
function fakeWebContents() {
  const handlers = new Map();
  const prevented = [];
  let openHandler = null;

  return {
    prevented,
    on(event, handler) {
      handlers.set(event, handler);
    },
    setWindowOpenHandler(handler) {
      openHandler = handler;
    },
    navigate(url) {
      const event = { preventDefault: () => prevented.push(url) };
      handlers.get('will-navigate')(event, url);
    },
    openWindow(url) {
      return openHandler({ url });
    },
    attachWebview(params, webPreferences = {}) {
      const event = { preventDefault: () => prevented.push(params?.src) };
      handlers.get('will-attach-webview')(event, webPreferences, params);
      return webPreferences;
    },
  };
}

test('every view gets context isolation on, node integration off and sandbox on', () => {
  assert.equal(WEB_PREFERENCES.contextIsolation, true);
  assert.equal(WEB_PREFERENCES.nodeIntegration, false);
  assert.equal(WEB_PREFERENCES.nodeIntegrationInWorker, false);
  assert.equal(WEB_PREFERENCES.nodeIntegrationInSubFrames, false);
  assert.equal(WEB_PREFERENCES.sandbox, true);
  assert.equal(WEB_PREFERENCES.webviewTag, false);
  assert.equal(WEB_PREFERENCES.webSecurity, true);
  assert.equal(WEB_PREFERENCES.allowRunningInsecureContent, false);
});

test('a service view gets its tab\'s own partition on top of the shared policy', () => {
  const prefs = viewPreferences({ id: 'sonarr', partition: 'persist:sonarr' });

  assert.equal(prefs.partition, 'persist:sonarr');
  assert.equal(prefs.contextIsolation, true);
  assert.equal(prefs.nodeIntegration, false);
  assert.equal(prefs.sandbox, true);
  assert.notEqual(prefs, WEB_PREFERENCES, 'the shared policy is not mutated by one tab');
  assert.equal(WEB_PREFERENCES.partition, undefined, 'no tab receives the default session by accident');

  assert.throws(() => viewPreferences({ id: 'sonarr' }), /needs a tab with its own persist partition/);
  assert.throws(() => viewPreferences({ id: 'sonarr', partition: 'shared' }), /needs a tab with its own persist partition/);

  const main = readFileSync(new URL('../app/main.mjs', import.meta.url), 'utf8');
  assert.match(main, /new WebContentsView\(\{ webPreferences: viewPreferences\(tab\) \}\)/, 'the shell gives every tab view its own session');
});

test('only http on 127.0.0.1 is allowed', () => {
  assert.equal(isAllowedUrl('http://127.0.0.1:7878'), true);
  assert.equal(isAllowedUrl('http://127.0.0.1'), true);
  assert.equal(isAllowedUrl('http://127.0.0.1:7878/settings/general'), true);

  for (const url of [
    'https://127.0.0.1:7878',
    'http://localhost:7878',
    'http://192.168.1.10:7878',
    'http://example.com',
    'http://127.0.0.1.evil.example:7878',
    'file:///C:/Windows/win.ini',
    'javascript:alert(1)',
    '',
    null,
    undefined,
  ]) {
    assert.equal(isAllowedUrl(url), false, `${String(url)} must be refused`);
  }
});

test('our own page is this scheme and this host, and nothing else is', () => {
  assert.equal(isChromeUrl(CHROME_URL), true);
  assert.equal(isChromeUrl('app://skipparr/status.js'), true);

  for (const url of [
    'app://elsewhere/index.html',
    'app://skipparr.example.com/index.html',
    'http://127.0.0.1:7878',
    'file:///C:/Windows/win.ini',
    'https://example.com',
    'app:index.html',
    '',
    null,
  ]) {
    assert.equal(isChromeUrl(url), false, `${String(url)} must be refused`);
  }
});

test('a chrome URL resolves inside the renderer tree, or not at all', () => {
  const root = join('repo', 'app', 'renderer');

  const page = chromeFile(CHROME_URL, root);
  assert.equal(page.file, resolve(root, 'index.html'));
  assert.equal(page.type, 'text/html');
  assert.equal(
    chromeFile('app://skipparr/status.js', root).type,
    'text/javascript',
    'a module script served as anything else is a bar that never paints',
  );

  // A dot segment is resolved by the URL parser - plainly or percent-encoded - before the
  // handler sees it, so it names a file inside the tree and cannot climb out of it.
  for (const url of ['app://skipparr/../secret.js', 'app://skipparr/%2e%2e/secret.js']) {
    assert.equal(chromeFile(url, root).file, resolve(root, 'secret.js'), `${url} lands inside the tree`);
  }

  for (const url of [
    'app://skipparr/%2e%2e%2fsecret.js',
    'app://skipparr/..%5csecret.js',
    'app://skipparr/%zz.js',
    'app://skipparr/C:/Windows/win.ini',
    'app://skipparr/index.exe',
    'app://skipparr/',
    'app://elsewhere/index.html',
    'https://example.com/index.html',
  ]) {
    assert.equal(chromeFile(url, root), null, `${url} must be refused before a byte is read`);
  }

  assert.throws(() => chromeFile(CHROME_URL, ''), /chrome needs a directory to be served from/);
});

test('navigation off loopback is refused and loopback navigation is left alone', () => {
  const contents = fakeWebContents();
  applyPolicy(contents);

  contents.navigate('http://127.0.0.1:8989/series');
  contents.navigate('https://example.com/');

  assert.deepEqual(contents.prevented, ['https://example.com/']);
});

test('window.open is answered from the allowlist', () => {
  const contents = fakeWebContents();
  applyPolicy(contents);

  assert.deepEqual(contents.openWindow('http://127.0.0.1:9696'), { action: 'allow' });
  assert.deepEqual(contents.openWindow('https://example.com'), { action: 'deny' });
});

test('a webview attaching off loopback is refused and an allowed one is hardened', () => {
  const contents = fakeWebContents();
  applyPolicy(contents);

  assert.deepEqual(contents.attachWebview({ src: 'https://example.com' }), {});
  assert.deepEqual(contents.prevented, ['https://example.com']);

  const prefs = contents.attachWebview(
    { src: 'http://127.0.0.1:7878' },
    { contextIsolation: false, nodeIntegration: true, sandbox: false },
  );

  assert.equal(prefs.contextIsolation, true);
  assert.equal(prefs.nodeIntegration, false);
  assert.equal(prefs.sandbox, true);
});

test('main.mjs gives the preferences to every view, serves its own page, and hands a launch one stop', () => {
  const main = readFileSync(new URL('../app/main.mjs', import.meta.url), 'utf8');

  assert.match(main, /new WebContentsView\(\{ webPreferences: viewPreferences\(tab\) \}\)/);
  assert.match(main, /applyPolicy\(view\.webContents\)/);
  assert.match(main, /import \{[^}]*WEB_PREFERENCES[^}]*\} from '\.\/policy\.mjs'/);
  assert.match(main, /protocol\.registerSchemesAsPrivileged\(/, 'the scheme is registered before the app is ready');
  assert.match(main, /loadURL\(CHROME_URL\)/, 'the window opens on our own page');
  assert.match(main, /if \(!isChromeUrl\(url\)\) event\.preventDefault\(\)/, 'and it goes nowhere else');
  assert.match(
    main,
    /createQuitPath\(\{ app, services: \[stopRunning, stopPolling, installOnQuit\] \}\)/,
    'the quit path reads the services a launch registered, not the empty list it was built with',
  );
});
