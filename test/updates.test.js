import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { compareVersions, createUpdateCheck, updateState } from '../app/updater.mjs';
import { aboutMarkup } from '../app/renderer/about.js';

/**
 * The check a person can click: a read that happens when they ask, and the sentence they get back.
 *
 * The feed is read once per launch today, which is right for a repaint and wrong for a request - a
 * window left open for a week would keep saying what was true on the day it started. This is the
 * seam that makes a click a read, and the panel that paints its three honest answers: up to date,
 * an update with the version it would become, or the reason the read failed. None of them opens a
 * browser: the whole point of this window is that it is not one.
 */

/** The published `latest.yml` of 0.2.1, measured 2027-01-01. */
const PUBLISHED = [
  'version: 0.2.1',
  'files:',
  '  - url: Skipparr-0.2.1-win-x64.exe',
  '    sha512: KBp7LkTgtq8hdecqXzMtlhYw5cdkawiyhtVRfxt3lwlY4IIWKgGTbYtK41+5RYLkEqjH8l0x8FfChhF0KAZwig==',
  '    size: 434276603',
  'path: Skipparr-0.2.1-win-x64.exe',
  'sha512: KBp7LkTgtq8hdecqXzMtlhYw5cdkawiyhtVRfxt3lwlY4IIWKgGTbYtK41+5RYLkEqjH8l0x8FfChhF0KAZwig==',
  '',
].join('\n');

/** A feed that answers what it is given, counting the reads, so a click can be counted too. */
function feeds(status, text) {
  const urls = [];
  const get = async (url) => {
    urls.push(url);
    return { status, text };
  };

  return { get, urls };
}

test('a click reads the feed then, not once per launch', async () => {
  let version = '0.2.1';
  const reads = [];
  const check = createUpdateCheck({
    current: '0.2.1',
    get: async () => {
      reads.push(version);
      return { status: 200, text: PUBLISHED.replace('version: 0.2.1', `version: ${version}`) };
    },
  });

  const first = await check.check();
  assert.equal(first.state, 'current');
  assert.equal(reads.length, 1);

  version = '0.2.2';
  const second = await check.check();
  assert.equal(second.state, 'available', 'the second click is a second read');
  assert.equal(reads.length, 2);
});

test('the answer says what was read and when, so the panel cannot show a stale number as fresh', async () => {
  const check = createUpdateCheck({
    current: '0.2.1',
    get: feeds(200, PUBLISHED).get,
    now: () => new Date('2027-01-01T12:00:00.000Z'),
  });

  assert.equal(check.answer(), null, 'nothing is read until somebody asks');

  await check.check();

  const answer = check.answer();
  assert.equal(answer.state, 'current');
  assert.equal(answer.current, '0.2.1');
  assert.equal(answer.readAt, '2027-01-01T12:00:00.000Z');
});

test('a click while a read is already running joins it rather than asking twice', async () => {
  const { get, urls } = feeds(200, PUBLISHED);
  const check = createUpdateCheck({ current: '0.2.1', get });

  const [a, b] = await Promise.all([check.check(), check.check()]);

  assert.equal(urls.length, 1, 'two clicks in one breath are one question');
  assert.deepEqual(a, b);
});

test('a failed read is the answer, in the words the reader already uses, and the next click tries again', async () => {
  let status = 500;
  const check = createUpdateCheck({ current: '0.2.1', get: async () => ({ status, text: '' }) });

  const failed = await check.check();
  assert.equal(failed.state, 'unreadable');
  assert.match(failed.reason, /latest\.yml answered 500/);
  assert.ok(failed.readAt, 'a failed read is still a read, and says when');

  status = 200;
  const answered = await check.check();
  assert.equal(answered.state, 'unreadable', 'an empty body is still a refusal, and the reader says why');
  assert.match(answered.reason, /is empty/);
});

test('a portable build answers its sentence without reading the feed at all', async () => {
  const { get, urls } = feeds(200, PUBLISHED);
  const check = createUpdateCheck({ current: '0.2.1', portable: true, get });

  const answer = await check.check();

  assert.equal(answer.state, 'cannot');
  assert.match(answer.reason, /cannot replace itself while it runs/);
  assert.equal(urls.length, 0, 'a portable copy downloads nothing and asks nothing');
});

test('the panel paints the check, its three answers, and no link anywhere', () => {
  const upToDate = aboutMarkup({
    version: '0.2.1',
    update: { state: 'current', current: '0.2.1', latest: '0.2.1', reason: null },
  });
  assert.match(upToDate, /up to date: 0\.2\.1/);
  assert.match(upToDate, /Check for updates/, 'the panel carries the control');

  const available = aboutMarkup({
    version: '0.2.1',
    update: { state: 'available', current: '0.2.1', latest: '0.2.2', reason: null, asset: { url: 'a', size: 1, sha512: 'b' } },
  });
  assert.match(available, /update available: 0\.2\.2/);
  assert.match(available, /on 0\.2\.1/, 'both versions are named, so a person knows what they are on');

  const failed = aboutMarkup({
    version: '0.2.1',
    update: { state: 'unreadable', current: '0.2.1', latest: null, reason: 'latest.yml answered 404' },
  });
  assert.match(failed, /could not be read/);
  assert.match(failed, /latest\.yml answered 404/, 'the reason is painted rather than swallowed');

  for (const markup of [upToDate, available, failed]) {
    assert.doesNotMatch(markup, /<a\b|href=|target=_blank|github\.com/, 'the panel never offers a way into a browser');
  }
});

test('a reason that carries markup cannot break out of the panel it is painted in', () => {
  const markup = aboutMarkup({
    version: '0.2.1',
    update: { state: 'unreadable', current: '0.2.1', latest: null, reason: '<img src=x onerror=alert(1)>' },
  });

  assert.doesNotMatch(markup, /<img/);
  assert.match(markup, /&lt;img/);
});

/**
 * The wiring a click travels: channel names in three files, and the page's own handler.
 *
 * A preload that spells a channel differently from the main process is a button that does nothing,
 * and a panel that never subscribes is one that never hears the answer. Both are read as text here,
 * the way `test/chrome.test.js` reads the preload against its model, because an Electron
 * `BrowserWindow` is not something the suite opens.
 */

/**
 * The comparison the whole slice rests on, asked about the pair the suite never tried.
 *
 * `test/updater.test.js` proved `0.0.10` against `0.0.9`, which is one number against another of
 * the same length. A major that is one digit against a major that is two - 9 against 45 - was never
 * asked, and the reader split its input on a character class that kept nothing apart and compared a
 * single number against a single number. Every pair with a smaller major read as newer than a build
 * with a larger one, which is a build that never updates.
 */

test('a larger major is newer than a smaller one, whatever the digits are', () => {
  assert.equal(compareVersions('9.9.9', '45.8.3'), -1, '9 is older than 45');
  assert.equal(compareVersions('45.8.3', '9.9.9'), 1);
  assert.equal(compareVersions('10.0.0', '9.0.0'), 1, 'and 10 is newer than 9');
  assert.equal(compareVersions('2.0.0', '10.0.0'), -1);
});

test('the three parts are compared in turn, not as one number', () => {
  assert.equal(compareVersions('0.9.0', '0.10.0'), -1, 'the minor decides before the patch is read');
  assert.equal(compareVersions('0.10.0', '0.9.0'), 1);
  assert.equal(compareVersions('0.0.10', '0.0.9'), 1);
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
});

test('an available answer follows that comparison, in both directions', () => {
  assert.equal(updateState({ current: '45.8.3', latest: '9.9.9' }).state, 'current', '9.9.9 is older');
  assert.equal(updateState({ current: '9.9.9', latest: '45.8.3' }).state, 'available');
  assert.equal(updateState({ current: '0.2.1', latest: '0.2.2' }).state, 'available');
});

const MAIN = readFileSync(new URL('../app/main.mjs', import.meta.url), 'utf8');
const PRELOAD = readFileSync(new URL('../app/preload.cjs', import.meta.url), 'utf8');
const PAGE = readFileSync(new URL('../app/renderer/index.html', import.meta.url), 'utf8');
const CHROME = readFileSync(new URL('../app/chrome.mjs', import.meta.url), 'utf8');

test('the two update channels are declared once and used by the same names', () => {
  assert.match(CHROME, /export const UPDATE_CHANNEL = 'skipparr:update'/);
  assert.match(CHROME, /export const UPDATE_CHECK_CHANNEL = 'skipparr:update-check'/);
  assert.match(PRELOAD, /ipcRenderer\.send\('skipparr:update-check'\)/);
  assert.match(PRELOAD, /ipcRenderer\.on\('skipparr:update'/);
  assert.match(MAIN, /ipcMain\.on\(UPDATE_CHECK_CHANNEL/);
  assert.match(MAIN, /send\(UPDATE_CHANNEL, answer\)/);
});

test('the bridge asks for a check and hears the answer, and nothing else about updates', () => {
  assert.match(PRELOAD, /checkForUpdates: \(\) => ipcRenderer\.send\('skipparr:update-check'\)/);
  assert.match(PRELOAD, /onUpdate: \(handler\) =>/);
  assert.doesNotMatch(PRELOAD, /download|installer|executor/i, 'the page cannot ask for a file or a launch');
});

test('the page paints the answer and its button asks the window, never a browser', () => {
  assert.match(PAGE, /skipparr\?\.onUpdate\?\./);
  assert.match(PAGE, /skipparr\?\.checkForUpdates\?\.\(\)/);
  assert.match(PAGE, /closest\('\[data-update-check\]'\)/);
  assert.doesNotMatch(PAGE, /window\.open\(|<a [^>]*href="https?:/);
});

/**
 * The menu bar: the other way in, and the one a person tries first.
 *
 * Skipparr built no application menu, so the window showed Electron's default - Reload, Toggle
 * Developer Tools, Force Reload, and a Help submenu that reaches a browser. On a product whose one
 * promise is that it is not a browser, that menu is the promise contradicted by the second thing a
 * person looks at. This reads the template the window sets, and the click handlers it carries.
 */

const MENU = readFileSync(new URL('../app/menu.mjs', import.meta.url), 'utf8');

test('the menu is three items under the product name, and none of them is a browser verb', async () => {
  const { appMenuTemplate, MENU_CHECK_LABEL } = await import('../app/menu.mjs');

  assert.equal(MENU_CHECK_LABEL, 'Check for updates');

  const clicked = [];
  const template = appMenuTemplate({
    onCheck: () => clicked.push('check'),
    onAbout: () => clicked.push('about'),
    onQuit: () => clicked.push('quit'),
  });

  assert.equal(template.length, 1, 'one root, not a row of menus');
  assert.equal(template[0].label, 'Skipparr');

  const items = template[0].submenu;
  assert.deepEqual(
    items.map((item) => (item.type === 'separator' ? '---' : item.label)),
    ['Check for updates', 'About Skipparr', '---', 'Quit'],
  );

  for (const item of items) {
    if (item.type === 'separator') continue;
    item.click();
  }
  assert.deepEqual(clicked, ['check', 'about', 'quit'], 'each item calls the handler it was given');
});

test('no menu item reloads, inspects or opens a window that is not ours', () => {
  for (const forbidden of ['reload', 'forceReload', 'toggleDevTools', 'resetZoom', 'zoomIn', 'togglefullscreen']) {
    assert.doesNotMatch(MENU, new RegExp(`['"\`]${forbidden}['"\`]`, 'i'), `${forbidden} is a browser's verb`);
  }
  assert.doesNotMatch(MENU, /role:\s*['"`](?:reload|forceReload|toggleDevTools|help)['"`]/);
  assert.doesNotMatch(MENU, /shell\.openExternal|openExternal\(/, 'the Help submenu was the way out to a browser');
});

test('the window sets that menu on launch, and nothing else does', () => {
  assert.match(MAIN, /import \{[^}]*appMenuTemplate[^}]*\} from '\.\/menu\.mjs'/);
  assert.match(MAIN, /Menu\.setApplicationMenu\(/);
  assert.match(MAIN, /onCheck: \(\) => void updateNow\(/, 'the menu item runs the same check as the button');
});
