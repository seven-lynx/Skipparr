import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  DigestError,
  EXECUTABLE,
  FlaresolverrError,
  assetUrl,
  ensureInstall,
  readPin,
  validatePin,
} from '../app/services/flaresolverr.mjs';

/**
 * The FlareSolverr installer against a fake client and scratch directories this file owns.
 *
 * Nothing here downloads 360 MB or opens a socket: a small stored zip carries the same shape the
 * real archive does, and its digest is what the pin is edited to expect. The tests prove the
 * three promises the step makes - a pin exists, an install writes the exe under the data root,
 * and a wrong digest refuses and leaves nothing behind.
 */

function scratch(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), `skipparr-flaresolverr-${prefix}-`));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A stored-method zip: enough headers for the reader, no compressor required. */
function zip(files) {
  const chunks = [];
  const central = [];
  let offset = 0;

  for (const [name, value] of Object.entries(files)) {
    const data = Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf8');
    const nameBytes = Buffer.from(name, 'utf8');

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    chunks.push(local, nameBytes, data);

    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, nameBytes);

    offset += 30 + nameBytes.length + data.length;
  }

  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);

  return Buffer.concat([...chunks, directory, end]);
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function responds(bytes, status = 200) {
  return new Response(bytes, { status });
}

function client(answer) {
  const urls = [];
  const get = async (url) => {
    urls.push(url);
    return answer(url);
  };
  return { get, urls };
}

test('the FlareSolverr pin exists and names the release archive and its digest', () => {
  const pin = readPin();

  assert.equal(pin.version, '3.5.2');
  assert.equal(pin.asset, 'flaresolverr_windows_x64.zip');
  assert.match(pin.sha256, /^[0-9a-f]{64}$/);
  assert.equal(
    assetUrl(pin),
    'https://github.com/FlareSolverr/FlareSolverr/releases/download/v3.5.2/flaresolverr_windows_x64.zip',
  );
});

test('a pin with a digest or repository that cannot be read is refused', () => {
  const pin = readPin();

  assert.throws(
    () => validatePin({ ...pin, sha256: pin.sha256.toUpperCase() }),
    /is not 64 lowercase hex characters/,
  );
  assert.throws(
    () => validatePin({ ...pin, repo: 'not a repo' }),
    /is not an "owner\/name" repository/,
  );
});

test('the release URL is the pinned host and nothing a file can steer it to', () => {
  // CodeQL reads the pin as file data reaching a request. It cannot choose the host - `assetUrl`
  // spells `https://github.com/` as a literal - but an `asset` with a separator, a query or an
  // encoded part would still move where the bytes come from, and a reader of this file should see
  // that as refused rather than infer it. The URL is parsed back, so the origin is a claim proven
  // by the same code that sends the request.
  const pin = readPin();
  const built = new URL(assetUrl(pin));

  assert.equal(built.origin, 'https://github.com', 'the origin is the literal, not a pin field');
  assert.equal(built.protocol, 'https:', 'the request is over TLS and no pin field can change it');
  assert.throws(
    () => validatePin({ ...pin, asset: '../evil.zip' }),
    /is not a plain file name/,
    'a separator in the asset moves the path, so the pin is refused',
  );
  assert.throws(() => validatePin({ ...pin, asset: 'a b.zip' }), /is not a plain file name/);
  assert.throws(() => validatePin({ ...pin, asset: 'https:x.zip' }), /is not a plain file name/);
  assert.throws(
    () => assetUrl({ ...pin, asset: '../evil.zip' }),
    /is not a plain file name/,
    'assetUrl validates what it is handed, not only the file it read',
  );
});

test('an install with a fake client writes flaresolverr.exe under the app data root', async (t) => {
  const root = scratch(t, 'root');
  const tmp = scratch(t, 'tmp');
  const bin = zip({ 'flaresolverr.exe': 'MZ fake flaresolverr binary' });
  const pin = { ...readPin(), sha256: sha256(bin) };
  const fake = client(() => responds(bin));

  const result = await ensureInstall({ root, pin, get: fake.get, tmp });

  assert.equal(result.installed, true);
  assert.equal(result.dir, join(root, 'data', 'flaresolverr'));
  assert.equal(result.exe, join(root, 'data', 'flaresolverr', EXECUTABLE));
  assert.equal(readFileSync(result.exe, 'utf8'), 'MZ fake flaresolverr binary');
  assert.deepEqual(fake.urls, [assetUrl(pin)]);
  assert.deepEqual(readdirSync(tmp), [], 'the scratch directory is cleared');

  const again = await ensureInstall({ root, pin, get: fake.get, tmp });
  assert.equal(again.installed, false);
  assert.equal(fake.urls.length, 1, 'an existing binary is not downloaded twice');
});

test('an archive with one top-level directory is unpacked with that directory stripped', async (t) => {
  const root = scratch(t, 'nested');
  const tmp = scratch(t, 'tmp');
  const bin = zip({ 'FlareSolverr-3.5.2/flaresolverr.exe': 'MZ nested', 'FlareSolverr-3.5.2/LICENSE': 'MIT' });
  const pin = { ...readPin(), sha256: sha256(bin) };

  const result = await ensureInstall({
    root,
    pin,
    get: client(() => responds(bin)).get,
    tmp,
  });

  assert.equal(readFileSync(result.exe, 'utf8'), 'MZ nested');
  assert.equal(readFileSync(join(result.dir, 'LICENSE'), 'utf8'), 'MIT');
});

test('a wrong digest refuses and leaves nothing behind', async (t) => {
  const root = scratch(t, 'wrong');
  const tmp = scratch(t, 'tmp');
  const bin = zip({ 'flaresolverr.exe': 'MZ wrong bytes' });
  const pin = { ...readPin(), sha256: '0'.repeat(64) };

  await assert.rejects(
    ensureInstall({ root, pin, get: client(() => responds(bin)).get, tmp }),
    (error) => {
      assert.ok(error instanceof DigestError);
      assert.ok(error instanceof FlaresolverrError);
      assert.equal(error.expected, '0'.repeat(64));
      assert.equal(error.actual, sha256(bin));
      return true;
    },
  );

  assert.equal(existsSync(join(root, 'data', 'flaresolverr')), false, 'no install directory');
  assert.equal(existsSync(join(root, 'data', 'flaresolverr.staging')), false, 'no staging directory');
  assert.deepEqual(readdirSync(tmp), [], 'the refused bytes are deleted');
});

test('a refused HTTP answer names the status and never creates the install directory', async (t) => {
  const root = scratch(t, 'status');
  const tmp = scratch(t, 'tmp');

  await assert.rejects(
    ensureInstall({ root, pin: readPin(), get: client(() => responds('nope', 404)).get, tmp }),
    /flaresolverr: .* answered HTTP 404$/,
  );

  assert.equal(existsSync(join(root, 'data', 'flaresolverr')), false);
  assert.deepEqual(readdirSync(tmp), []);
});

test('an archive that is not a zip is refused as a FlareSolverr refusal', async (t) => {
  const root = scratch(t, 'bad');
  const tmp = scratch(t, 'tmp');
  const bytes = Buffer.from('not a zip at all');
  const pin = { ...readPin(), sha256: sha256(bytes) };

  await assert.rejects(
    ensureInstall({ root, pin, get: client(() => responds(bytes)).get, tmp }),
    (error) => {
      assert.ok(error instanceof FlaresolverrError);
      assert.ok(!(error instanceof DigestError));
      assert.match(error.message, /has no end of central directory/);
      return true;
    },
  );

  assert.equal(existsSync(join(root, 'data', 'flaresolverr')), false);
});
