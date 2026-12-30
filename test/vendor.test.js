import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { deflateRawSync } from 'node:zlib';
import {
  DigestError,
  VendorError,
  extractService,
  installAll,
  serviceRoot,
  zipEntries,
} from '../scripts/fetch.mjs';
import { EXECUTABLES, SERVICES, readPin } from '../scripts/upstream.mjs';

/**
 * The extractor, driven by archives this file builds.
 *
 * A pinned archive is 130 MB and the suite never downloads one, so the reader is proven
 * against zips written here: a stored archive for the plain path, a deflated one because the
 * real archives are deflated and a stored-only test would leave the path that matters
 * unexercised, and one broken layout per refusal. Nothing here touches the network or
 * `vendor/`; every write is under the OS temp and deleted when its test ends.
 */

/** A directory under the OS temp that the test deletes when it ends. */
function scratch(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), `skipparr-vendor-${prefix}-`));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** One archive entry; a name ending in `/` is a directory and carries no bytes. */
function entry(name, body = '', method = 0) {
  return { name, bytes: Buffer.from(body, 'utf8'), method, directory: name.endsWith('/') };
}

/**
 * A zip holding these entries, written by hand: local header, bytes, central directory and
 * the end record. The CRC is left at zero because this reader does not check it - the digest
 * of the whole archive is what stands behind a pinned file.
 */
function archive(entries) {
  const parts = [];
  const index = [];
  let offset = 0;

  for (const one of entries) {
    const packed = one.method === 8 ? deflateRawSync(one.bytes) : one.bytes;
    const name = Buffer.from(one.name, 'utf8');

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(one.method, 8);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(one.bytes.length, 22);
    local.writeUInt16LE(name.length, 26);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(one.method, 10);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(one.bytes.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(one.directory ? 0x10 : 0, 38);
    central.writeUInt32LE(offset, 42);

    parts.push(local, name, packed);
    index.push(central, name);
    offset += local.length + name.length + packed.length;
  }

  const directory = Buffer.concat(index);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);

  return Buffer.concat([...parts, directory, end]);
}

/** That archive on disk, at the name the pin gave it. */
function wrote(t, name, bytes) {
  const dir = scratch(t, 'archive');
  const file = join(dir, name);
  writeFileSync(file, bytes);
  return file;
}

/** The real pin, read fresh per test: a cached copy would hide an edit made mid-run. */
function pin() {
  return readPin(new URL('../upstream.json', import.meta.url));
}

/**
 * The listing recorded from a pinned archive, read fresh per test. It was written by listing
 * `vendor/<service>/` after a verified extraction on 2026-12-12, with upstream's top-level
 * directory put back on every name, so it says what the archive carries rather than what this
 * file would like it to carry.
 */
function recorded(service) {
  return JSON.parse(readFileSync(new URL(`fixtures/${service}-listing.json`, import.meta.url), 'utf8'));
}

/** The pinned archive of one service, as this file would write it. */
function served(service, body = `${service} binary`, method = 0) {
  const name = pin().apps[service].asset;
  const top = name.split('.')[0];
  const exe = `${top}.exe`;

  return {
    name,
    top,
    exe,
    bytes: archive([
      entry(`${top}/`),
      entry(`${top}/${exe}`, body, method),
      entry(`${top}/${top}.runtimeconfig.json`, '{"runtimeOptions":{}}'),
    ]),
  };
}

/** What the injected client answers with: a real `Response`, so `body` is a real web stream. */
function client(answer) {
  return async (url) => new Response(answer(url.split('/').pop()));
}

test('the archive holds the layout the listing reads', (t) => {
  const one = served('radarr');
  const entries = zipEntries(wrote(t, one.name, one.bytes));

  assert.deepEqual(entries.map((entry) => entry.name), [
    'Radarr/',
    'Radarr/Radarr.exe',
    'Radarr/Radarr.runtimeconfig.json',
  ]);
  assert.equal(entries.find((entry) => entry.name === 'Radarr/').directory, true);
  assert.equal(serviceRoot(entries), 'Radarr', 'one top-level directory, and it is the one upstream zips');
});

test('the listing recorded from each archive names one root and one exe', () => {
  for (const service of SERVICES) {
    const listing = recorded(service);
    const entries = listing.entries.map((name) => ({ name, directory: name.endsWith('/') }));

    // The recording is a layout rather than this pin's version, and the comparison to the pin is what
    // went red on `main` when `v0.0.1` moved upstream. What the archive this repository ships really
    // holds is proved by extracting it in the release job, which refuses a layout it did not expect.
    assert.match(listing.asset, new RegExp(`^${listing.root}\\.`), `${service}'s recording is an archive upstream named after the program`);
    assert.match(listing.asset, /(windows-core|win)-x64\.zip$/, `${service}'s recording is a Windows x64 zip`);
    assert.equal(serviceRoot(entries), listing.root, 'one top-level directory, and it is the one upstream zips');
    assert.ok(
      listing.entries.includes(`${listing.root}/${EXECUTABLES[service]}`),
      `${service}'s exe sits at the root of that directory, which is where extraction puts it`,
    );
  }
});

test('that directory is stripped, so the exe lands where the supervisor reads it', (t) => {
  const root = scratch(t, 'vendor');
  const one = served('radarr', 'the binary');

  const { dir, exe } = extractService('radarr', wrote(t, one.name, one.bytes), join(root, 'radarr'));

  assert.equal(dir, join(root, 'radarr'));
  assert.equal(exe, join(root, 'radarr', 'Radarr.exe'));
  assert.equal(readFileSync(exe, 'utf8'), 'the binary');
  assert.ok(!existsSync(join(root, 'radarr', 'Radarr')), "upstream's folder is not carried into vendor");
  assert.ok(existsSync(join(root, 'radarr', 'Radarr.runtimeconfig.json')), 'its neighbours come with it');
});

test('a deflated entry is inflated, not copied', (t) => {
  const root = scratch(t, 'vendor');
  const one = served('sonarr', 'deflated bytes', 8);

  const { exe } = extractService('sonarr', wrote(t, one.name, one.bytes), join(root, 'sonarr'));

  assert.equal(readFileSync(exe, 'utf8'), 'deflated bytes');
});

test('an archive with two top-level directories is refused, naming both', (t) => {
  const file = wrote(t, 'two.zip', archive([entry('Radarr/Radarr.exe', 'x'), entry('Sonarr/Sonarr.exe', 'x')]));

  assert.throws(
    () => extractService('radarr', file, join(scratch(t, 'vendor'), 'radarr')),
    (error) => {
      assert.ok(error instanceof VendorError);
      assert.match(error.message, /^archive: holds 2 top-level directories \(Radarr, Sonarr\)/);
      return true;
    },
  );
});

test('a file at the root beside a directory is refused rather than guessed at', (t) => {
  const file = wrote(t, 'mixed.zip', archive([entry('Radarr/Radarr.exe', 'x'), entry('readme.txt', 'x')]));

  assert.throws(
    () => extractService('radarr', file, join(scratch(t, 'vendor'), 'radarr')),
    /holds readme\.txt beside Radarr/,
  );
});

test('an entry that climbs out of the destination is refused before anything is written', (t) => {
  const dir = join(scratch(t, 'vendor'), 'radarr');
  const file = wrote(t, 'slip.zip', archive([entry('Radarr/Radarr.exe', 'x'), entry('../evil.txt', 'x')]));

  assert.throws(
    () => extractService('radarr', file, dir),
    (error) => {
      assert.ok(error instanceof VendorError);
      assert.match(error.message, /^\.\.\/evil\.txt: climbs out of the directory it would be written to/);
      return true;
    },
  );
  assert.ok(!existsSync(dir), 'the destination was never created');
});

test('a name this product would read two ways is refused', (t) => {
  assert.throws(() => zipEntries(wrote(t, 'backslash.zip', archive([entry('Radarr\\Radarr.exe', 'x')]))), /backslash/);
  assert.throws(() => zipEntries(wrote(t, 'absolute.zip', archive([entry('/etc/passwd', 'x')]))), /absolute path/);
});

test('an archive without the service exe is refused, naming the file it wanted', (t) => {
  const dir = join(scratch(t, 'vendor'), 'sonarr');
  const file = wrote(t, 'noexe.zip', archive([entry('Sonarr/'), entry('Sonarr/Sonarr.dll', 'x')]));

  assert.throws(
    () => extractService('sonarr', file, dir),
    (error) => {
      assert.ok(error instanceof VendorError);
      assert.match(error.message, /^sonarr: carries no Sonarr\.exe at the root of Sonarr\//);
      return true;
    },
  );
  assert.ok(!existsSync(dir), 'a refused archive leaves no half-installed service');
  assert.ok(!existsSync(`${dir}.staging`), 'and no staging directory behind it');
});

test('a compression method this extractor does not read is refused', (t) => {
  const dir = join(scratch(t, 'vendor'), 'radarr');
  const file = wrote(t, 'method.zip', archive([entry('Radarr/Radarr.exe', 'x', 12)]));

  assert.equal(zipEntries(file)[0].method, 12);
  assert.throws(
    () => extractService('radarr', file, dir),
    /is compressed with method 12, which this extractor does not read/,
  );
  assert.ok(!existsSync(dir));
});

test('an extract whose staging rename is locked twice still lands under root/<service>', (t) => {
  const dir = join(scratch(t, 'vendor'), 'sonarr');
  const file = wrote(t, 'sonarr.zip', archive([entry('Sonarr/Sonarr.exe', 'binary')]));
  const waits = [];
  let locks = 2;
  const rename = (from, to) => {
    if (locks > 0) {
      locks -= 1;
      const error = new Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'`);
      error.code = 'EPERM';
      throw error;
    }
    renameSync(from, to);
  };

  const { exe } = extractService('sonarr', file, dir, { rename, wait: (ms) => waits.push(ms) });

  assert.equal(exe, join(dir, 'Sonarr.exe'));
  assert.equal(readFileSync(exe, 'utf8'), 'binary', 'the tree that landed is the archive, not an empty destination');
  assert.equal(waits.length, 2, 'the lock was waited out twice rather than ignored');
  assert.ok(!existsSync(`${dir}.staging`), 'and the staging directory moved instead of being left behind');
});

test('every pin is verified before it is unpacked, and all three land under root/<service>', async (t) => {
  const root = join(scratch(t, 'vendor'), 'vendor');
  const tmp = scratch(t, 'tmp');
  const pinCopy = pin();
  const bodies = new Map();

  for (const service of SERVICES) {
    const one = served(service, `${service} binary`);
    bodies.set(one.name, one.bytes);
    pinCopy.apps[service].sha256 = createHash('sha256').update(one.bytes).digest('hex');
  }

  const installed = await installAll(pinCopy, { root, get: client((name) => bodies.get(name)), tmp });

  assert.deepEqual(
    installed.map((one) => one.exe),
    SERVICES.map((service) => join(root, service, EXECUTABLES[service])),
  );
  for (const service of SERVICES) {
    assert.equal(readFileSync(join(root, service, EXECUTABLES[service]), 'utf8'), `${service} binary`);
    assert.ok(!existsSync(join(root, service, pinCopy.apps[service].asset)), 'the archive is not kept');
  }
  assert.deepEqual(readdirSync(root).sort(), [...SERVICES].sort(), 'nothing but the three trees');
  assert.deepEqual(readdirSync(tmp), [], 'the scratch directories are cleared');
});

test('a refused digest leaves the destination uncreated', async (t) => {
  const root = join(scratch(t, 'vendor'), 'vendor');
  const tmp = scratch(t, 'tmp');
  const pinCopy = pin();
  pinCopy.apps.radarr.sha256 = '0'.repeat(64);
  const one = served('radarr');

  await assert.rejects(
    installAll(pinCopy, { root, get: client(() => one.bytes), tmp }),
    DigestError,
  );

  assert.ok(!existsSync(root), 'nothing was unpacked under root');
  assert.ok(!existsSync(join(root, 'radarr')));
  assert.deepEqual(readdirSync(tmp), []);
});
