import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  FEED,
  UpdaterError,
  checkForUpdate,
  compareVersions,
  isPortable,
  updateState,
  versionIn,
} from '../app/updater.mjs';
import { aboutMarkup } from '../app/renderer/about.js';

/**
 * The updater's one question and the panel that answers it.
 *
 * Nothing here reaches GitHub or installs anything: the feed is a recorded `latest.yml` handed
 * in as text, and the GET is a function. The cases that matter are the ones a string compare
 * gets wrong - `0.0.10` against `0.0.9` - and the portable build, which has to say it cannot
 * rather than offer a button that fails.
 */

/**
 * A `latest.yml` as electron-builder writes it beside an installed release.
 *
 * The `sha512` is base64 of 64 bytes because that is what the writer puts there and what the
 * reader now checks a download against: a document carrying a short string is a document this
 * product refuses to fetch from, which is the point of the check rather than an accident of the
 * fixture.
 */
const YAML = [
  'version: 0.1.0',
  'files:',
  '  - url: Skipparr-0.1.0-win-x64.exe',
  '    sha512: KBp7LkTgtq8hdecqXzMtlhYw5cdkawiyhtVRfxt3lwlY4IIWKgGTbYtK41+5RYLkEqjH8l0x8FfChhF0KAZwig==',
  '    size: 433485495',
  'path: Skipparr-0.1.0-win-x64.exe',
  'sha512: KBp7LkTgtq8hdecqXzMtlhYw5cdkawiyhtVRfxt3lwlY4IIWKgGTbYtK41+5RYLkEqjH8l0x8FfChhF0KAZwig==',
  "releaseDate: '2026-12-20T00:00:00.000Z'",
  '',
].join('\n');

/** A GET that answers one status and one body, and asserts the feed it was asked for. */
function feed(status, text) {
  return async (url) => {
    assert.equal(url, 'https://example.invalid/latest.yml', 'the caller names the feed');
    return { status, text };
  };
}

test('the version is read from the top-level line, not from a file entry', () => {
  assert.equal(versionIn(YAML), '0.1.0');
  assert.equal(versionIn("version: '1.2.3'\n"), '1.2.3', 'a quoted version is still a version');
  assert.throws(() => versionIn('files:\n  - version: 9.9.9\n'), /latest\.yml carries no version/);
  assert.throws(() => versionIn(''), /latest\.yml is empty/);
  assert.throws(() => versionIn('version: latest\n'), /latest\.yml: version is not a dotted version \(latest\)/);
});

test('versions are compared as numbers, so a tenth patch is newer than a ninth', () => {
  assert.equal(compareVersions('0.0.10', '0.0.9'), 1);
  assert.equal(compareVersions('0.10.0', '0.9.9'), 1);
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
  assert.equal(compareVersions('0.9.9', '0.10.0'), -1);
  assert.throws(() => compareVersions('1.0', '1.0.0'), /version is not a dotted version \(1\.0\)/);
});

test('a newer feed reads available, the same or an older one reads current', () => {
  assert.equal(updateState({ current: '0.0.9', latest: '0.1.0' }).state, 'available');
  assert.equal(updateState({ current: '0.1.0', latest: '0.1.0' }).state, 'current');
  assert.equal(updateState({ current: '0.1.0', latest: '0.0.9' }).state, 'current', 'a rollback is not an update');
});

test('a portable build says it cannot, whatever the feed holds', () => {
  const state = updateState({ current: '0.0.9', latest: '0.1.0', portable: true });

  assert.equal(state.state, 'cannot');
  assert.match(state.reason, /cannot replace itself while it runs/);
  assert.equal(state.latest, '0.1.0', 'the feed was read; the answer is about this build');
});

test('the feed is read once and compared, and a failed read is a refusal', async () => {
  const newer = await checkForUpdate({
    current: '0.0.9',
    feed: 'https://example.invalid/latest.yml',
    get: feed(200, YAML),
  });
  assert.equal(newer.state, 'available');
  assert.equal(newer.latest, '0.1.0');

  await assert.rejects(
    checkForUpdate({ current: '0.0.9', feed: 'https://example.invalid/latest.yml', get: feed(404, '') }),
    (error) => {
      assert.ok(error instanceof UpdaterError);
      assert.match(error.message, /^latest\.yml answered 404$/);
      return true;
    },
  );

  await assert.rejects(
    checkForUpdate({
      current: '0.0.9',
      feed: 'https://example.invalid/latest.yml',
      get: async () => {
        throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
      },
    }),
    /latest\.yml could not be reached \(ECONNRESET\)/,
  );
});

test('the default feed is this repository latest release', () => {
  assert.equal(FEED, 'https://github.com/seven-lynx/skipparr/releases/latest/download/latest.yml');
});

test('a build with an uninstaller beside it is installed, and one without is portable', () => {
  const installed = (path) => path.endsWith('Uninstall Skipparr.exe');

  assert.equal(isPortable('C:\\Users\\somebody\\AppData\\Local\\Programs\\Skipparr', installed), false);
  assert.equal(isPortable('C:\\Users\\somebody\\Downloads\\Skipparr', () => false), true);
});

test('the About panel shows the version and the answer, and offers only the check', () => {
  const current = aboutMarkup({ version: '0.1.0', update: updateState({ current: '0.1.0', latest: '0.1.0' }) });
  assert.match(current, /data-update="current"/);
  assert.match(current, /up to date: 0\.1\.0/);
  assert.match(current, /<span class="value">0\.1\.0<\/span>/);

  const available = aboutMarkup({ version: '0.0.9', update: updateState({ current: '0.0.9', latest: '0.1.0' }) });
  assert.match(available, /data-update="available"/);
  assert.match(available, /update available: 0\.1\.0/);
  assert.match(available, /installer in that release replaces it/);
  assert.match(available, /This build is on 0\.0\.9/, 'the version a person is leaving is named too');

  // One control, and it is the one that asks the window to read the feed. A link would be the
  // browser this product exists to replace; a second button would be a second way to do one thing.
  for (const html of [current, available]) {
    assert.equal(html.match(/<button/g)?.length, 1);
    assert.match(html, /data-update-check/);
    assert.doesNotMatch(html, /<a\b|href=/);
  }
});

test('a portable panel says it cannot replace itself, and says why', () => {
  const state = updateState({ current: '0.0.9', latest: '0.1.0', portable: true });
  const html = aboutMarkup({ version: '0.0.9', update: state });

  assert.match(html, /data-update="cannot"/);
  assert.match(html, /this build cannot update itself/);
  assert.match(html, /cannot replace itself while it runs/);
  // The check stays - a portable build can still be told a newer release exists - and what a
  // portable copy is never offered is an install.
  assert.equal(html.match(/<button/g)?.length, 1);
  assert.doesNotMatch(html, /install now|Install and restart/i);
});

test('a version or a feed string cannot break out of the markup it is rendered in', () => {
  const hostile = '<img src=x onerror=alert(1)>';
  const html = aboutMarkup({
    version: hostile,
    update: { state: 'available', latest: hostile, reason: null },
  });

  assert.ok(!html.includes('<img'), 'the raw tag never reaches the markup');
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

test('an answer nothing has read yet reads unknown rather than a green line', () => {
  const html = aboutMarkup({ version: '0.1.0' });

  assert.match(html, /data-update="unknown"/);
  assert.match(html, /<span class="value" data-update-value>unknown<\/span>/);
  assert.doesNotMatch(html, /up to date/, 'an unread answer is not a green line');
});

test('neither the updater nor the About panel imports Electron, so both are testable', () => {
  for (const file of ['../app/updater.mjs', '../app/renderer/about.js']) {
    const text = readFileSync(new URL(file, import.meta.url), 'utf8');

    assert.ok(!/from\s+['"]electron['"]/.test(text), `${file} imports Electron, so the suite could not read it`);
    assert.ok(!/require\(\s*['"]electron['"]\s*\)/.test(text));
  }
});
