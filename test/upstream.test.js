import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  PinError,
  SERVICES,
  apiCrossing,
  digestToSha256,
  parseRelease,
  pinLines,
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
  const pinned = pin().apps.radarr.version.replaceAll('.', '\\.');

  refuses(
    t,
    (copy) => (copy.apps.radarr.asset = 'Radarr.master.9.9.9.9999.windows-core-x64.zip'),
    new RegExp(`radarr: asset does not name version ${pinned}`),
  );
});

/**
 * An `asset` is a file name the pin's release carries, not a path: whatever it spells is appended
 * to a download URL and to a destination directory, so a separator, a scheme or a space in it is a
 * request the pin chose and the pipeline never meant to make. The four below are the shapes #54
 * refused for `flaresolverr.mjs`, and the same reading belongs here.
 */
test('a pin whose asset is not a plain file name is refused', (t) => {
  for (const asset of ['../evil.zip', 'Radarr 7.1.2.11103.zip', 'sub/evil.zip', 'https:evil.zip']) {
    refuses(t, (copy) => (copy.apps.radarr.asset = asset), /radarr: asset is not a plain file name/);
  }
});

test('every real pinned asset is a plain file name', () => {
  for (const service of SERVICES) {
    assert.match(pin().apps[service].asset, /^[A-Za-z0-9][\w.+-]*$/, `${service} pins a plain file name`);
  }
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

test('the recorded payload parses to the entry it records', () => {
  const payload = release();
  const x64 = payload.assets.find((asset) => asset.name.endsWith('windows-core-x64.zip'));

  // Derived from the recording rather than from `upstream.json`. The fixture is a real payload kept for
  // the shape it has, and a pin that moves is a different question - the day `v0.0.1` published, this
  // comparison was the reason `main` went red.
  assert.deepEqual(parseRelease(payload), {
    version: payload.tag_name.replace(/^v/, ''),
    asset: x64.name,
    sha256: x64.digest.split(':')[1],
    commit: payload.target_commitish,
  });
});

test('the macOS x64 and the Windows x86 archives are not the one the parser picks', () => {
  const assets = release().assets;
  const names = assets.map((asset) => asset.name);
  const version = /(\d+\.\d+\.\d+\.\d+)/.exec(names.find((name) => name.endsWith('windows-core-x64.zip')))[1];

  assert.ok(names.includes(`Radarr.master.${version}.osx-app-core-x64.zip`), 'the recording holds the macOS zip');
  assert.ok(names.includes(`Radarr.master.${version}.windows-core-x86.zip`), 'the recording holds the x86 zip');

  assert.equal(pickWindowsAsset(assets).name, `Radarr.master.${version}.windows-core-x64.zip`);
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

test('a prerelease or draft payload is refused, and a stable one names its release', () => {
  const stable = release();

  assert.ok(parseRelease(stable).version, 'the recorded stable release still parses');
  assert.throws(
    () => parseRelease({ ...stable, prerelease: true }),
    /release is a prerelease, and a pin only carries a stable release/,
  );
  assert.throws(
    () => parseRelease({ ...stable, draft: true }),
    /release is a draft, and a pin only carries a published release/,
  );
  assert.ok(parseRelease({ ...stable, prerelease: false, draft: false }).version, 'explicit false is stable');
});

test('a Windows asset with no digest is refused before it can become a pin', () => {
  const payload = release();
  const windows = payload.assets.find((asset) => asset.name.includes('windows-core-x64.zip'));
  delete windows.digest;

  assert.throws(() => parseRelease(payload), /digest is missing, so the asset was never hashed/);
});

test('the pin report names each service /api prefix, and only a known crossing warns', () => {
  const lines = pinLines(pin()).join('\n');

  assert.match(lines, /radarr\s+7\.1\.2\.11103\s+api v3/);
  assert.match(lines, /sonarr\s+4\.0\.20\.3014\s+api v3/);
  assert.match(lines, /prowlarr\s+3\.2\.1\.5871\s+api v1/);

  assert.deepEqual(apiCrossing('sonarr', '4.0.20.3014', '5.0.0.3190'), { from: 'v3', to: 'v5' });
  assert.equal(apiCrossing('sonarr', '4.0.20.3014', '4.0.21.3000'), null);
  assert.equal(apiCrossing('radarr', '7.1.2.11103', '8.0.0.1'), null);
});
