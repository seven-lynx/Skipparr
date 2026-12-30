import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { dataDir, seedConfig } from '../app/services/layout.mjs';
import { DOWNLOAD_CLIENTS, PROVISION_ORDER, WiringError, provisionFromPlan } from '../app/services/wiring.mjs';

/**
 * The plan the wizard answers, executed against three fake services and a scratch root.
 *
 * No service runs and no socket opens: the HTTP call is handed in, so the suite reads the order
 * the calls were made in, the rows a refusal turns into, and the fact that a second run adds
 * nothing. The credentials are the point of one of these tests - they reach the two services'
 * own APIs and are in nothing else this module answers with.
 */

const MAIN = readFileSync(new URL('../app/main.mjs', import.meta.url), 'utf8');
const PORTS = { radarr: 7878, sonarr: 8989, prowlarr: 9696 };
const KEYS = { radarr: 'radarr-key', sonarr: 'sonarr-key', prowlarr: 'prowlarr-key' };
const MEDIA_ROOT = 'D:\\Media';

/** Exactly what `provisioningPlan` returns for three answers, password and all. */
const PLAN = {
  mediaRoot: MEDIA_ROOT,
  downloadClient: {
    kind: 'qbittorrent',
    url: 'http://127.0.0.1:8080',
    username: 'seito',
    password: 'a-secret',
  },
  services: ['radarr', 'sonarr'],
  steps: ['prowlarrApps', 'rootFolders', 'qualityProfiles', 'downloadClients'],
};

/** A scratch root whose three services already have config.xml files with known keys. */
function seededRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'skipparr-wiring-plan-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  for (const [service, port] of Object.entries(PORTS)) {
    seedConfig({ dir: dataDir(root, service), port, apiKey: KEYS[service] });
  }

  return root;
}

/** The fields a service's schema endpoint advertises for each download client contract. */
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
    ],
    tags: [],
    presets: [],
  }));
}

/** One fake Prowlarr, Radarr and Sonarr, every call recorded with the service it went to. */
function fakeServices({ fail = null } = {}) {
  const state = {
    prowlarr: { applications: [] },
    radarr: { rootFolders: [], profiles: [], clients: [] },
    sonarr: { rootFolders: [], profiles: [], clients: [] },
  };
  const calls = [];
  let nextId = 40;

  const http = async (url, options = {}) => {
    const { method = 'GET', apiKey, body } = options;
    const { hostname, port, pathname } = new URL(url);
    const byPort = { [PORTS.prowlarr]: 'prowlarr', [PORTS.radarr]: 'radarr', [PORTS.sonarr]: 'sonarr' };
    const service = byPort[Number(port)] ?? '';
    calls.push({ service, hostname, port: Number(port), method, pathname, apiKey, body });

    if (fail) {
      const answer = fail({ service, method, pathname, apiKey, body });
      if (answer) return answer;
    }
    if (service === '' || hostname !== '127.0.0.1') return { status: 404, body: { message: 'Not Found' } };
    if (apiKey !== KEYS[service]) return { status: 401, body: { message: 'Unauthorized' } };

    if (service === 'prowlarr') {
      if (pathname === '/api/v1/applications' && method === 'GET') {
        return { status: 200, body: state.prowlarr.applications.map((entry) => ({ ...entry })) };
      }
      if (pathname === '/api/v1/applications' && method === 'POST') {
        const made = { id: nextId++, ...body };
        state.prowlarr.applications.push(made);

        return { status: 201, body: made };
      }

      return { status: 404, body: { message: 'Not Found' } };
    }

    const held = state[service];
    const lists = {
      '/api/v3/rootfolder': 'rootFolders',
      '/api/v3/qualityprofile': 'profiles',
      '/api/v3/downloadclient': 'clients',
    };
    const list = lists[pathname];

    if (list !== undefined && method === 'GET') {
      return { status: 200, body: held[list].map((entry) => ({ ...entry })) };
    }
    if (list !== undefined && method === 'POST') {
      const made = { id: nextId++, ...body };
      held[list].push(made);

      return { status: 201, body: made };
    }
    if (pathname === '/api/v3/qualityprofile/schema' && method === 'GET') {
      return {
        status: 200,
        body: { id: 0, name: 'Any', upgradeAllowed: true, cutoff: 1, items: [], minFormatScore: 0 },
      };
    }
    if (pathname === '/api/v3/downloadclient/schema' && method === 'GET') {
      return { status: 200, body: schemaFor(service) };
    }

    return { status: 404, body: { message: 'Not Found' } };
  };

  return { http, calls, state };
}

/** The row for one step, so an assertion names the piece it is about. */
function rowsOf(wired) {
  return Object.fromEntries(wired.rows.map((row) => [row.step, row]));
}

test('the plan runs in dependency order, whatever order the questions were answered in', async (t) => {
  const root = seededRoot(t);
  const fake = fakeServices();

  const wired = await provisionFromPlan({ root, ports: PORTS, plan: PLAN, http: fake.http });

  assert.deepEqual(wired.rows.map((row) => row.step), [...PROVISION_ORDER], 'one row per promised piece, in order');
  assert.equal(wired.ok, true);

  const first = (predicate) => fake.calls.findIndex(predicate);
  const prowlarrPost = first((call) => call.service === 'prowlarr' && call.method === 'POST');
  const rootPost = first(
    (call) => call.service === 'radarr' && call.pathname === '/api/v3/rootfolder' && call.method === 'POST',
  );
  const profilePost = first(
    (call) => call.service === 'radarr' && call.pathname === '/api/v3/qualityprofile' && call.method === 'POST',
  );
  const clientPost = first(
    (call) => call.service === 'radarr' && call.pathname === '/api/v3/downloadclient' && call.method === 'POST',
  );

  assert.ok(prowlarrPost >= 0, "Prowlarr's applications are the first write");
  assert.ok(rootPost > prowlarrPost, 'the root folder comes after them');
  assert.ok(profilePost > rootPost, 'the profile after the root it belongs beside');
  assert.ok(clientPost > profilePost, 'and the client, with its credential, last');

  for (const [service, port] of Object.entries(PORTS)) {
    const asked = fake.calls.filter((call) => call.service === service);
    assert.ok(asked.length > 0, `${service} was asked`);
    assert.ok(
      asked.every((call) => call.hostname === '127.0.0.1' && call.port === port),
      `${service} was asked on the port the launch allocated, and nowhere else`,
    );
  }
});

test('a call that refuses is a row, and the pieces behind it still land', async (t) => {
  const root = seededRoot(t);
  const fake = fakeServices({
    fail: ({ service, method, pathname }) =>
      service === 'prowlarr' && method === 'POST' && pathname === '/api/v1/applications'
        ? { status: 500, body: { message: 'no such implementation' } }
        : null,
  });

  const wired = await provisionFromPlan({ root, ports: PORTS, plan: PLAN, http: fake.http });
  const rows = rowsOf(wired);

  assert.equal(wired.ok, false);
  assert.equal(rows.prowlarrApps.ok, false, 'the refusal is the row, not an exception');
  assert.match(rows.prowlarrApps.problem, /answered 500 \(no such implementation\)/);
  for (const step of ['rootFolders', 'qualityProfiles', 'downloadClients']) {
    assert.equal(rows[step].ok, true, `${step} still ran`);
  }

  assert.equal(fake.state.radarr.rootFolders.length, 1, 'and the services still hold what landed');
  assert.equal(fake.state.radarr.clients.length, 1);
});

test('a download client that refuses leaves the folder and the profile standing', async (t) => {
  const root = seededRoot(t);
  const fake = fakeServices({
    fail: ({ service, method, pathname }) =>
      service === 'sonarr' && method === 'POST' && pathname === '/api/v3/downloadclient'
        ? { status: 400, body: { message: 'Unable to connect to qBittorrent' } }
        : null,
  });

  const wired = await provisionFromPlan({ root, ports: PORTS, plan: PLAN, http: fake.http });
  const rows = rowsOf(wired);

  assert.equal(rows.downloadClients.ok, false);
  assert.match(rows.downloadClients.problem, /sonarr download clients answered 400/);
  assert.doesNotMatch(rows.downloadClients.problem, /qBittorrent/, 'a credential-carrying call quotes no body back');
  assert.deepEqual(
    wired.rows.filter((row) => row.ok).map((row) => row.step),
    ['prowlarrApps', 'rootFolders', 'qualityProfiles'],
    'the half-built chain is still named piece by piece',
  );
  assert.equal(fake.state.sonarr.rootFolders.length, 1, 'Sonarr holds its root folder even so');
});

test('a second run adds nothing: the same application, folder, profile and client are accepted', async (t) => {
  const root = seededRoot(t);
  const fake = fakeServices();

  const first = await provisionFromPlan({ root, ports: PORTS, plan: PLAN, http: fake.http });
  const posts = fake.calls.filter((call) => call.method === 'POST').length;
  const second = await provisionFromPlan({ root, ports: PORTS, plan: PLAN, http: fake.http });

  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(fake.calls.filter((call) => call.method === 'POST').length, posts, 'no second write of anything');
  assert.equal(fake.calls.filter((call) => call.method === 'PUT').length, 0);
  assert.equal(fake.state.prowlarr.applications.length, 2, 'Radarr and Sonarr, once each');
  for (const service of ['radarr', 'sonarr']) {
    assert.equal(fake.state[service].rootFolders.length, 1);
    assert.equal(fake.state[service].profiles.length, 1);
    assert.equal(fake.state[service].clients.length, 1);
  }
});

test("the client's credentials reach the two services' APIs and come back nowhere", async (t) => {
  const root = seededRoot(t);
  const fake = fakeServices();

  const wired = await provisionFromPlan({ root, ports: PORTS, plan: PLAN, http: fake.http });

  const posts = fake.calls.filter((call) => call.method === 'POST' && call.pathname === '/api/v3/downloadclient');
  assert.equal(posts.length, 2, 'one client written per service');
  for (const post of posts) {
    const fields = Object.fromEntries(post.body.fields.map((field) => [field.name, field.value]));
    assert.equal(fields.password, 'a-secret', "the password reaches that service's own API");
    assert.equal(fields.username, 'seito');
  }

  const answered = JSON.stringify(wired);
  assert.equal(answered.includes('a-secret'), false, 'and no row echoes it back');
  assert.equal(answered.includes('seito'), false, 'not even the username');
});

test('main hands the plan it was answered to the wiring, and writes no state of its own', () => {
  assert.match(MAIN, /provisionFromPlan\(\{ root: ROOT, ports: launched\?\.ports, plan, attached: attachedServices\(launched\) \}\)/);
  assert.match(MAIN, /function attachedServices\(launched\)/, 'the launch says which services it adopted');
  assert.match(MAIN, /launched\.services\.filter\(\(row\) => row\.attach === true\)/, 'from the rows boot answered');
  assert.match(MAIN, /runWizard\(\{ root: ROOT, answers \}\)/, 'the plan is the one the state machine answered with');
  assert.match(MAIN, /launched\?\.ports/, "and the ports are the launch's, not the defaults");
  assert.match(MAIN, /wiring \$\{row\.step\}: \$\{row\.problem\}/, 'a refused row is named, not swallowed');
  assert.doesNotMatch(MAIN, /writeState|appendFile/, 'main writes no fact: the state machine owns that file');
});

test('a plan this product cannot run is refused before any service is asked', async (t) => {
  const root = seededRoot(t);
  const fake = fakeServices();

  await assert.rejects(
    provisionFromPlan({ root, ports: PORTS, plan: { mediaRoot: MEDIA_ROOT }, http: fake.http }),
    (error) => {
      assert.ok(error instanceof WiringError);
      assert.match(error.message, /no download client/);
      return true;
    },
  );
  await assert.rejects(
    provisionFromPlan({ root, ports: PORTS, plan: { ...PLAN, steps: ['indexers'] }, http: fake.http }),
    /names a step this product cannot run/,
  );
  await assert.rejects(
    provisionFromPlan({ root, ports: PORTS, plan: { ...PLAN, mediaRoot: '' }, http: fake.http }),
    /no media root/,
  );
  await assert.rejects(provisionFromPlan({ ports: PORTS, plan: PLAN, http: fake.http }), /was given no root/);
  await assert.rejects(provisionFromPlan({ root, ports: PORTS, http: fake.http }), /no provisioning plan/);
  assert.equal(fake.calls.length, 0, 'not one call was made for a plan that cannot run');
});
