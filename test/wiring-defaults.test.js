import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { dataDir, seedConfig } from '../app/services/layout.mjs';
import {
  DEFAULT_QUALITY_PROFILE,
  WiringError,
  provisionServiceDefaults,
  samePath,
} from '../app/services/wiring.mjs';

/**
 * Root folder and quality profile provisioning runs against two fake services and a scratch
 * root. No windows open and no HTTP goes out: the suite reads the exact lists each service holds
 * after a run and after its re-run.
 */

const PORTS = { radarr: 7878, sonarr: 8989, prowlarr: 9696 };
const KEYS = { radarr: 'radarr-key', sonarr: 'sonarr-key', prowlarr: 'prowlarr-key' };
const MEDIA_ROOT = 'D:\\Media';

/** A scratch root whose services already have config.xml files with known keys. */
function seededRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'skipparr-wiring-defaults-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  for (const [service, port] of Object.entries(PORTS)) {
    seedConfig({ dir: dataDir(root, service), port, apiKey: KEYS[service] });
  }

  return root;
}

/**
 * One fake Radarr/Sonarr pair. Each service holds its own root folders and quality profiles,
 * and every call is recorded with the service and key it carried.
 */
function fakeDefaults({ folders = {}, profiles = {}, fail = null } = {}) {
  const state = {
    radarr: { rootFolders: (folders.radarr ?? []).map((entry) => ({ ...entry })), profiles: (profiles.radarr ?? []).map((entry) => ({ ...entry })) },
    sonarr: { rootFolders: (folders.sonarr ?? []).map((entry) => ({ ...entry })), profiles: (profiles.sonarr ?? []).map((entry) => ({ ...entry })) },
  };
  const calls = [];
  let nextId = 100;

  const http = async (url, options = {}) => {
    const { method = 'GET', apiKey, body } = options;
    const { hostname, port, pathname } = new URL(url);
    const service = Number(port) === PORTS.radarr ? 'radarr' : Number(port) === PORTS.sonarr ? 'sonarr' : '';
    calls.push({ service, url, method, apiKey, body });

    if (fail) {
      const answer = fail({ service, hostname, method, pathname, apiKey, body });
      if (answer) return answer;
    }
    if (service === '' || hostname !== '127.0.0.1') return { status: 404, body: { message: 'Not Found' } };
    if (apiKey !== KEYS[service]) return { status: 401, body: { message: 'Unauthorized' } };

    const held = state[service];

    if (pathname === '/api/v3/rootfolder') {
      if (method === 'GET') return { status: 200, body: held.rootFolders.map((entry) => ({ ...entry })) };
      if (method === 'POST') {
        const made = { id: nextId++, ...body };
        held.rootFolders.push(made);
        return { status: 201, body: made };
      }
    }

    if (pathname === '/api/v3/qualityprofile') {
      if (method === 'GET') return { status: 200, body: held.profiles.map((entry) => ({ ...entry })) };
      if (method === 'POST') {
        const made = { id: nextId++, ...body };
        held.profiles.push(made);
        return { status: 201, body: made };
      }
    }

    if (pathname === '/api/v3/qualityprofile/schema' && method === 'GET') {
      return {
        status: 200,
        body: {
          id: 0,
          name: 'Any',
          upgradeAllowed: true,
          cutoff: 1,
          items: [{ quality: { id: 1, name: 'HD-1080p' }, items: [], allowed: true }],
          minFormatScore: 0,
          cutoffFormatScore: 0,
          minUpgradeFormatScore: 1,
        },
      };
    }

    return { status: 404, body: { message: 'Not Found' } };
  };

  return { http, calls, state };
}

test('provisioning creates one root folder and one quality profile per service', async (t) => {
  const root = seededRoot(t);
  const fake = fakeDefaults();

  const result = await provisionServiceDefaults({
    root,
    ports: PORTS,
    mediaRoot: MEDIA_ROOT,
    http: fake.http,
  });

  for (const service of ['radarr', 'sonarr']) {
    const held = fake.state[service];
    assert.equal(held.rootFolders.length, 1, `${service} holds one root folder`);
    assert.equal(held.rootFolders[0].path, MEDIA_ROOT);
    assert.equal(held.profiles.length, 1, `${service} holds one quality profile`);
    assert.equal(held.profiles[0].name, DEFAULT_QUALITY_PROFILE);

    const folderPost = fake.calls.find(
      (entry) => entry.service === service && entry.method === 'POST' && entry.url.endsWith('/api/v3/rootfolder'),
    );
    assert.equal(folderPost.apiKey, KEYS[service], 'the service was called with its own config key');
    assert.deepEqual(folderPost.body, { path: MEDIA_ROOT });

    const profilePost = fake.calls.find(
      (entry) => entry.service === service && entry.method === 'POST' && entry.url.endsWith('/api/v3/qualityprofile'),
    );
    assert.equal(profilePost.apiKey, KEYS[service]);
    assert.equal(profilePost.body.name, DEFAULT_QUALITY_PROFILE);
    assert.equal(profilePost.body.id, undefined, 'the schema id is not posted as if it were a new profile id');
    assert.equal(profilePost.body.cutoff, 1, 'the service\'s own schema supplies the quality items and cutoff');
    assert.equal(profilePost.body.items.length, 1);

    assert.deepEqual(
      [result.services[service].rootFolder.created, result.services[service].qualityProfile.created],
      [true, true],
    );
    assert.equal(result.services[service].rootFolder.path, MEDIA_ROOT);
    assert.equal(result.services[service].qualityProfile.name, DEFAULT_QUALITY_PROFILE);
  }
});

test('a re-run accepts the same root folder and profile and adds none', async (t) => {
  const root = seededRoot(t);
  const fake = fakeDefaults();

  await provisionServiceDefaults({ root, ports: PORTS, mediaRoot: MEDIA_ROOT, http: fake.http });
  const postsAfterFirst = fake.calls.filter((entry) => entry.method === 'POST').length;

  const again = await provisionServiceDefaults({ root, ports: PORTS, mediaRoot: MEDIA_ROOT, http: fake.http });

  assert.equal(fake.calls.filter((entry) => entry.method === 'POST').length, postsAfterFirst);
  for (const service of ['radarr', 'sonarr']) {
    assert.equal(fake.state[service].rootFolders.length, 1, 'no second root folder');
    assert.equal(fake.state[service].profiles.length, 1, 'no second quality profile');
    assert.deepEqual(
      [again.services[service].rootFolder.created, again.services[service].qualityProfile.created],
      [false, false],
    );
  }
});

test('an existing same-name profile is reused even beside other profiles', async (t) => {
  const root = seededRoot(t);
  const fake = fakeDefaults({
    profiles: {
      radarr: [
        { id: 1, name: 'Any' },
        { id: 2, name: DEFAULT_QUALITY_PROFILE },
      ],
    },
  });

  const result = await provisionServiceDefaults({ root, ports: PORTS, mediaRoot: MEDIA_ROOT, http: fake.http });

  const profilePosts = fake.calls.filter(
    (entry) => entry.service === 'radarr' && entry.method === 'POST' && entry.url.endsWith('/qualityprofile'),
  );
  assert.equal(profilePosts.length, 0, 'the existing profile is accepted, not duplicated');
  assert.equal(fake.state.radarr.profiles.length, 2);
  assert.equal(result.services.radarr.qualityProfile.created, false);
  assert.equal(result.services.radarr.qualityProfile.id, 2, 'the id read back is the existing profile');
});

test('a root folder matches across separator, trailing slash and Windows case spelling', () => {
  assert.equal(samePath('D:\\Media', 'd:/media/'), true);
  assert.equal(samePath('D:\\Media\\', 'D:\\MEDIA'), true);
  assert.equal(samePath('D:\\Media', 'D:\\Media\\Movies'), false);
  assert.equal(samePath('', ''), false);
});

test('a trailing-slash root folder already held is reused rather than added again', async (t) => {
  const root = seededRoot(t);
  const fake = fakeDefaults({ folders: { radarr: [{ id: 9, path: 'd:/media/' }] } });

  const result = await provisionServiceDefaults({ root, ports: PORTS, mediaRoot: MEDIA_ROOT, http: fake.http });

  assert.equal(fake.state.radarr.rootFolders.length, 1);
  assert.equal(result.services.radarr.rootFolder.created, false);
  assert.equal(result.services.radarr.rootFolder.id, 9);
});

test('a refusal from either service is reported with its status rather than swallowed', async (t) => {
  const root = seededRoot(t);
  const fake = fakeDefaults({
    fail: ({ service, method, pathname }) => {
      if (service === 'sonarr' && method === 'POST' && pathname === '/api/v3/qualityprofile') {
        return { status: 500, body: { message: 'constraint failed' } };
      }
      return null;
    },
  });

  await assert.rejects(
    provisionServiceDefaults({ root, ports: PORTS, mediaRoot: MEDIA_ROOT, http: fake.http }),
    (error) => {
      assert.ok(error instanceof WiringError);
      assert.equal(error.where, 'sonarr quality profiles');
      assert.match(error.message, /answered 500 \(constraint failed\)/);
      assert.equal(error.status, 500);
      return true;
    },
  );
});

test('a service that answers no root folder after the write is a refusal, not a green result', async (t) => {
  const root = seededRoot(t);
  const fake = fakeDefaults();
  const flaky = async (url, options) => {
    if (options?.method === 'POST' && url.includes('/rootfolder')) {
      return { status: 201, body: { id: 5, path: MEDIA_ROOT } };
    }
    return fake.http(url, options);
  };

  await assert.rejects(
    provisionServiceDefaults({ root, ports: PORTS, mediaRoot: MEDIA_ROOT, http: flaky }),
    (error) => {
      assert.ok(error instanceof WiringError);
      assert.match(error.where, /root folders/);
      assert.match(error.message, /has no root folder/);
      return true;
    },
  );
});
