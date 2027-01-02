import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { STATUS_CHANNEL } from '../app/chrome.mjs';
import { UNKNOWN, statusEntries } from '../app/renderer/status.js';
import { PollError, pollServices } from '../app/services/poll.mjs';

/**
 * The join between the status module and the bar: one read per service, and the shape the bar
 * renders.
 *
 * Nothing here opens a socket or a window. The prepared rows are the ones `app/boot.mjs` hands
 * back, the ping and the status call are fakes that record what they were asked, and the bar is
 * the renderer's own formatting module - so a poll's answer is fed straight to the function the
 * page paints from, which is what makes "a silent service reads unknown" a proved claim rather
 * than a hopeful one.
 */

/** The three services, and the version each one's own `/system/status` reported. */
const REPORTS = {
  radarr: { version: '7.0.3.10918', health: [] },
  sonarr: { version: '4.8.8.29101', health: [] },
  prowlarr: { version: '1.35.4.2490', health: [] },
};

/** The port and key a launch gives each service, before anything is asked. */
const PORT = { radarr: 7001, sonarr: 7002, prowlarr: 7003 };

/** One row per service, shaped as `boot` returns it once the service is up. */
function prepared(overrides = {}) {
  return ['radarr', 'sonarr', 'prowlarr'].map((service) => ({
    service,
    port: PORT[service],
    apiKey: `${service}-key`,
    state: 'running',
    ...overrides[service],
  }));
}

/**
 * A ping and a status call per service, recording what they were asked.
 *
 * `silent` is a service nothing answers on: its ping refuses with the code a closed port gives.
 * `refusing` is a service that answers its ping and whose API will not - a `401`, a `500`, a
 * body without a version - which is the case that must not become a green dot either.
 */
function fleet(rows, { silent = [], refusing = [] } = {}) {
  const byPort = new Map(rows.map((row) => [row.port, row.service]));
  const pinged = [];
  const asked = [];

  return {
    pinged,
    asked,
    async ping({ port }) {
      const service = byPort.get(port);
      pinged.push(service);
      if (silent.includes(service)) {
        throw Object.assign(new Error(`connect ECONNREFUSED 127.0.0.1:${port}`), { code: 'ECONNREFUSED' });
      }

      return { status: 'OK', port };
    },
    async status({ port, apiKey, api }) {
      const service = byPort.get(port);
      asked.push({ service, port, apiKey, api });
      if (refusing.includes(service)) {
        throw Object.assign(new Error(`api/${api}/system/status answered 401`), { name: 'StatusError' });
      }

      return REPORTS[service];
    },
  };
}

test('one poll answers a report per service, and each report is the one that service gave', async () => {
  const rows = prepared();
  const { ping, status, asked } = fleet(rows);

  const reports = await pollServices({ services: rows, ping, status });

  assert.deepEqual(reports, REPORTS, 'the versions the services reported, not the pin');
  assert.deepEqual(asked.map((call) => call.service), ['radarr', 'sonarr', 'prowlarr'], 'once each');
});

test('each service is asked on its own API prefix, on its own port, with its own key', async () => {
  const rows = prepared();
  const { ping, status, asked } = fleet(rows);

  await pollServices({ services: rows, ping, status });

  assert.deepEqual(asked.map((call) => call.api), ['v3', 'v3', 'v1'], 'Prowlarr answers on v1, the other two on v3');
  assert.deepEqual(asked.map((call) => call.port), [7001, 7002, 7003]);
  assert.deepEqual(asked.map((call) => call.apiKey), ['radarr-key', 'sonarr-key', 'prowlarr-key']);
});


test('a service that does not answer ping is null, and its API is never asked', async () => {
  const rows = prepared();
  const { ping, status, asked } = fleet(rows, { silent: ['sonarr'] });

  const reports = await pollServices({ services: rows, ping, status });

  assert.equal(reports.sonarr, null, 'a silent service is null rather than a guess');
  assert.deepEqual(reports.radarr, REPORTS.radarr);
  assert.deepEqual(reports.prowlarr, REPORTS.prowlarr);
  assert.equal(
    asked.some((call) => call.service === 'sonarr'),
    false,
    'a key is never spent on a service that is not listening',
  );
});

test('a service that answers ping and refuses its API is null, and the other two keep their reports', async () => {
  const rows = prepared();
  const { ping, status } = fleet(rows, { refusing: ['prowlarr'] });

  const reports = await pollServices({ services: rows, ping, status });

  assert.equal(reports.prowlarr, null);
  assert.deepEqual(reports.radarr, REPORTS.radarr);
  assert.deepEqual(reports.sonarr, REPORTS.sonarr);
});

test('a service the launch never prepared is null without a socket being opened', async () => {
  const rows = prepared({ sonarr: { port: null, apiKey: null, state: 'failed' } });
  const { ping, status, pinged, asked } = fleet(rows);

  const reports = await pollServices({ services: rows, ping, status });

  assert.equal(reports.sonarr, null);
  assert.deepEqual(pinged, ['radarr', 'prowlarr'], 'a row with no port is never asked');
  assert.deepEqual(asked.map((call) => call.service), ['radarr', 'prowlarr']);
});

test("the strip paints the poll's silent service down rather than green", async () => {
  const rows = prepared();
  const { ping, status } = fleet(rows, { silent: ['sonarr'] });

  const entries = statusEntries(await pollServices({ services: rows, ping, status }));
  const silent = entries.find((entry) => entry.id === 'sonarr');

  assert.equal(silent.dot, 'error', 'a service that did not answer is down, never a green dot');
  assert.equal(silent.version, UNKNOWN);
  assert.equal(silent.label, 'Sonarr', 'the slot is still named');
  assert.deepEqual(entries.map((entry) => entry.dot), ['ok', 'error', 'ok', 'error']);
  assert.deepEqual(
    entries.map((entry) => entry.version),
    ['7.0.3.10918', UNKNOWN, '1.35.4.2490', UNKNOWN],
  );
});

test('an argument that cannot answer is refused before any service is asked', async () => {
  const rows = prepared();
  const { ping, status, pinged, asked } = fleet(rows);

  await assert.rejects(() => pollServices({ services: 'the three', ping, status }), PollError);
  await assert.rejects(() => pollServices({ services: rows, ping: null, status }), PollError);
  await assert.rejects(() => pollServices({ services: rows, ping, status: 'ask it' }), PollError);
  await assert.rejects(
    () => pollServices({ services: [...rows, { service: 'lidarr', port: 7004 }], ping, status }),
    /service is not one of radarr, sonarr, prowlarr, flaresolverr \(lidarr\)/,
    'a name the API table has no prefix for is a caller bug, not a slot reading unknown',
  );

  assert.deepEqual(pinged, [], 'a refusal costs no socket');
  assert.deepEqual(asked, []);
});

test('FlareSolverr is polled on its root with no key and keeps its own version', async () => {
  const asked = [];
  const reports = await pollServices({
    services: [{ service: 'flaresolverr', port: 8191, apiKey: null, state: 'running' }],
    ping: async (ask) => {
      asked.push(['ping', ask.service]);
      return { status: 'OK', port: ask.port, version: '3.5.2' };
    },
    status: async (ask) => {
      asked.push(['status', ask.service, ask.apiKey, ask.api]);
      return { version: '3.5.2', health: [] };
    },
  });

  assert.deepEqual(reports, { flaresolverr: { version: '3.5.2', health: [] } });
  assert.deepEqual(asked, [
    ['ping', 'flaresolverr'],
    ['status', 'flaresolverr', null, null],
  ]);
});

test('main polls the services it started and hands the reports to our own page', () => {
  const MAIN = readFileSync(new URL('../app/main.mjs', import.meta.url), 'utf8');

  assert.match(MAIN, /import \{ pollServices \} from '\.\/services\/poll\.mjs'/, 'the launch owns the read');
  assert.match(MAIN, /pollServices\(\{ services \}\)/, 'it reads the rows the launch prepared');
  assert.match(MAIN, /webContents\.send\(STATUS_CHANNEL, reports\)/, "and pushes them on the bar's channel");
  assert.match(MAIN, /startPolling\(window, launched\.services\)/, 'started once the services are up');
  assert.match(MAIN, /setInterval\(tick, POLL_MS\)/, 'on a cadence rather than once');
  assert.match(MAIN, /services: \[stopRunning, stopPolling, installOnQuit\]/, 'the quit path ends the poll with the services');
  assert.equal(STATUS_CHANNEL, 'skipparr:status', "the bar's channel is the model's name");
});
