import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { dataDir, seedConfig } from '../app/services/layout.mjs';
import {
  FLARESOLVERR_PROXY,
  WiringError,
  provisionFlaresolverrProxy,
  removeFlaresolverrProxy,
  syncFlaresolverrProxy,
} from '../app/services/wiring.mjs';

/**
 * The Prowlarr FlareSolverr indexer proxy runs against a fake Prowlarr and a scratch root.
 *
 * No socket opens: the fake holds the proxy list, answers the schema endpoint and records every
 * call with the key it carried. The tests prove enabling adds one proxy at the running port,
 * disabling removes only that proxy, and a Prowlarr that is not ready is reported instead of
 * thrown.
 */

const PORTS = { radarr: 7878, sonarr: 8989, prowlarr: 9696 };
const PROWLARR_KEY = 'prowlarr-key';

function seededRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'skipparr-wiring-proxy-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  seedConfig({ dir: dataDir(root, 'prowlarr'), port: PORTS.prowlarr, apiKey: PROWLARR_KEY });

  return root;
}

/** The schema prototype Prowlarr advertises for the FlareSolverr indexer proxy. */
function schema() {
  return [
    {
      id: 0,
      name: '',
      fields: [
        { name: 'host', value: 'http://localhost:8191/' },
        { name: 'requestTimeout', value: 60 },
      ],
      implementationName: 'FlareSolverr',
      implementation: 'FlareSolverr',
      configContract: 'FlareSolverrSettings',
      infoLink: 'https://wiki.servarr.com/prowlarr/settings#flare-solverr',
      message: null,
      tags: [],
      presets: [],
    },
  ];
}

function fakeProwlarr({ proxies = [] } = {}) {
  const state = { proxies: proxies.map((proxy) => ({ ...proxy, fields: (proxy.fields ?? []).map((field) => ({ ...field })) })) };
  const calls = [];
  let nextId = 700;

  const http = async (url, options = {}) => {
    const { method = 'GET', apiKey, body } = options;
    const { hostname, port, pathname } = new URL(url);
    calls.push({ hostname, port: Number(port), pathname, method, apiKey, body });

    if (hostname !== '127.0.0.1' || Number(port) !== PORTS.prowlarr) {
      return { status: 404, body: { message: 'Not Found' } };
    }
    if (pathname.startsWith('/api/v1/') && apiKey !== PROWLARR_KEY) {
      return { status: 401, body: { message: 'Unauthorized' } };
    }

    if (pathname === '/api/v1/indexerproxy' && method === 'GET') {
      return { status: 200, body: state.proxies.map((proxy) => ({ ...proxy, fields: proxy.fields.map((field) => ({ ...field })) })) };
    }
    if (pathname === '/api/v1/indexerproxy/schema' && method === 'GET') {
      return { status: 200, body: schema() };
    }
    if (pathname === '/api/v1/indexerproxy' && method === 'POST') {
      const made = { id: nextId++, ...body };
      state.proxies.push(made);
      return { status: 201, body: made };
    }

    const match = pathname.match(/^\/api\/v1\/indexerproxy\/(\d+)$/);
    if (match && method === 'PUT') {
      const id = Number(match[1]);
      const updated = { ...body, id };
      const index = state.proxies.findIndex((proxy) => proxy.id === id);
      if (index >= 0) state.proxies[index] = updated;
      else state.proxies.push(updated);
      return { status: 200, body: updated };
    }
    if (match && method === 'DELETE') {
      const id = Number(match[1]);
      state.proxies = state.proxies.filter((proxy) => proxy.id !== id);
      return { status: 200, body: null };
    }

    return { status: 404, body: { message: 'Not Found' } };
  };

  return { http, calls, state };
}

test('enabling registers one FlareSolverr proxy pointing at the running port', async (t) => {
  const root = seededRoot(t);
  const fake = fakeProwlarr();

  const result = await provisionFlaresolverrProxy({
    root,
    ports: PORTS,
    port: 8191,
    http: fake.http,
  });

  assert.equal(result.name, FLARESOLVERR_PROXY);
  assert.equal(result.host, 'http://127.0.0.1:8191/');
  assert.equal(result.created, true);
  assert.equal(result.updated, false);
  assert.equal(fake.state.proxies.length, 1);

  const [proxy] = fake.state.proxies;
  assert.equal(proxy.name, 'FlareSolverr');
  assert.equal(proxy.implementation, 'FlareSolverr');
  assert.equal(proxy.configContract, 'FlareSolverrSettings');
  assert.equal(proxy.fields.find((field) => field.name === 'host').value, 'http://127.0.0.1:8191/');
  assert.equal(proxy.fields.find((field) => field.name === 'requestTimeout').value, 60);
  assert.equal(fake.calls.every((call) => call.apiKey === PROWLARR_KEY), true, 'every call carries Prowlarr key');
  assert.equal(fake.calls.every((call) => call.hostname === '127.0.0.1'), true, 'loopback only');

  const again = await provisionFlaresolverrProxy({ root, ports: PORTS, port: 8191, http: fake.http });
  assert.equal(again.created, false);
  assert.equal(again.updated, false);
  assert.equal(fake.state.proxies.length, 1, 'a re-run does not add a second proxy');
});

test('an existing proxy with a stale port is updated in place, not duplicated', async (t) => {
  const root = seededRoot(t);
  const fake = fakeProwlarr({
    proxies: [
      {
        id: 42,
        name: 'FlareSolverr',
        implementation: 'FlareSolverr',
        configContract: 'FlareSolverrSettings',
        fields: [
          { name: 'host', value: 'http://127.0.0.1:9000/' },
          { name: 'requestTimeout', value: 60 },
        ],
        tags: [],
      },
    ],
  });

  const result = await provisionFlaresolverrProxy({ root, ports: PORTS, port: 8191, http: fake.http });

  assert.equal(result.created, false);
  assert.equal(result.updated, true);
  assert.equal(result.id, 42);
  assert.equal(fake.state.proxies.length, 1);
  assert.equal(
    fake.state.proxies[0].fields.find((field) => field.name === 'host').value,
    'http://127.0.0.1:8191/',
  );
  assert.equal(fake.calls.some((call) => call.method === 'POST'), false, 'nothing new was posted');
});

test('disabling removes the FlareSolverr proxy and keeps every other proxy', async (t) => {
  const root = seededRoot(t);
  const fake = fakeProwlarr({
    proxies: [
      { id: 1, name: 'FlareSolverr', implementation: 'FlareSolverr', configContract: 'FlareSolverrSettings', fields: [], tags: [] },
      { id: 2, name: 'Other proxy', implementation: 'Other', configContract: 'OtherSettings', fields: [], tags: [] },
    ],
  });

  const result = await removeFlaresolverrProxy({ root, ports: PORTS, http: fake.http });

  assert.equal(result.removed, 1);
  assert.deepEqual(result.ids, [1]);
  assert.deepEqual(fake.state.proxies.map((proxy) => proxy.id), [2], 'only the FlareSolverr proxy went');

  const again = await removeFlaresolverrProxy({ root, ports: PORTS, http: fake.http });
  assert.equal(again.removed, 0, 'removal is idempotent');
});

test('sync adds when enabled and removes when disabled, using the same fake', async (t) => {
  const root = seededRoot(t);
  const fake = fakeProwlarr();

  const on = await syncFlaresolverrProxy({ enabled: true, root, ports: PORTS, port: 8191, http: fake.http });
  assert.equal(on.ok, true);
  assert.equal(on.action, 'add');
  assert.equal(fake.state.proxies.length, 1);

  const off = await syncFlaresolverrProxy({ enabled: false, root, ports: PORTS, http: fake.http });
  assert.equal(off.ok, true);
  assert.equal(off.action, 'remove');
  assert.equal(off.removed, 1);
  assert.equal(fake.state.proxies.length, 0);
});

test('a Prowlarr that is not ready is reported, not thrown, for add and remove', async (t) => {
  const root = seededRoot(t);
  const refusing = async () => {
    throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:9696'), { code: 'ECONNREFUSED' });
  };

  const on = await syncFlaresolverrProxy({ enabled: true, root, ports: PORTS, port: 8191, http: refusing });
  assert.equal(on.ok, false);
  assert.equal(on.action, 'add');
  assert.match(on.problem, /^prowlarr indexer proxies could not be reached \(ECONNREFUSED\)$/);

  const off = await syncFlaresolverrProxy({ enabled: false, root, ports: PORTS, http: refusing });
  assert.equal(off.ok, false);
  assert.equal(off.action, 'remove');
  assert.match(off.problem, /ECONNREFUSED/);
});

test('a schema with no FlareSolverr contract is a refusal rather than an invented proxy', async (t) => {
  const root = seededRoot(t);
  const http = async (url) => {
    const { pathname } = new URL(url);
    if (pathname === '/api/v1/indexerproxy') return { status: 200, body: [] };
    if (pathname === '/api/v1/indexerproxy/schema') return { status: 200, body: [] };
    return { status: 404, body: { message: 'Not Found' } };
  };

  await assert.rejects(
    provisionFlaresolverrProxy({ root, ports: PORTS, port: 8191, http }),
    (error) => {
      assert.ok(error instanceof WiringError);
      assert.match(error.message, /prowlarr indexer proxy schema has no FlareSolverr \(FlareSolverrSettings\) contract/);
      return true;
    },
  );
});
