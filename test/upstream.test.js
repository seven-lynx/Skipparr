import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  PinError,
  SERVICES,
  digestToSha256,
  parseRelease,
  pickWindowsAsset,
  pinFromRelease,
  readPin,
} from '../scripts/upstream.mjs';

/**
 * The recorded payload is `Radarr/Radarr`'s `releases/latest` as GitHub returned it on
 * 2026-12-11, with the fields this module reads kept: `tag_name`, `target_commitish`, and
 * every asset's `name`, `size`, `digest` and `browser_download_url`. The release `body`,
 * the reactions and the uploader records are dropped, and nothing else is added - the
 * macOS and Windows x86 archives are kept on purpose, because the selector has to reject
 * them for real rather than in theory.
 */
function release() {
  return JSON.parse(readFileSync(new URL('fixtures/release.json', import.meta.url), 'utf8'));
}

/** The real pin, read fresh per test: a cached copy would hide an edit made mid-run. */
function pin() {
  return readPin(new URL('../upstream.json', import.meta.url));
}

/**
 * A copy of the real pin with one thing broken, in a directory this test owns. The real
 * `upstream.json` is never written by the suite.
 */
function pinOnDisk(t, edit) {
  const dir = mkdtempSync(join(tmpdir(), 'skipparr-pin-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const copy = pin();
  edit(copy);

  const file = join(dir, 'upstream.json');
  writeFileSync(file, JSON.stringify(copy), 'utf8');
  return file;
}

/** Assert that the reader refuses the edited pin, with the field named in the message. */
function refuses(t, edit, expected) {
  const file = pinOnDisk(t, edit);

  assert.throws(
    () => readPin(file),
    (error) => {
      assert.ok(error instanceof PinError, `refused with ${error?.name}: ${error?.message}`);
      assert.match(error.message, expected);
      return true;
    },
  );
}

test('the pin names a Windows x64 archive, a digest and a commit for all three', () => {
  const { generated, apps } = pin();

  assert.match(generated, /^\d{4}-\d{2}-\d{2}$/, 'the pin says when it was generated');
  assert.deepEqual(Object.keys(apps).sort(), [...SERVICES].sort(), 'the pin names the three services');

  for (const service of SERVICES) {
    const { asset, sha256, commit } = apps[service];
    assert.match(asset, /\.zip$/, `${service} pins a zip`);
    assert.match(asset, /(windows|win-)/, `${service} pins a Windows archive`);
    assert.ok(asset.includes('x64'), `${service} pins the x64 archive`);
    assert.match(sha256, /^[0-9a-f]{64}$/, `${service} pins a sha256`);
    assert.match(commit, /^[0-9a-f]{40}$/, `${service} pins a commit`);
  }
});

test('a pin with no digest is refused', (t) => {
  refuses(t, (copy) => delete copy.apps.radarr.sha256, /radarr: sha256 is missing/);
});

test('a pin whose digest is not a sha256 is refused', (t) => {
  refuses(t, (copy) => (copy.apps.sonarr.sha256 = 'abc'), /sonarr: sha256 is not 64 lowercase hex/);
  refuses(t, (copy) => (copy.apps.sonarr.sha256 = 'A'.repeat(64)), /sonarr: sha256 is not 64 lowercase hex/);
});

test('a pin whose archive belongs to another version is refused', (t) => {
  refuses(
    t,
    (copy) => (copy.apps.radarr.asset = 'Radarr.master.9.9.9.9999.windows-core-x64.zip'),
    /radarr: asset does not name version 7\.0\.3\.10918/,
  );
});

test('a pin that is short a service, or carries a fourth, is refused', (t) => {
  refuses(t, (copy) => delete copy.apps.sonarr, /apps\.sonarr is missing/);
  refuses(
    t,
    (copy) => (copy.apps.lidarr = { ...copy.apps.radarr }),
    /apps\.lidarr is not one of the three services/,
  );
});

test('a pin with no generated date is refused', (t) => {
  refuses(t, (copy) => (copy.generated = 'today'), /generated is not a YYYY-MM-DD date/);
});

test('the recorded payload parses to the entry the pin carries', () => {
  const { version, asset, sha256, commit } = pin().apps.radarr;

  assert.deepEqual(parseRelease(release()), { version, asset, sha256, commit });
});

test('the macOS x64 and the Windows x86 archives are not the pin', () => {
  const assets = release().assets;
  const names = assets.map((asset) => asset.name);

  assert.ok(names.includes('Radarr.master.7.0.3.10918.osx-app-core-x64.zip'), 'the recording holds the macOS zip');
  assert.ok(names.includes('Radarr.master.7.0.3.10918.windows-core-x86.zip'), 'the recording holds the x86 zip');

  assert.equal(pickWindowsAsset(assets).name, 'Radarr.master.7.0.3.10918.windows-core-x64.zip');
});

test('the two naming families the feeds use both select their x64 zip', () => {
  const candidates = [
    { name: 'Sonarr.main.4.0.20.3014.osx-x64-app.zip' },
    { name: 'Sonarr.main.4.0.20.3014.win-x86.zip' },
    { name: 'Sonarr.main.4.0.20.3014.win-x64.zip' },
    { name: 'Sonarr.main.4.0.20.3014.win-x64-installer.zip' },
  ];

  assert.equal(pickWindowsAsset(candidates).name, 'Sonarr.main.4.0.20.3014.win-x64.zip');
});

test('a feed that offers no Windows x64 zip, or two, is refused', () => {
  const assets = release().assets;
  const windows = assets.find((asset) => asset.name.includes('windows-core-x64.zip'));
  const withoutWindows = assets.filter((asset) => asset !== windows);

  assert.throws(() => pickWindowsAsset(withoutWindows), /hold no Windows x64 \.zip/);
  assert.throws(() => pickWindowsAsset([...assets, windows]), /hold more than one Windows x64 \.zip/);
});

test('a digest that is not a sha256 is refused', () => {
  const digest = release().assets.find((asset) => asset.name.includes('windows-core-x64.zip')).digest;

  assert.equal(digestToSha256(digest), digest.split(':')[1]);
  assert.throws(() => digestToSha256(undefined), /digest is missing, so the asset was never hashed/);
  assert.throws(() => digestToSha256('md5:d41d8cd98f00b204e9800998ecf8427e'), /digest is md5, not sha256/);
});

test('a release with no commit, and a payload with no repository, are refused', () => {
  const payload = { ...release(), target_commitish: undefined };

  assert.throws(() => parseRelease(payload), /target_commitish is not a 40 character commit/);
  assert.throws(() => pinFromRelease('Radarr', release()), /repo is not an "owner\/name" repository/);
});
