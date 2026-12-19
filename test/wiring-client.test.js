import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { dataDir, seedConfig } from '../app/services/layout.mjs';
import {
  DOWNLOAD_CATEGORY,
  DOWNLOAD_CLIENTS,
  WiringError,
  provisionDownloadClients,
} from '../app/services/wiring.mjs';

/**
 * Download client provisioning is driven against two fake services and a scratch root. The
 * suite reads the bodies the services were handed, the lists they hold afterwards, and the
 * result to prove no credential leaves the service it was written into.
 */

const PORTS = { radarr: 7878, sonarr: 8989, prowlarr: 9696 };
const KEYS = { radarr: 'radarr-key', sonarr: 'sonarr-key', prowlarr: 'prowlarr-key' };
const PLAN = {
  kind: 'qbittorrent',
  url: 'http://127.0.0.1:8080',
  username: 'seito',
  password: 'a-secret',
};

/** A scratch root whose services already have config.xml files with known keys. */
function seededRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'skipparr-wiring-client-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  for (const [service, port] of Object.entries(PORTS)) {
    seedConfig({ dir: dataDir(root, service), port, apiKey: KEYS[service] });
  }

  return root;
}

/** The fields a service's schema endpoint advertises for each client contract. */
function schemaFor(service) {
  const categoryField = service === 'radarr' ? 'movieCategory' : 'tvCategory';
  return Object.values(DOWNLOAD_CLIENTS).map((descriptor) => ({
    id: 0,
    name: '',
    enable: false,
    protocol: descriptor.protocol,
    priority: 1,
    implementation: descriptor.implementation,
    implementationName: descriptor.title,
    configContract: descriptor.configContract,
    fields: [
      { name: 'host', value: 'localhost' },
      { name: 'port', value: 8080 },
      { name: 'useSsl', value: false },
      { name: 'urlBase', value: '' },
      { name: 'username', value: '' },
      { name: 'password', value: '' },
      { name: categoryField, value: '' },
      { name: service === 'radarr' ? 'movieImportedCategory' : 'tvImportedCategory', value: '' },
    ],
    tags: [],
    presets: [],
  }));
}

/** One fake Radarr/Sonarr pair holding their own download client lists. */
function fakeClients({ clients = {}, fail = null, drop = null } = {}) {
  const state = {
    radarr: { clients: (clients.radarr ?? []).map((entry) => ({ ...entry })) },
    sonarr: { clients: (clients.sonarr ?? []).map((entry) => ({ ...entry })) },
  };
  const calls = [];
  let nextId = 50;

  const http = async (url, options = {}) => {
    const { method = 'GET', apiKey, body } = options;
    const { hostname, port, pathname } = new URL(url);
    const service = Number(port) === PORTS.radarr ? 'radarr' : Number(port) === PORTS.sonarr ? 'sonarr' : '';
    calls.push({ service, hostname, url, method, pathname, apiKey, body });

    if (fail) {
      const answer = fail({ service, hostname, method, pathname, apiKey, body });
      if (answer) return answer;
    }
    if (service === '' || hostname !== '127.0.0.1') return { status: 404, body: { message: 'Not Found' } };
    if (apiKey !== KEYS[service]) return { status: 401, body: { message: 'Unauthorized' } };

    const held = state[service];

    if (pathname === '/api/v3/downloadclient' && method === 'GET') {
      return { status: 200, body: held.clients.map((entry) => ({ ...entry })) };
    }
    if (pathname === '/api/v3/downloadclient/schema' && method === 'GET') {
      return { status: 200, body: schemaFor(service) };
    }
    if (pathname === '/api/v3/downloadclient' && method === 'POST') {
      const made = { id: nextId++, ...body };
      if (body?.name !== drop) held.clients.push(made);
      return { status: 201, body: made };
    }

    const match = pathname.match(/^\/api\/v3\/downloadclient\/(\d+)$/);
    if (match && method === 'PUT') {
      const id = Number(match[1]);
      const updated = { ...body, id };
      const index = held.clients.findIndex((entry) => entry.id === id);
      if (index >= 0) held.clients[index] = updated;
      else held.clients.push(updated);
      return { status: 200, body: updated };
    }

    return { status: 404, body: { message: 'Not Found' } };
  };

  return { http, calls, state };
}

/** An application body's fields as a plain name/value map. */
function fieldsOf(body) {
  return Object.fromEntries(body.fields.map((entry) => [entry.name, entry.value]));
}

test('provisioning points both services at the client with the category each expects', async (t) => {
  const root = seededRoot(t);
  const fake = fakeClients();

  const result = await provisionDownloadClients({
    root,
    ports: PORTS,
    downloadClient: PLAN,
    http: fake.http,
  });

  const posts = fake.calls.filter((entry) => entry.method === 'POST');
  assert.equal(posts.length, 2, 'one download client posted per service');

  for (const service of ['radarr', 'sonarr']) {
    const post = posts.find((entry) => entry.service === service);
    assert.equal(post.apiKey, KEYS[service], 'each service is called with its own config key');
    assert.equal(post.pathname, '/api/v3/downloadclient');
    assert.equal(post.body.name, 'qBittorrent');
    assert.equal(post.body.enable, true);
    assert.equal(post.body.implementation, 'QBittorrent');
    assert.equal(post.body.configContract, 'QBittorrentSettings');
    assert.equal(post.body.protocol, 'torrent');
    assert.equal(post.body.id, undefined, 'the schema id is not posted');

    const fields = fieldsOf(post.body);
    assert.equal(fields.host, '127.0.0.1');
    assert.equal(fields.port, 8080);
    assert.equal(fields.useSsl, false);
    assert.equal(fields.urlBase, '');
    assert.equal(fields.username, 'seito');
    assert.equal(fields.password, 'a-secret');

    const categoryField = service === 'radarr' ? 'movieCategory' : 'tvCategory';
    const otherCategory = service === 'radarr' ? 'tvCategory' : 'movieCategory';
    assert.equal(fields[categoryField], DOWNLOAD_CATEGORY[service]);
    assert.equal(fields[otherCategory], undefined, 'only the category field this service owns is written');
    assert.equal(fake.state[service].clients.length, 1);
    assert.equal(fake.state[service].clients[0].enable, true);
    assert.equal(result.services[service].created, true);
    assert.equal(result.services[service].category, DOWNLOAD_CATEGORY[service]);
  }

  const printed = JSON.stringify(result);
  assert.equal(printed.includes('a-secret'), false, 'the password never comes back in the result');
  assert.equal(printed.includes('seito'), false, 'nor the username');
  assert.equal('fields' in result.services.radarr, false, 'the service fields are not echoed back');
});

test('a re-run accepts the enabled client and adds none', async (t) => {
  const root = seededRoot(t);
  const fake = fakeClients();

  await provisionDownloadClients({ root, ports: PORTS, downloadClient: PLAN, http: fake.http });
  const postsAfterFirst = fake.calls.filter((entry) => entry.method === 'POST').length;

  const again = await provisionDownloadClients({
    root,
    ports: PORTS,
    downloadClient: PLAN,
    http: fake.http,
  });

  assert.equal(fake.calls.filter((entry) => entry.method === 'POST').length, postsAfterFirst);
  assert.equal(fake.calls.filter((entry) => entry.method === 'PUT').length, 0);
  for (const service of ['radarr', 'sonarr']) {
    assert.equal(fake.state[service].clients.length, 1, 'still one client per service');
    assert.deepEqual(
      [again.services[service].created, again.services[service].updated, again.services[service].enable],
      [false, false, true],
    );
  }
});

test('an existing disabled client is enabled in place, not duplicated', async (t) => {
  const root = seededRoot(t);
  const fake = fakeClients({
    clients: { radarr: [{ id: 3, name: 'qBittorrent', enable: false, implementation: 'QBittorrent', fields: [] }] },
  });

  const result = await provisionDownloadClients({
    root,
    ports: PORTS,
    downloadClient: PLAN,
    http: fake.http,
  });

  const radarrPosts = fake.calls.filter((entry) => entry.service === 'radarr' && entry.method === 'POST');
  assert.equal(radarrPosts.length, 0, 'the existing client is updated, not posted again');
  const put = fake.calls.find((entry) => entry.service === 'radarr' && entry.method === 'PUT');
  assert.equal(put.pathname, '/api/v3/downloadclient/3');
  assert.equal(put.body.enable, true);
  assert.equal(fake.state.radarr.clients.length, 1);
  assert.equal(fake.state.radarr.clients[0].enable, true);
  assert.deepEqual(
    [result.services.radarr.created, result.services.radarr.updated, result.services.radarr.id],
    [false, true, 3],
  );
});

test('a client kind outside the five is refused before any service is called', async (t) => {
  const root = seededRoot(t);
  const fake = fakeClients();

  await assert.rejects(
    provisionDownloadClients({
      root,
      ports: PORTS,
      downloadClient: { ...PLAN, kind: 'utorrent' },
      http: fake.http,
    }),
    (error) => {
      assert.ok(error instanceof WiringError);
      assert.equal(error.where, 'download client');
      assert.match(error.message, /is not one of qbittorrent, sabnzbd, nzbget, transmission, deluge/);
      return true;
    },
  );
  assert.equal(fake.calls.length, 0);
});

test('a refusal from either service is reported with its status and no credentials', async (t) => {
  const root = seededRoot(t);
  const fake = fakeClients({
    fail: ({ service, method, pathname }) =>
      service === 'sonarr' && method === 'POST' && pathname === '/api/v3/downloadclient'
        ? { status: 500, body: { message: 'database is locked' } }
        : null,
  });

  await assert.rejects(
    provisionDownloadClients({ root, ports: PORTS, downloadClient: PLAN, http: fake.http }),
    (error) => {
      assert.ok(error instanceof WiringError);
      assert.equal(error.where, 'sonarr download clients');
      assert.match(error.message, /answered 500/);
      assert.equal(error.status, 500);
      assert.equal(JSON.stringify(error).includes('a-secret'), false);
      return true;
    },
  );
});

test('an https URL with a path sets useSsl, the default port and urlBase', async (t) => {
  const root = seededRoot(t);
  const fake = fakeClients();

  await provisionDownloadClients({
    root,
    ports: PORTS,
    downloadClient: { ...PLAN, kind: 'transmission', url: 'https://client.local/qb/' },
    services: ['radarr'],
    http: fake.http,
  });

  const post = fake.calls.find((entry) => entry.method === 'POST');
  assert.equal(post.body.name, 'Transmission');
  const fields = fieldsOf(post.body);
  assert.equal(fields.host, 'client.local');
  assert.equal(fields.port, 443);
  assert.equal(fields.useSsl, true);
  assert.equal(fields.urlBase, '/qb');
});

test('a service that answers no client after the write is a refusal, not green', async (t) => {
  const root = seededRoot(t);
  const fake = fakeClients({ drop: 'qBittorrent' });

  await assert.rejects(
    provisionDownloadClients({ root, ports: PORTS, downloadClient: PLAN, http: fake.http }),
    (error) => {
      assert.ok(error instanceof WiringError);
      assert.equal(error.where, 'radarr download clients');
      assert.match(error.message, /has no client named qBittorrent/);
      return true;
    },
  );
});
