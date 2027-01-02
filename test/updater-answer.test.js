import assert from 'node:assert/strict';
import test from 'node:test';
import { aboutMarkup } from '../app/renderer/about.js';
import { FEED, readUpdate } from '../app/updater.mjs';

/**
 * The feed's answer when there is no answer.
 *
 * A launch asks the feed once and paints what came back. A repository whose newest release has not
 * been cut yet answers `404`, and that is a state a person is owed a sentence about rather than an
 * exception in the window - so the read answers where it used to throw, and the panel paints the
 * reason beside the version and offers no control.
 *
 * Nothing here reaches GitHub: the GET is a function and every case is a response a real launch can
 * get. The one case that proves a good feed still answers goes through the same call, so the
 * refusing path cannot quietly replace the reading one.
 */

/**
 * A `latest.yml` as electron-builder writes it, for the case that does read.
 *
 * The hash is base64 of 64 bytes because that is the shape the writer produces and the shape the
 * reader checks: an available answer now carries the asset a download is verified against, so a
 * document with a placeholder hash is one this product cannot fetch from.
 */
const YAML = [
  'version: 0.1.0',
  'files:',
  '  - url: Skipparr-0.1.0-win-x64.exe',
  '    sha512: KBp7LkTgtq8hdecqXzMtlhYw5cdkawiyhtVRfxt3lwlY4IIWKgGTbYtK41+5RYLkEqjH8l0x8FfChhF0KAZwig==',
  '    size: 433485495',
  'path: Skipparr-0.1.0-win-x64.exe',
  'sha512: KBp7LkTgtq8hdecqXzMtlhYw5cdkawiyhtVRfxt3lwlY4IIWKgGTbYtK41+5RYLkEqjH8l0x8FfChhF0KAZwig==',
  '',
].join('\n');

/** A GET that answers one status and one body, remembering the URLs it was asked for. */
function feeds(status, text) {
  const urls = [];
  const get = async (url) => {
    urls.push(url);
    return { status, text };
  };

  return { get, urls };
}

/** One read against a response, which is the only thing this module needs to be given. */
function read(status, text, extra = {}) {
  return readUpdate({ current: '0.1.0', get: feeds(status, text).get, ...extra });
}

test('a feed that answers 404 is an answer, not a throw', async () => {
  const { get, urls } = feeds(404, '');

  const answer = await readUpdate({ current: '0.1.0', get });

  assert.deepEqual(urls, [FEED], 'the default feed is read once and named');
  assert.equal(answer.state, 'unreadable');
  assert.equal(answer.current, '0.1.0', 'the version this build is running is still stated');
  assert.equal(answer.latest, null, 'and no newer version is invented for a feed that named none');
  assert.match(answer.reason, /latest\.yml answered 404/);
});

test('a socket that closed, an empty document and a document with no version say what failed', async () => {
  const closed = await readUpdate({
    current: '0.1.0',
    get: async () => {
      throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    },
  });

  assert.equal(closed.state, 'unreadable');
  assert.match(closed.reason, /could not be reached \(ECONNRESET\)/);

  const empty = await read(200, '');
  assert.equal(empty.state, 'unreadable');
  assert.match(empty.reason, /is empty, so nothing can be compared/);

  const versionless = await read(200, 'files:\n  - version: 9.9.9\n');
  assert.equal(versionless.state, 'unreadable');
  assert.match(versionless.reason, /carries no version/, 'a file entry is not this document version');
});

test('a feed that answers still answers, and a portable build never reads it', async () => {
  const newer = await readUpdate({ current: '0.0.9', get: feeds(200, YAML).get });
  assert.deepEqual(newer, {
    state: 'available',
    current: '0.0.9',
    latest: '0.1.0',
    reason: null,
    asset: {
      url: 'Skipparr-0.1.0-win-x64.exe',
      size: 433485495,
      sha512: 'KBp7LkTgtq8hdecqXzMtlhYw5cdkawiyhtVRfxt3lwlY4IIWKgGTbYtK41+5RYLkEqjH8l0x8FfChhF0KAZwig==',
    },
  });

  const same = await readUpdate({ current: '0.1.0', get: feeds(200, 'version: 0.0.9\n').get });
  assert.equal(same.state, 'current', 'an upstream that rolled back is not a reason to move backwards');

  const portable = feeds(404, '');
  const cannot = await readUpdate({ current: '0.1.0', portable: true, get: portable.get });
  assert.equal(cannot.state, 'cannot');
  assert.match(cannot.reason, /cannot replace itself while it runs/);
  assert.deepEqual(portable.urls, [], 'a build that cannot replace itself does not ask, even for a feed that would fail');
});

test('a caller mistake is a defect, not a sentence about the network', async () => {
  const hostile = {
    status: 200,
    get text() {
      throw new RangeError('the body was not a body');
    },
  };

  await assert.rejects(readUpdate({ current: '0.1.0', get: async () => hostile }), RangeError);
});

test('the panel states a feed it could not read, with the reason, and offers the check again', async () => {
  const answer = await read(404, '');
  const html = aboutMarkup({ version: '0.1.0', update: answer });

  assert.match(html, /data-update="unreadable"/);
  assert.match(html, /the update feed could not be read/);
  assert.match(html, /latest\.yml answered 404/, 'the reason reaches the screen');
  assert.match(html, /<span class="value">0\.1\.0<\/span>/, 'and the version it is running is beside it');
  // A read that failed is the one answer a person should be able to act on: the check reads the
  // feed again, so what is offered is a retry rather than a link to a downloads page.
  assert.equal(html.match(/<button/g)?.length, 1);
  assert.match(html, /data-update-check/);
  assert.doesNotMatch(html, /<a\b|href=/);

  const escaped = aboutMarkup({ version: '0.1.0', update: { state: 'unreadable', reason: '<img src=x>' } });
  assert.ok(!escaped.includes('<img'), 'the reason is escaped, not injected');
  assert.equal(aboutMarkup({ version: '0.1.0', update: { state: 'half-read' } }).includes('half-read'), false, 'and a state nobody taught it reads unknown');
});
