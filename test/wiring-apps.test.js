import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { dataDir, seedConfig } from '../app/services/layout.mjs';
import { WiringError, provisionProwlarrApps } from '../app/services/wiring.mjs';

/**
 * Prowlarr application provisioning is driven through an injected HTTP call and a scratch root.
 * No service runs, no socket opens, and the suite reads the exact bodies Prowlarr was handed.
 */

const PORTS = { radarr: 7878, sonarr: 8989, prowlarr: 9696 };
const KEYS = { radarr: 'radarr-key', sonarr: 'sonarr-key', prowlarr: 'prowlarr-key' };

/** A scratch root whose three services already have a config.xml with known keys. */
function seededRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'skipparr-wiring-apps-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  for (const [service, port] of Object.entries(PORTS)) {
    seedConfig({ dir: dataDir(root, service), port, apiKey: KEYS[service] });
  }

  return root;
}

/** A fake Prowlarr: holds an application list, answers the API, and records every call. */
function fakeProwlarr({ apps = [], fail = null, drop = null, key = KEYS.prowlarr } = {}) {
  const list = apps.map((app) => ({ ...app }));
  const calls = [];
  let nextId = Math.max(0, ...list.map((app) => Number(app.id) || 0)) + 1;

  const http = async (url, options = {}) => {
    const { method = 'GET', apiKey, body } = options;
    calls.push({ url, method, apiKey, body });

    if (fail) return fail({ url, method, body });
    if (apiKey !== key) return { status: 401, body: { message: 'Unauthorized' } };

    const { pathname } = new URL(url);

    if (pathname === '/api/v1/applications') {
      if (method === 'GET') return { status: 200, body: list.map((app) => ({ ...app })) };
      if (method === 'POST') {
        const made = { ...body, id: nextId++ };
        if (body?.name !== drop) list.push(made);
        return { status: 201, body: made };
      }
    }

    const match = pathname.match(/^\/api\/v1\/applications\/(\d+)$/);
    if (match && method === 'PUT') {
      const id = Number(match[1]);
      const index = list.findIndex((app) => app.id === id);
      const updated = { ...body, id };
      if (index >= 0) list[index] = updated;
      else list.push(updated);
      return { status: 200, body: updated };
    }

    return { status: 404, body: { message: 'Not Found' } };
  };

  return { http, calls, list };
}

/** The field value Prowlarr reads out of an application's fields array. */
function field(body, name) {
  return body.fields.find((entry) => entry.name === name)?.value;
}

test('provisioning posts Radarr and Sonarr with their config keys and fullSync', async (t) => {
  const root = seededRoot(t);
  const fake = fakeProwlarr();

  const result = await provisionProwlarrApps({ root, ports: PORTS, http: fake.http });

  const posts = fake.calls.filter((entry) => entry.method === 'POST');
  assert.equal(posts.length, 2, 'one POST per service');

  for (const post of posts) {
    assert.equal(post.url, 'http://127.0.0.1:9696/api/v1/applications');
    assert.equal(post.apiKey, KEYS.prowlarr, 'the key Prowlarr was handed is its own config key');
  }

  const radarr = posts.find((entry) => entry.body.name === 'Radarr').body;
  assert.equal(radarr.implementation, 'Radarr');
  assert.equal(radarr.implementationName, 'Radarr');
  assert.equal(radarr.configContract, 'RadarrSettings');
  assert.equal(radarr.syncLevel, 'fullSync');
  assert.equal(field(radarr, 'baseUrl'), 'http://127.0.0.1:7878');
  assert.equal(field(radarr, 'apiKey'), KEYS.radarr, 'the key comes from Radarr\'s own config.xml');
  assert.equal(field(radarr, 'prowlarrUrl'), 'http://127.0.0.1:9696');

  const sonarr = posts.find((entry) => entry.body.name === 'Sonarr').body;
  assert.equal(sonarr.implementation, 'Sonarr');
  assert.equal(sonarr.configContract, 'SonarrSettings');
  assert.equal(sonarr.syncLevel, 'fullSync');
  assert.equal(field(sonarr, 'baseUrl'), 'http://127.0.0.1:8989');
  assert.equal(field(sonarr, 'apiKey'), KEYS.sonarr, 'the key comes from Sonarr\'s own config.xml');

  const last = fake.calls.at(-1);
  assert.equal(last.method, 'GET', 'the list is read back after the posts');
  assert.equal(last.url, 'http://127.0.0.1:9696/api/v1/applications');

  assert.deepEqual(
    result.apps.map((app) => [app.service, app.name, app.created, app.updated, app.syncLevel]),
    [
      ['radarr', 'Radarr', true, false, 'fullSync'],
      ['sonarr', 'Sonarr', true, false, 'fullSync'],
    ],
  );
});

test('a re-run recognises the pair by name and creates no second pair', async (t) => {
  const root = seededRoot(t);
  const fake = fakeProwlarr();

  await provisionProwlarrApps({ root, ports: PORTS, http: fake.http });
  const postsAfterFirst = fake.calls.filter((entry) => entry.method === 'POST').length;

  const again = await provisionProwlarrApps({ root, ports: PORTS, http: fake.http });

  assert.equal(fake.calls.filter((entry) => entry.method === 'POST').length, postsAfterFirst);
  assert.equal(fake.calls.filter((entry) => entry.method === 'PUT').length, 0);
  assert.equal(fake.list.length, 2, 'still exactly one Radarr and one Sonarr');
  assert.deepEqual(
    again.apps.map((app) => [app.name, app.created, app.updated]),
    [
      ['Radarr', false, false],
      ['Sonarr', false, false],
    ],
  );
});

test('an existing application with another syncLevel is updated in place, not duplicated', async (t) => {
  const root = seededRoot(t);
  const fake = fakeProwlarr({
    apps: [
      { id: 7, name: 'Radarr', implementation: 'Radarr', syncLevel: 'addOnly', fields: [] },
      { id: 8, name: 'Sonarr', implementation: 'Sonarr', syncLevel: 'fullSync', fields: [] },
    ],
  });

  const result = await provisionProwlarrApps({ root, ports: PORTS, http: fake.http });

  const puts = fake.calls.filter((entry) => entry.method === 'PUT');
  assert.equal(puts.length, 1);
  assert.equal(puts[0].url, 'http://127.0.0.1:9696/api/v1/applications/7');
  assert.equal(puts[0].body.syncLevel, 'fullSync');
  assert.equal(fake.calls.filter((entry) => entry.method === 'POST').length, 0);
  assert.equal(fake.list.length, 2);
  assert.deepEqual(
    result.apps.map((app) => [app.name, app.created, app.updated, app.id]),
    [
      ['Radarr', false, true, 7],
      ['Sonarr', false, false, 8],
    ],
  );
});

test('the readback is the proof: an application Prowlarr dropped is a refusal naming it', async (t) => {
  const root = seededRoot(t);
  const fake = fakeProwlarr({ drop: 'Sonarr' });

  await assert.rejects(provisionProwlarrApps({ root, ports: PORTS, http: fake.http }), (error) => {
    assert.ok(error instanceof WiringError);
    assert.match(error.where, /Sonarr/);
    assert.match(error.message, /was not in the list after provisioning/);
    return true;
  });
});

test('a refusal from Prowlarr is reported with its status rather than swallowed', async (t) => {
  const root = seededRoot(t);
  const fake = fakeProwlarr({
    fail: () => ({ status: 500, body: { message: 'database is locked' } }),
  });

  await assert.rejects(provisionProwlarrApps({ root, ports: PORTS, http: fake.http }), (error) => {
    assert.ok(error instanceof WiringError);
    assert.equal(error.where, 'prowlarr applications');
    assert.match(error.message, /answered 500 \(database is locked\)/);
    assert.equal(error.status, 500);
    return true;
  });
});

test('a service with no config.xml key is refused before a second request is made', async (t) => {
  const root = seededRoot(t);
  rmSync(dataDir(root, 'radarr'), { recursive: true, force: true });
  const fake = fakeProwlarr();

  await assert.rejects(provisionProwlarrApps({ root, ports: PORTS, http: fake.http }), (error) => {
    assert.ok(error instanceof WiringError);
    assert.match(error.where, /radarr config\.xml/);
    assert.match(error.message, /is missing/);
    return true;
  });
  assert.equal(fake.calls.filter((entry) => entry.method === 'POST').length, 0);
});

/**
 * An install somebody else runs, in a scratch directory: its own config.xml and its own key.
 *
 * The environment this test hands the wiring layer points here and nowhere else, so no key on
 * the machine running the suite is ever read.
 */
function installedServices(t) {
  const base = mkdtempSync(join(tmpdir(), 'skipparr-wiring-attached-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));

  const keys = { Radarr: 'radarr-owner-key', Sonarr: 'sonarr-owner-key', Prowlarr: 'prowlarr-owner-key' };
  for (const [title, key] of Object.entries(keys)) {
    const dir = join(base, title);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'config.xml'),
      `<Config>\n  <BindAddress>127.0.0.1</BindAddress>\n  <Port>1</Port>\n  <ApiKey>${key}</ApiKey>\n</Config>\n`,
    );
  }

  const saved = { ProgramData: process.env.ProgramData, APPDATA: process.env.APPDATA };
  process.env.ProgramData = base;
  process.env.APPDATA = join(base, 'no-user-install');
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  return keys;
}

test('an attached service is wired with the key its own install wrote, never a key we seeded', async (t) => {
  // A root a 0.1.0 run left behind: three config.xml files this product wrote, with keys no
  // install of anyone else's ever read. Those are exactly the keys that answer 401.
  const root = seededRoot(t);
  const keys = installedServices(t);
  const fake = fakeProwlarr({ key: keys.Prowlarr });

  const result = await provisionProwlarrApps({
    root,
    ports: PORTS,
    attached: ['radarr', 'sonarr', 'prowlarr'],
    http: fake.http,
  });

  assert.equal(
    fake.calls.every((entry) => entry.apiKey === keys.Prowlarr),
    true,
    'Prowlarr is asked with the key its own config.xml holds',
  );
  const posts = fake.calls.filter((entry) => entry.method === 'POST');
  assert.equal(field(posts.find((entry) => entry.body.name === 'Radarr').body, 'apiKey'), keys.Radarr);
  assert.equal(field(posts.find((entry) => entry.body.name === 'Sonarr').body, 'apiKey'), keys.Sonarr);
  const used = [
    ...fake.calls.map((entry) => entry.apiKey),
    ...posts.map((entry) => field(entry.body, 'apiKey')),
  ];
  assert.equal(
    used.some((value) => Object.values(KEYS).includes(value)),
    false,
    'no key this product seeded under its own root ever reaches a service that did not write it',
  );  assert.deepEqual(
    result.apps.map((app) => app.name),
    ['Radarr', 'Sonarr'],
    'both applications were accepted and read back',
  );
});

test('an attached service whose install wrote no key is named before any request', async (t) => {
  const root = seededRoot(t);
  const keys = installedServices(t);
  rmSync(join(process.env.ProgramData, 'Prowlarr'), { recursive: true, force: true });
  const fake = fakeProwlarr({ key: keys.Prowlarr });

  await assert.rejects(
    provisionProwlarrApps({ root, ports: PORTS, attached: ['radarr', 'sonarr', 'prowlarr'], http: fake.http }),
    (error) => {
      assert.ok(error instanceof WiringError);
      assert.match(error.message, /is required because Prowlarr is already running/);
      assert.match(error.message, /start Prowlarr once from its own install/);
      assert.equal(fake.calls.length, 0, 'no request is made without a key to send');

      return true;
    },
  );
});
