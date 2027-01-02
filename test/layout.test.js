import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  LayoutError,
  apiKey,
  configXml,
  dataDir,
  keepBrowserOff,
  readConfig,
  seedConfig,
} from '../app/services/layout.mjs';

/**
 * The layout, in a directory a test owns under the OS temp dir and deletes when it is done.
 *
 * Nothing here is a service: the file these tests read back is the one this module wrote, which
 * is the point - the shape of the document is a fact about our own code, and the pinned build's
 * agreement with it was measured once against the real binary rather than asserted here.
 */

/** A root a test owns, removed even when the test fails. */
function root(t) {
  const dir = mkdtempSync(join(tmpdir(), 'skipparr-layout-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  return dir;
}

/** A random source a test can predict, so the key it produces is a fixed 32 hex characters. */
function fixedRandom() {
  const sizes = [];

  return {
    sizes,
    random: (size) => {
      sizes.push(size);
      return Buffer.alloc(size, 0xab);
    },
  };
}

test('a first run writes every key of a config.xml before any service is spawned', (t) => {
  const base = root(t);
  const dir = dataDir(base, 'radarr');
  const { random } = fixedRandom();

  const seeded = seedConfig({ dir, port: 7878, random });

  assert.equal(seeded.created, true, 'the first start is the one that writes it');
  assert.equal(seeded.file, join(dir, 'config.xml'));
  assert.deepEqual(seeded.values, {
    BindAddress: '127.0.0.1',
    Port: '7878',
    LaunchBrowser: 'False',
    ApiKey: 'abababababababababababababababab',
    UpdateMechanism: 'External',
    UpdateAutomatically: 'False',
    AnalyticsEnabled: 'False',
  });

  const onDisk = readConfig(dir);
  assert.deepEqual(onDisk, seeded.values, 'what the service reads is what was reported');
  assert.doesNotMatch(readFileSync(seeded.file, 'utf8'), /\*/, 'the bind is never every interface');
  assert.equal(seeded.values.UpdateAutomatically, 'False', 'the bundled service stays off its own update clock');
});

test('the key is sixteen random bytes as thirty-two lowercase hex, as the service demands', () => {
  const { random, sizes } = fixedRandom();

  const key = apiKey(random);

  assert.deepEqual(sizes, [16], 'sixteen bytes, not sixteen characters');
  assert.match(key, /^[0-9a-f]{32}$/);
});

test('a second run returns the same file, byte for byte, and says it did not write it', (t) => {
  const base = root(t);
  const dir = dataDir(base, 'radarr');

  const first = seedConfig({ dir, port: 7878 });
  const before = readFileSync(first.file);

  const second = seedConfig({ dir, port: 7878 });

  assert.equal(second.created, false);
  assert.deepEqual(readFileSync(second.file), before, 'nothing was rewritten');
  assert.deepEqual(second.values, first.values);
});

test('an edit a user made survives the next start', (t) => {
  const base = root(t);
  const dir = dataDir(base, 'radarr');
  const seeded = seedConfig({ dir, port: 7878 });

  const edited = configXml({ ...seeded.values, Port: '17999' });
  writeFileSync(seeded.file, edited, 'utf8');

  const again = seedConfig({ dir, port: 7878 });

  assert.equal(again.created, false);
  assert.equal(again.values.Port, '17999', 'the port the user chose, not the one we were handed');
  assert.equal(readFileSync(again.file, 'utf8'), edited, 'still their file');
});

test('the browser switch is turned off and every other byte of the file is left alone', (t) => {
  const base = root(t);
  const dir = dataDir(base, 'radarr');
  seedConfig({ dir, port: 7878 });

  const theirs = [
    '<Config>',
    '  <BindAddress>127.0.0.1</BindAddress>',
    '  <Port>17999</Port>',
    '  <LaunchBrowser>True</LaunchBrowser>',
    '  <ApiKey>0123456789abcdef0123456789abcdef</ApiKey>',
    '  <InstanceName>A name I chose</InstanceName>',
    '</Config>',
    '',
  ].join('\r\n');
  writeFileSync(join(dir, 'config.xml'), theirs, 'utf8');

  const found = keepBrowserOff(join(dir, 'config.xml'));

  assert.equal(found.rewritten, true);
  assert.equal(readFileSync(found.file, 'utf8'), theirs.replace('<LaunchBrowser>True</LaunchBrowser>', '<LaunchBrowser>False</LaunchBrowser>'));
  assert.match(readFileSync(found.file, 'utf8'), /\r\n {2}<Port>17999/, 'the endings and the indentation are the ones it had');
  assert.match(readFileSync(found.file, 'utf8'), /<InstanceName>A name I chose<\/InstanceName>/, 'a key this module has never heard of is still there');
});

test('a Forms sign-in becomes the loopback exemption, and the method and the bind stay the user\'s', (t) => {
  const base = root(t);
  const dir = dataDir(base, 'radarr');
  seedConfig({ dir, port: 7878 });

  const theirs = [
    '<Config>',
    '  <BindAddress>127.0.0.1</BindAddress>',
    '  <LaunchBrowser>False</LaunchBrowser>',
    '  <AuthenticationMethod>Forms</AuthenticationMethod>',
    '  <AuthenticationRequired>Enabled</AuthenticationRequired>',
    '</Config>',
    '',
  ].join('\n');
  writeFileSync(join(dir, 'config.xml'), theirs, 'utf8');

  assert.equal(keepBrowserOff(join(dir, 'config.xml')).rewritten, true);

  const after = readFileSync(join(dir, 'config.xml'), 'utf8');
  assert.equal(
    after,
    theirs.replace('<AuthenticationRequired>Enabled</AuthenticationRequired>', '<AuthenticationRequired>DisabledForLocalAddresses</AuthenticationRequired>'),
    'one element changed, and it is the one that ends the sign-in page',
  );
  assert.match(after, /<AuthenticationMethod>Forms<\/AuthenticationMethod>/, 'the method governs everything that is not loopback and stays');
  assert.match(after, /<BindAddress>127\.0\.0\.1<\/BindAddress>/, 'and the service is still loopback only');
});

test('a file whose switch is already off, or absent, is not written at all', (t) => {
  const base = root(t);
  const dir = dataDir(base, 'radarr');
  seedConfig({ dir, port: 7878 });

  const before = readFileSync(join(dir, 'config.xml'));
  assert.equal(keepBrowserOff(join(dir, 'config.xml')).rewritten, false);
  assert.deepEqual(readFileSync(join(dir, 'config.xml')), before);

  writeFileSync(join(dir, 'config.xml'), '<Config>\n  <Port>7878</Port>\n</Config>\n', 'utf8');
  assert.equal(keepBrowserOff(join(dir, 'config.xml')).rewritten, false);
  assert.equal(readFileSync(join(dir, 'config.xml'), 'utf8'), '<Config>\n  <Port>7878</Port>\n</Config>\n');
});

test('the data directory is under one root per service, and only a known service names one', (t) => {
  const base = root(t);

  assert.equal(dataDir(base, 'radarr'), join(base, 'data', 'radarr'));
  assert.equal(dataDir(base, 'prowlarr'), join(base, 'data', 'prowlarr'));
  assert.equal(dataDir(base, 'flaresolverr'), join(base, 'data', 'flaresolverr'));

  assert.throws(() => dataDir(base, '../etc'), (error) => {
    assert.ok(error instanceof LayoutError);
    assert.match(error.message, /service is not one of radarr, sonarr, prowlarr, flaresolverr \(\.\.\/etc\)/);
    return true;
  });
  assert.throws(() => dataDir('', 'radarr'), /data directory was given no root to sit under/);
});

test('a data directory that does not exist yet is created rather than refused', (t) => {
  const base = root(t);
  const dir = dataDir(join(base, 'not', 'there'), 'sonarr');

  const seeded = seedConfig({ dir, port: 8989 });

  assert.equal(seeded.created, true);
  assert.deepEqual(readConfig(dir).Port, '8989');
});

test('a file this module did not write is returned, not rewritten or thrown out', (t) => {
  const base = root(t);
  const dir = dataDir(base, 'radarr');
  const theirs = '<Config>\n  <Port>9000</Port>\n</Config>\n';
  seedConfig({ dir, port: 7878 });
  writeFileSync(join(dir, 'config.xml'), theirs, 'utf8');

  const again = seedConfig({ dir, port: 7878 });

  assert.equal(again.created, false);
  assert.deepEqual(again.values, { Port: '9000' }, 'read for what it says, not for what we want');
  assert.equal(readFileSync(again.file, 'utf8'), theirs);
});

test('a port no socket could take is refused before a file is written', (t) => {
  const dir = dataDir(root(t), 'radarr');

  for (const port of [0, 70000, 7878.5, undefined, '7878']) {
    assert.throws(() => seedConfig({ dir, port }), /config\.xml was given no usable Port/);
  }

  assert.equal(readConfig(dir), null, 'nothing was written on the way to the refusal');
});

test('a bind address that is not loopback is refused before a file is written', (t) => {
  const dir = dataDir(root(t), 'radarr');

  assert.throws(
    () => seedConfig({ dir, port: 7878, bind: '*' }),
    /config\.xml was given a bind address that is not loopback \(\*\)/,
  );
  assert.throws(
    () => seedConfig({ dir, port: 7878, bind: '0.0.0.0' }),
    /config\.xml was given a bind address that is not loopback \(0\.0\.0\.0\)/,
  );
  assert.equal(readConfig(dir), null, 'nothing was written on the way to the refusal');
});

test('a document missing a key is refused instead of written half-read', () => {
  const values = { BindAddress: '127.0.0.1', Port: '7878' };

  assert.throws(() => configXml(values), /config\.xml was not given LaunchBrowser, ApiKey, UpdateMechanism, UpdateAutomatically, AnalyticsEnabled/);
});

test('a value that carries a bracket is escaped, so the element still ends where it says', () => {
  const xml = configXml({
    BindAddress: 'a<b&c',
    Port: '7878',
    LaunchBrowser: 'False',
    ApiKey: 'abababababababababababababababab',
    UpdateMechanism: 'External',
    UpdateAutomatically: 'False',
    AnalyticsEnabled: 'False',
  });

  assert.match(xml, /<BindAddress>a&lt;b&amp;c<\/BindAddress>/);
  assert.match(xml, /^<Config>\n {2}<BindAddress>/, 'the document opens with Config, one key per line');
});
