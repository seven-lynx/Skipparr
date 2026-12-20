import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { WEB_PREFERENCES, applyPolicy, isAllowedUrl } from '../app/policy.mjs';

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

test('main.mjs gives the preferences to every view and applies the policy to every webContents', () => {
  const main = readFileSync(new URL('../app/main.mjs', import.meta.url), 'utf8');

  assert.match(main, /new WebContentsView\(\{ webPreferences: WEB_PREFERENCES \}\)/);
  assert.match(main, /applyPolicy\(view\.webContents\)/);
  assert.match(main, /import \{ WEB_PREFERENCES, applyPolicy \} from '\.\/policy\.mjs'/);
});
