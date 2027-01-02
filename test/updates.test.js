import assert from 'node:assert/strict';
import test from 'node:test';

import { UpdaterError, assetIn, readUpdate } from '../app/updater.mjs';

/**
 * The feed's other half: which file a newer release is, how big it is and what it hashes to.
 *
 * `versionIn` answers the one question the About panel asks. The installer needs the three facts
 * `latest.yml` already carries beside the version - the asset's name, its size and its sha512 - and
 * nothing in this tree reads them today. They are what a download is checked against before it is
 * ever offered to a person, which is why they are read by their own function rather than fished out
 * of the document wherever they happen to appear.
 *
 * The document below is the published feed of 0.2.1, measured on 2027-01-01: a real release, a real
 * size and the real sha512 base64. Nothing here reaches GitHub; the text is the fixture.
 */

/** The published `latest.yml` of 0.2.1, verbatim, as electron-builder wrote it. */
const PUBLISHED = [
  'version: 0.2.1',
  'files:',
  '  - url: Skipparr-0.2.1-win-x64.exe',
  '    sha512: KBp7LkTgtq8hdecqXzMtlhYw5cdkawiyhtVRfxt3lwlY4IIWKgGTbYtK41+5RYLkEqjH8l0x8FfChhF0KAZwig==',
  '    size: 434276603',
  'path: Skipparr-0.2.1-win-x64.exe',
  'sha512: KBp7LkTgtq8hdecqXzMtlhYw5cdkawiyhtVRfxt3lwlY4IIWKgGTbYtK41+5RYLkEqjH8l0x8FfChhF0KAZwig==',
  "releaseDate: '2027-01-01T02:23:10.034Z'",
  '',
].join('\n');

/** Every line ending in the document replaced, so the CRLF a checkout gives back still reads. */
function crlf(text) {
  return text.split('\n').join('\r\n');
}

test('the published feed names the installer, its size and its hash', () => {
  assert.deepEqual(assetIn(PUBLISHED), {
    url: 'Skipparr-0.2.1-win-x64.exe',
    size: 434276603,
    sha512: 'KBp7LkTgtq8hdecqXzMtlhYw5cdkawiyhtVRfxt3lwlY4IIWKgGTbYtK41+5RYLkEqjH8l0x8FfChhF0KAZwig==',
  });
});

test('a document written with CRLF reads the same as one written with LF', () => {
  assert.deepEqual(assetIn(crlf(PUBLISHED)), assetIn(PUBLISHED));
});

test('a feed that names a newer version and no asset is a refusal, not a button', () => {
  const reasons = [
    ['version: 0.2.2\n', /carries no file/],
    ['version: 0.2.2\nfiles:\n  - sha512: KBp7LkTg\n    size: 12\n', /carries no url/],
    [
      'version: 0.2.2\nfiles:\n  - url: Skipparr-0.2.2-win-x64.exe\n    size: 12\npath: Skipparr-0.2.2-win-x64.exe\n',
      /carries no sha512/,
    ],
    [
      'version: 0.2.2\nfiles:\n  - url: Skipparr-0.2.2-win-x64.exe\n    sha512: KBp7LkTgtq8hdecqXzMtlhYw5cdkawiyhtVRfxt3lwlY4IIWKgGTbYtK41+5RYLkEqjH8l0x8FfChhF0KAZwig==\npath: Skipparr-0.2.2-win-x64.exe\nsha512: KBp7LkTgtq8hdecqXzMtlhYw5cdkawiyhtVRfxt3lwlY4IIWKgGTbYtK41+5RYLkEqjH8l0x8FfChhF0KAZwig==\n',
      /carries no size/,
    ],
  ].map(([yaml, pattern], index) =>
    // A size that is missing and a size that is not a number are the one refusal.
    index === 3 ? [yaml, /size is not a count of bytes \(missing\)/] : [yaml, pattern],
  );

  for (const [yaml, pattern] of reasons) {
    assert.throws(() => assetIn(yaml), (error) => {
      assert.ok(error instanceof UpdaterError, `a refusal is an UpdaterError (${yaml})`);
      assert.match(error.message, pattern);
      return true;
    });
  }
});

test('a size that is not a count of bytes and a hash that is not a sha512 are refused', () => {
  const bad = [
    ['    size: twelve', /size is not a count of bytes \(twelve\)/],
    ['    size: -1', /size is not a count of bytes \(-1\)/],
    ['    size: 12.5', /size is not a count of bytes \(12\.5\)/],
    ['    sha512: not-base64!', /sha512 is not a base64 sha512/],
    ['    sha512: KBp7LkTg', /sha512 is not a base64 sha512/],
  ];

  const SHA = 'KBp7LkTgtq8hdecqXzMtlhYw5cdkawiyhtVRfxt3lwlY4IIWKgGTbYtK41+5RYLkEqjH8l0x8FfChhF0KAZwig==';

  for (const [line, pattern] of bad) {
    const yaml = [
      'version: 0.2.2',
      'files:',
      '  - url: Skipparr-0.2.2-win-x64.exe',
      /^    size:/.test(line) ? `    sha512: ${SHA}` : '    size: 12',
      line,
      'path: Skipparr-0.2.2-win-x64.exe',
      /^    sha512:/.test(line) ? `sha512: ${line.trim().split(' ')[1]}` : `sha512: ${SHA}`,
      /^    size:/.test(line) ? `size: ${line.trim().split(' ')[1]}` : 'size: 12',
      '',
    ].join('\n');

    assert.throws(() => assetIn(yaml), pattern);
  }
});

test('an empty document is refused with the words the reader already uses', () => {
  assert.throws(() => assetIn(''), /latest\.yml is empty, so nothing can be compared/);
  assert.throws(() => assetIn(null), /latest\.yml is empty, so nothing can be compared/);
});

/** A GET answering one status and one body, which is the whole of what the reader needs. */
function feeds(status, text) {
  return async () => ({ status, text });
}

test('an available answer carries the asset, and no other answer carries anything', async () => {
  const newer = await readUpdate({ current: '0.2.1', get: feeds(200, PUBLISHED.replace('version: 0.2.1', 'version: 0.2.2')) });

  assert.equal(newer.state, 'available');
  assert.equal(newer.latest, '0.2.2');
  assert.deepEqual(newer.asset, {
    url: 'Skipparr-0.2.1-win-x64.exe',
    size: 434276603,
    sha512: 'KBp7LkTgtq8hdecqXzMtlhYw5cdkawiyhtVRfxt3lwlY4IIWKgGTbYtK41+5RYLkEqjH8l0x8FfChhF0KAZwig==',
  });

  const same = await readUpdate({ current: '0.2.1', get: feeds(200, PUBLISHED) });
  assert.equal(same.state, 'current');
  assert.equal(same.asset, undefined, 'an update that is not there has nothing to fetch');
});

test('a newer version with no asset to fetch is unreadable, not an update nobody can install', async () => {
  const answer = await readUpdate({ current: '0.2.1', get: feeds(200, 'version: 0.2.2\n') });

  assert.equal(answer.state, 'unreadable');
  assert.equal(answer.latest, '0.2.2', 'the version it read is still stated');
  assert.match(answer.reason, /carries no file to fetch/);
  assert.match(answer.reason, /0\.2\.2/, 'the refusal names the version it was reading');
});
