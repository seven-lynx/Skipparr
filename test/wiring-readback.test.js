import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { dataDir, seedConfig } from '../app/services/layout.mjs';
import { WiringError, readWiringBack } from '../app/services/wiring.mjs';
import { escapeText, factMarkup, wiringMarkup } from '../app/renderer/wiring.js';

/**
 * The wiring readback is driven against three fake services and a scratch root: Prowlarr holds
 * the applications and Radarr and Sonarr hold their root folders, quality profiles and download
 * clients. The screen renders the returned facts with no DOM, so the suite proves both the
 * verdict and the markup without opening a socket or a window.
 */

const PORTS = { radarr: 7878, sonarr: 8989, prowlarr: 9696 };
const KEYS = { radarr: 'radarr-key', sonarr: 'sonarr-key', prowlarr: 'prowlarr-key' };
const MEDIA_ROOT = 'D:\\Media';

const FULL = {
  applications: [
    { id: 1, name: 'Radarr', implementation: 'Radarr', syncLevel: 'fullSync' },
    { id: 2, name: 'Sonarr', implementation: 'Sonarr', syncLevel: 'fullSync' },
  ],
  rootFolders: [{ id: 1, path: MEDIA_ROOT }],
  qualityProfiles: [{ id: 1, name: 'Skipparr' }],
  downloadClients: [{ id: 1, name: 'qBittorrent', implementation: 'QBittorrent', enable: true }],
};

/** A scratch root whose services already have config.xml files with known keys. */
function seededRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'skipparr-wiring-readback-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  for (const [service, port] of Object.entries(PORTS)) {
    seedConfig({ dir: dataDir(root, service), port, apiKey: KEYS[service] });
  }

  return root;
}

/** One fake Prowlarr/Radarr/Sonarr world, with any list overridable or any call made to fail. */
function fakeReadback({ applications, radarr = {}, sonarr = {}, fail = null } = {}) {
  const state = {
    prowlarr: { applications: applications ?? FULL.applications },
    radarr: {
      rootFolders: radarr.rootFolders ?? FULL.rootFolders,
      qualityProfiles: radarr.qualityProfiles ?? FULL.qualityProfiles,
      downloadClients: radarr.downloadClients ?? FULL.downloadClients,
    },
    sonarr: {
      rootFolders: sonarr.rootFolders ?? FULL.rootFolders,
      qualityProfiles: sonarr.qualityProfiles ?? FULL.qualityProfiles,
      downloadClients: sonarr.downloadClients ?? FULL.downloadClients,
    },
  };
  const calls = [];

  const http = async (url, options = {}) => {
    const { method = 'GET', apiKey } = options;
    const { hostname, port, pathname } = new URL(url);
    const service =
      Number(port) === PORTS.prowlarr
        ? 'prowlarr'
        : Number(port) === PORTS.radarr
          ? 'radarr'
          : Number(port) === PORTS.sonarr
            ? 'sonarr'
            : '';
    calls.push({ service, hostname, url, method, pathname, apiKey });

    if (fail) {
      const answer = fail({ service, hostname, method, pathname, apiKey });
      if (answer) return answer;
    }
    if (service === '' || hostname !== '127.0.0.1') return { status: 404, body: { message: 'Not Found' } };
    if (apiKey !== KEYS[service]) return { status: 401, body: { message: 'Unauthorized' } };

    if (service === 'prowlarr') {
      if (pathname === '/api/v1/applications' && method === 'GET') {
        return { status: 200, body: state.prowlarr.applications.map((entry) => ({ ...entry })) };
      }
      return { status: 404, body: { message: 'Not Found' } };
    }

    const routes = {
      '/api/v3/rootfolder': 'rootFolders',
      '/api/v3/qualityprofile': 'qualityProfiles',
      '/api/v3/downloadclient': 'downloadClients',
    };
    const key = routes[pathname];
    if (key !== undefined && method === 'GET') {
      return { status: 200, body: state[service][key].map((entry) => ({ ...entry })) };
    }

    return { status: 404, body: { message: 'Not Found' } };
  };

  return { http, calls, state };
}

/** Facts keyed by id, so one assertion names the fact it is about. */
function byId(back) {
  return Object.fromEntries(back.facts.map((fact) => [fact.id, fact]));
}

test('the readback asks all three services and names all four facts present', async (t) => {
  const root = seededRoot(t);
  const fake = fakeReadback();

  const back = await readWiringBack({
    root,
    ports: PORTS,
    http: fake.http,
    mediaRoot: MEDIA_ROOT,
    clientKind: 'qbittorrent',
  });

  assert.deepEqual(
    back.facts.map((fact) => fact.id),
    ['prowlarrApps', 'rootFolders', 'qualityProfiles', 'downloadClients'],
  );
  for (const fact of back.facts) {
    assert.equal(fact.present, true, `${fact.id} is present`);
    assert.equal(fact.status, 'present', `${fact.id} is marked present`);
    assert.deepEqual(fact.missing, [], `${fact.id} names nothing missing`);
    assert.equal(typeof fact.title, 'string');
    assert.equal(typeof fact.promise, 'string');
  }
  assert.match(byId(back).prowlarrApps.promise, /fullSync/);

  const expected = [
    'prowlarr:/api/v1/applications',
    'radarr:/api/v3/rootfolder',
    'radarr:/api/v3/qualityprofile',
    'radarr:/api/v3/downloadclient',
    'sonarr:/api/v3/rootfolder',
    'sonarr:/api/v3/qualityprofile',
    'sonarr:/api/v3/downloadclient',
  ];
  assert.deepEqual(
    new Set(fake.calls.map((call) => `${call.service}:${call.pathname}`)),
    new Set(expected),
    'Prowlarr once, and each service for its three lists',
  );
  assert.equal(fake.calls.length, expected.length);
  for (const call of fake.calls) {
    assert.equal(call.apiKey, KEYS[call.service], `${call.service} was read with its own config key`);
    assert.equal(call.hostname, '127.0.0.1', 'every read stays on loopback');
  }
});

test('a half-finished first run names each missing piece as outstanding, not green', async (t) => {
  const root = seededRoot(t);
  const fake = fakeReadback({
    applications: [{ id: 1, name: 'Radarr', implementation: 'Radarr', syncLevel: 'fullSync' }],
    radarr: {
      rootFolders: [],
      downloadClients: [{ id: 1, name: 'qBittorrent', implementation: 'QBittorrent', enable: false }],
    },
    sonarr: { qualityProfiles: [] },
  });

  const back = await readWiringBack({
    root,
    ports: PORTS,
    http: fake.http,
    mediaRoot: MEDIA_ROOT,
    clientKind: 'qbittorrent',
  });
  const facts = byId(back);

  for (const fact of back.facts) {
    assert.equal(fact.present, false, `${fact.id} is not green`);
    assert.equal(fact.status, 'outstanding', `${fact.id} reads outstanding`);
    assert.ok(fact.missing.length > 0, `${fact.id} names its missing piece`);
  }

  assert.equal(facts.prowlarrApps.missing.length, 1);
  assert.match(facts.prowlarrApps.missing[0], /Sonarr/);
  assert.equal(facts.prowlarrApps.missing.some((line) => /Radarr/.test(line)), false);

  assert.equal(facts.rootFolders.missing.length, 1);
  assert.match(facts.rootFolders.missing[0], /radarr/);
  assert.ok(facts.rootFolders.missing[0].includes('no root folder at'), 'names the media root it lacks');
  assert.ok(facts.rootFolders.missing[0].includes(MEDIA_ROOT));

  assert.equal(facts.qualityProfiles.missing.length, 1);
  assert.match(facts.qualityProfiles.missing[0], /sonarr/);
  assert.match(facts.qualityProfiles.missing[0], /no profile named Skipparr/);

  assert.equal(facts.downloadClients.missing.length, 1);
  assert.match(facts.downloadClients.missing[0], /radarr/);
  assert.match(facts.downloadClients.missing[0], /no enabled download client/);
});

test('a wrong syncLevel and a wrong enabled client kind are named, not passed', async (t) => {
  const root = seededRoot(t);
  const fake = fakeReadback({
    applications: [
      { id: 1, name: 'Radarr', implementation: 'Radarr', syncLevel: 'fullSync' },
      { id: 2, name: 'Sonarr', implementation: 'Sonarr', syncLevel: 'addOnly' },
    ],
    radarr: {
      downloadClients: [{ id: 1, name: 'Transmission', implementation: 'Transmission', enable: true }],
    },
  });

  const back = await readWiringBack({
    root,
    ports: PORTS,
    http: fake.http,
    mediaRoot: MEDIA_ROOT,
    clientKind: 'qbittorrent',
  });
  const facts = byId(back);

  assert.equal(facts.prowlarrApps.status, 'outstanding');
  assert.match(facts.prowlarrApps.missing[0], /Sonarr/);
  assert.match(facts.prowlarrApps.missing[0], /addOnly/);

  assert.equal(facts.downloadClients.status, 'outstanding');
  assert.equal(facts.downloadClients.missing.length, 1);
  assert.match(facts.downloadClients.missing[0], /radarr/);
  assert.match(facts.downloadClients.missing[0], /no enabled qBittorrent client/);
});

test('an unreachable service is named outstanding with its reason, not thrown from the screen', async (t) => {
  const root = seededRoot(t);
  const fake = fakeReadback({
    fail: ({ service }) => {
      if (service !== 'sonarr') return null;
      const error = new Error('connect ECONNREFUSED 127.0.0.1:8989');
      error.code = 'ECONNREFUSED';
      throw error;
    },
  });

  const back = await readWiringBack({
    root,
    ports: PORTS,
    http: fake.http,
    mediaRoot: MEDIA_ROOT,
    clientKind: 'qbittorrent',
  });
  const facts = byId(back);

  assert.equal(facts.prowlarrApps.present, true, 'Prowlarr still answers, so that fact stays present');
  for (const id of ['rootFolders', 'qualityProfiles', 'downloadClients']) {
    assert.equal(facts[id].status, 'outstanding', `${id} is outstanding`);
    assert.equal(facts[id].missing.length, 1, `${id} names the one service that did not answer`);
    assert.match(facts[id].missing[0], /sonarr/);
    assert.match(facts[id].missing[0], /could not be reached \(ECONNREFUSED\)/);
  }
});

test('a missing config.xml key is reported as that service outstanding, not a crash', async (t) => {
  const root = seededRoot(t);
  rmSync(dataDir(root, 'radarr'), { recursive: true, force: true });
  const fake = fakeReadback();

  const back = await readWiringBack({
    root,
    ports: PORTS,
    http: fake.http,
    mediaRoot: MEDIA_ROOT,
    clientKind: 'qbittorrent',
  });
  const facts = byId(back);

  assert.equal(facts.rootFolders.status, 'outstanding');
  assert.match(facts.rootFolders.missing[0], /radarr/);
  assert.match(facts.rootFolders.missing[0], /config\.xml/);
  assert.equal(fake.calls.some((call) => call.service === 'radarr'), false, 'no request was made without a key');
});

test('an unknown expected client kind or empty root is refused before reading', async (t) => {
  const root = seededRoot(t);
  const fake = fakeReadback();

  await assert.rejects(
    readWiringBack({ root, ports: PORTS, http: fake.http, clientKind: 'utorrent' }),
    (error) => {
      assert.ok(error instanceof WiringError);
      assert.match(error.message, /unknown download client kind/);
      return true;
    },
  );
  await assert.rejects(readWiringBack({ root: '', ports: PORTS, http: fake.http }), /was given no root/);
  assert.equal(fake.calls.length, 0);
});

test('the screen renders each fact with its status, and outstanding facts name the missing piece', () => {
  const present = {
    id: 'prowlarrApps',
    title: 'Prowlarr applications',
    promise: 'Radarr and Sonarr are Prowlarr apps with fullSync',
    present: true,
    status: 'present',
    missing: [],
  };
  const outstanding = {
    id: 'rootFolders',
    title: 'Root folders',
    promise: 'Radarr and Sonarr each hold the media root as a root folder',
    present: false,
    status: 'outstanding',
    missing: ['radarr (no root folder at D:\\Media)'],
  };

  const markup = wiringMarkup([present, outstanding]);

  assert.match(markup, /^<section class="wiring" data-wiring>/);
  assert.match(markup, /<article class="wiring-fact present" data-fact="prowlarrApps" data-status="present">/);
  assert.match(markup, /<article class="wiring-fact outstanding" data-fact="rootFolders" data-status="outstanding">/);
  assert.equal((markup.match(/<article /g) ?? []).length, 2);

  const rootRow = markup.slice(markup.indexOf('data-fact="rootFolders"'));
  assert.match(rootRow, /<p class="wiring-status">outstanding<\/p>/);
  assert.match(rootRow, /<ul class="wiring-missing">/);
  assert.ok(rootRow.includes('<li>radarr (no root folder at D:\\Media)</li>'), 'the missing piece is named');
  assert.doesNotMatch(rootRow, /wiring-fact present/, 'an outstanding fact is never drawn green');

  const notPresent = factMarkup({ ...present, present: false });
  assert.match(notPresent, /class="wiring-fact outstanding"/, 'present: false cannot render green');
  assert.match(factMarkup({ ...present, status: 'outstanding' }), /class="wiring-fact outstanding"/);
});

test('a service string cannot break out of the markup it is rendered in', () => {
  assert.equal(escapeText('<img src=x onerror=1>&"'), '&lt;img src=x onerror=1&gt;&amp;&quot;');

  const markup = wiringMarkup([
    {
      id: 'x" onmouseover="1',
      title: '<script>alert(1)</script>',
      promise: '<b>promise</b>',
      present: false,
      status: 'outstanding',
      missing: ['<img src=x onerror=1>&"'],
    },
  ]);

  assert.doesNotMatch(markup, /<\/?script\b/i);
  assert.doesNotMatch(markup, /<\/?img\b/i);
  assert.ok(markup.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(markup.includes('&lt;img src=x onerror=1&gt;&amp;&quot;'));
  assert.ok(markup.includes('data-fact="x&quot; onmouseover=&quot;1"'), 'the attribute value is escaped');
  assert.throws(() => wiringMarkup(null), /needs the facts read back/);
  assert.throws(() => factMarkup(null), /needs a fact to render/);
});

test('the markup check reads the tag in any case, because the escape preserves what it read', () => {
  // `escapeText` maps `&<>"` and leaves the case alone, so a renderer that leaked a string would
  // leak it spelled as the service sent it. A filter for a lowercase `<script>` passes `<SCRIPT>`:
  // the filter has to read the class of tag, not one spelling of it.
  const leaked = '<SCRIPT>alert(1)</SCRIPT> <IMG SRC=x onerror=1>';

  assert.doesNotMatch('escaped: &lt;SCRIPT&gt;', /<\/?script\b/i, 'the escaped form is not a tag');
  assert.throws(
    () => assert.doesNotMatch(leaked, /<\/?script\b/i),
    'an uppercase script tag that reached the markup fails the check',
  );
  assert.throws(() => assert.doesNotMatch(leaked, /<\/?img\b/i), 'an uppercase img tag fails the check');
  // The red-first proof is the escaped form above and the thrown `script` case: a check that read
  // one spelling would let `leaked` through. The case-blind pattern itself is not kept here as a
  // witness - a pattern that accepts `<SCRIPT>` is the defect, and a scanner reads it as one.
});
