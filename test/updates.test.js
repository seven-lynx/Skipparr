import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { UpdaterError, assetIn, downloadAsset, readUpdate } from '../app/updater.mjs';

/**
 * The feed's facts, the file that lands and the one comparison that decides whether a person is
 * ever offered it.
 *
 * Nothing here reaches GitHub: a body is a string or a `Buffer` handed to the downloader as the
 * bytes a response would have carried, and every case is a response a real feed can produce. The
 * refusal is the case that matters - a download that is twelve bytes where the feed said 434 MB is
 * a captive portal or a truncated socket, and the only safe reading is that the file is gone.
 */

/** The published `latest.yml` of 0.2.1, measured 2027-01-01, verbatim as electron-builder wrote it. */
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

/** One asset whose facts are whatever the body really is, which is how a good download is built. */
function assetOf(bytes) {
  return {
    url: 'Skipparr-9.9.9-win-x64.exe',
    size: bytes.length,
    sha512: createHash('sha512').update(bytes).digest('base64'),
  };
}

/** A directory under the OS temp, removed after the test that made it. */
function folder(t) {
  const root = mkdtempSync(join(tmpdir(), 'skipparr-download-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  return root;
}

/** A GET answering one status and a body, which is all the download needs from a response. */
function body(bytes, status = 200) {
  return async () => ({ status, body: bytes });
}

test('a body that matches the feed lands under the asset name and answers what was measured', async (t) => {
  const root = folder(t);
  const bytes = Buffer.from('the installer, pretend\n'.repeat(64));
  const asset = assetOf(bytes);

  const landed = await downloadAsset({ asset, into: root, get: body(bytes) });

  assert.equal(landed.path, join(root, 'Skipparr-9.9.9-win-x64.exe'));
  assert.equal(landed.size, bytes.length);
  assert.equal(landed.sha512, asset.sha512);
  assert.deepEqual(readFileSync(landed.path), bytes, 'the file on disk is the bytes that verified');
  assert.deepEqual(readdirSync(root), ['Skipparr-9.9.9-win-x64.exe'], 'no .part is left behind');
});

test('a size that disagrees refuses and deletes the file', async (t) => {
  const root = folder(t);
  const bytes = Buffer.from('twelve bytes');
  const asset = { ...assetOf(bytes), size: 434276603 };

  await assert.rejects(downloadAsset({ asset, into: root, get: body(bytes) }), (error) => {
    assert.ok(error instanceof UpdaterError);
    assert.match(error.message, /size 434276603, got 12/);
    return true;
  });
  assert.deepEqual(readdirSync(root), [], 'a file the feed did not promise is not left to be run later');
});

test('a hash that disagrees refuses and deletes the file, and says which fact failed', async (t) => {
  const root = folder(t);
  const bytes = Buffer.from('the same length, different bytes');
  const asset = { ...assetOf(bytes), sha512: assetOf(Buffer.from('the same length, other bytes!!')).sha512 };

  await assert.rejects(downloadAsset({ asset, into: root, get: body(bytes) }), (error) => {
    assert.ok(error instanceof UpdaterError);
    assert.match(error.message, /sha512 .*got /);
    return true;
  });
  assert.deepEqual(readdirSync(root), []);
});

test('a response that is not 200, an empty body and a body that is not bytes are refusals', async (t) => {
  const root = folder(t);
  const asset = assetOf(Buffer.from('x'));

  await assert.rejects(downloadAsset({ asset, into: root, get: body('', 404) }), /answered 404/);
  await assert.rejects(downloadAsset({ asset, into: root, get: body(new Uint8Array()) }), /was empty/);
  await assert.rejects(
    downloadAsset({ asset, into: root, get: async () => ({ status: 200 }) }),
    /answered nothing this product can read/,
  );
  assert.deepEqual(readdirSync(root), []);
});

test('a body that cannot be written is a refusal naming the folder', async (t) => {
  const root = folder(t);
  const bytes = Buffer.from('x');
  const asset = assetOf(bytes);

  await assert.rejects(
    downloadAsset({
      asset,
      into: root,
      get: body(bytes),
      write: async () => {
        throw Object.assign(new Error('denied'), { code: 'EPERM' });
      },
    }),
    /could not be written to .* \(EPERM\)/,
  );
  assert.deepEqual(readdirSync(root), [], 'a write that failed leaves no .part with the asset name');
});

test('a file already there whose bytes verify is kept rather than fetched again', async (t) => {
  const root = folder(t);
  const bytes = Buffer.from('already here\n');
  const asset = assetOf(bytes);
  writeFileSync(join(root, asset.url), bytes);

  let asked = 0;
  const kept = await downloadAsset({
    asset,
    into: root,
    get: async () => {
      asked += 1;
      return { status: 200, body: bytes };
    },
  });

  assert.equal(asked, 0, 'a verified file is not downloaded twice');
  assert.equal(kept.reused, true);
  assert.equal(kept.path, join(root, asset.url));
});

test('a file already there that does not verify is replaced by one that does', async (t) => {
  const root = folder(t);
  const bytes = Buffer.from('the real bytes\n');
  const asset = assetOf(bytes);
  writeFileSync(join(root, asset.url), Buffer.from('a truncated download'));

  const landed = await downloadAsset({ asset, into: root, get: body(bytes) });

  assert.equal(landed.reused, false);
  assert.deepEqual(readFileSync(landed.path), bytes);
});

test('an asset that does not say what to fetch or what to check is refused before any write', async (t) => {
  const root = folder(t);

  for (const asset of [null, {}, { url: 'a.exe' }, { url: 'a.exe', size: 1 }, { url: '../escape.exe', size: 1, sha512: 'x' }]) {
    await assert.rejects(downloadAsset({ asset, into: root, get: body(Buffer.from('x')) }), UpdaterError);
  }
  assert.deepEqual(readdirSync(root), []);
});

test('the asset the published feed names is the one an available answer carries', () => {
  assert.deepEqual(assetIn(PUBLISHED).url, 'Skipparr-0.2.1-win-x64.exe');
});

test('a check that reads the feed never downloads anything', async () => {
  let asked = 0;
  const answer = await readUpdate({
    current: '0.2.1',
    get: async () => {
      asked += 1;
      return { status: 200, text: PUBLISHED };
    },
  });

  assert.equal(answer.state, 'current');
  assert.equal(asked, 1, 'one read of the feed and no fetch of the file it names');
});
