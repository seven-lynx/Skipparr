import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  DigestError,
  FetchError,
  assetUrl,
  downloadAll,
  downloadAsset,
  sha256File,
} from '../scripts/fetch.mjs';
import { SERVICES, readPin } from '../scripts/upstream.mjs';

/**
 * The downloader is driven by two injected things: a client, which is `fetch` in the CLI and a
 * fake response here, and a scratch directory this file owns and deletes. No test reaches the
 * network, and none of them needs the 100 MB archive - a pin is a version, an asset name and a
 * digest, so 512 bytes can stand in for the archive as long as the digest describes them.
 */

/** The real pin, read fresh per test: a cached copy would hide an edit made mid-run. */
function pin() {
  return readPin(new URL('../upstream.json', import.meta.url));
}

/** The sha256 a pin would carry for these bytes. */
function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Stable bytes per seed: the content is irrelevant, only the digest it produces is. */
function archive(seed) {
  return Buffer.from(`archive of ${seed}`.padEnd(512, '.'), 'utf8');
}

/** A directory under the OS temp that the test deletes when it ends. */
function scratch(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), `skipparr-fetch-${prefix}-`));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A pinned app whose digest is the digest of that seed's archive, optionally broken. */
function pinned(seed, edit = () => {}) {
  const app = { ...pin().apps.radarr, sha256: sha256(archive(seed)) };
  edit(app);
  return app;
}

/** What the injected client answers with: a real `Response`, so `body` is a real web stream. */
function responds(body, status = 200) {
  return new Response(body, { status });
}

/** The archive name inside a release URL - how the fake client picks the body it serves. */
function nameOf(url) {
  return url.split('/').pop();
}

/** A client that answers from a function and records the URLs it was asked for. */
function client(answer) {
  const urls = [];
  const get = async (url) => {
    urls.push(url);
    return answer(url);
  };
  return { get, urls };
}

test('the download URL is derived from the pin, which carries none', () => {
  const apps = pin().apps;

  assert.equal(
    assetUrl(apps.sonarr),
    'https://github.com/Sonarr/Sonarr/releases/download/v4.0.20.3014/Sonarr.main.4.0.20.3014.win-x64.zip',
  );

  for (const service of SERVICES) {
    assert.match(
      assetUrl(apps[service]),
      /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases\/download\/v[\d.]+\/.+\.zip$/,
      `${service} has no release URL`,
    );
    assert.ok(assetUrl(apps[service]).endsWith(`/${apps[service].asset}`));
  }
});

test('a digest that matches puts the archive in the directory under its pinned name', async (t) => {
  const dir = join(scratch(t, 'vendor'), 'downloads');
  const tmp = scratch(t, 'tmp');
  const app = pinned('radarr');
  const fake = client(() => responds(archive('radarr')));

  const dest = await downloadAsset('radarr', app, { dir, get: fake.get, tmp });

  assert.equal(dest, join(dir, app.asset));
  assert.deepEqual(readFileSync(dest), archive('radarr'));
  assert.deepEqual(fake.urls, [assetUrl(app)]);
  assert.deepEqual(readdirSync(tmp), [], 'the scratch directory is cleared');
});

test('the download URL refuses an asset that is not a plain file name', () => {
  const app = pinned('radarr');

  for (const asset of ['../evil.zip', 'Radarr 7.1.2.11103.zip', 'sub/evil.zip', 'https:evil.zip']) {
    assert.throws(
      () => assetUrl({ ...app, asset }, 'radarr'),
      /radarr: asset is not a plain file name/,
      `${JSON.stringify(asset)} was not refused`,
    );
  }
});

test('a repo that would move the request off github.com is refused', () => {
  const app = pinned('radarr');

  for (const repo of ['evil.example/x', 'github.com@evil.example/x', '../x', 'x/y?z']) {
    assert.throws(
      () => assetUrl({ ...app, repo }, 'radarr'),
      /radarr: repo is not an/,
      `${repo} was not refused`,
    );
  }
});

test('a digest that disagrees leaves no file in vendor and refuses', async (t) => {
  const dir = join(scratch(t, 'vendor'), 'downloads');
  const tmp = scratch(t, 'tmp');
  const app = pinned('radarr', (pinnedApp) => {
    pinnedApp.sha256 = '0'.repeat(64);
  });

  await assert.rejects(
    downloadAsset('radarr', app, { dir, get: client(() => responds(archive('radarr'))).get, tmp }),
    (error) => {
      assert.ok(error instanceof DigestError, 'a refusal, not a crash');
      assert.equal(error.service, 'radarr');
      assert.equal(error.expected, '0'.repeat(64));
      assert.equal(error.actual, sha256(archive('radarr')));
      assert.match(error.message, /^radarr: sha256 [0-9a-f]{64} does not match the pin's 0+$/);
      return true;
    },
  );

  assert.throws(() => readdirSync(dir), /ENOENT/, 'the destination was never created');
  assert.deepEqual(readdirSync(tmp), [], 'the refused bytes are deleted');
});

test('an answer that is not a 2xx is refused before vendor is touched', async (t) => {
  const dir = join(scratch(t, 'vendor'), 'downloads');
  const app = pinned('radarr');

  await assert.rejects(
    downloadAsset('radarr', app, {
      dir,
      get: client(() => responds('not found', 404)).get,
      tmp: scratch(t, 'tmp'),
    }),
    (error) => {
      assert.ok(error instanceof FetchError);
      assert.ok(!(error instanceof DigestError), 'nothing was hashed');
      assert.match(error.message, /answered HTTP 404$/);
      return true;
    },
  );

  assert.throws(() => readdirSync(dir), /ENOENT/);
});

test('a client that throws is a refusal that names the service, not a crash', async (t) => {
  const app = pinned('radarr');

  await assert.rejects(
    downloadAsset('radarr', app, {
      dir: join(scratch(t, 'vendor'), 'downloads'),
      get: async () => {
        throw new Error('getaddrinfo ENOTFOUND github.com');
      },
      tmp: scratch(t, 'tmp'),
    }),
    (error) => {
      assert.ok(error instanceof FetchError);
      assert.match(error.message, /^radarr: https:\/\/\S+ could not be reached/);
      assert.match(error.message, /ENOTFOUND/);
      return true;
    },
  );
});

test('a refusal on the first asset leaves the other two unfetched', async (t) => {
  const pinCopy = pin();
  pinCopy.apps.radarr.sha256 = '0'.repeat(64);
  const fake = client((url) => responds(archive(nameOf(url))));

  await assert.rejects(
    downloadAll(pinCopy, {
      dir: join(scratch(t, 'vendor'), 'downloads'),
      get: fake.get,
      tmp: scratch(t, 'tmp'),
    }),
    DigestError,
  );

  assert.equal(fake.urls.length, 1, 'the build stopped at the first refusal');
  assert.match(fake.urls[0], /Radarr/);
});

test('every pinned asset lands once its digest matches, in the pin order', async (t) => {
  const dir = join(scratch(t, 'vendor'), 'downloads');
  const pinCopy = pin();
  for (const service of SERVICES) {
    pinCopy.apps[service].sha256 = sha256(archive(nameOf(assetUrl(pinCopy.apps[service]))));
  }
  const fake = client((url) => responds(archive(nameOf(url))));

  const paths = await downloadAll(pinCopy, { dir, get: fake.get, tmp: scratch(t, 'tmp') });

  assert.deepEqual(
    paths,
    SERVICES.map((service) => join(dir, pinCopy.apps[service].asset)),
  );
  for (const service of SERVICES) {
    const app = pinCopy.apps[service];
    assert.deepEqual(readFileSync(join(dir, app.asset)), archive(nameOf(assetUrl(app))));
  }
  assert.equal(fake.urls.length, SERVICES.length);
});

test('sha256File hashes the bytes on disk, and only those', async (t) => {
  const dir = scratch(t, 'file');
  const one = join(dir, 'one.zip');
  const two = join(dir, 'two.zip');
  writeFileSync(one, archive('one'));
  writeFileSync(two, Buffer.concat([archive('one'), Buffer.from('x')]));

  assert.equal(await sha256File(one), sha256(archive('one')));
  assert.notEqual(await sha256File(two), await sha256File(one));
  assert.match(await sha256File(one), /^[0-9a-f]{64}$/);
});
