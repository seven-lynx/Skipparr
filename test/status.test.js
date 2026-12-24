import assert from 'node:assert/strict';
import test from 'node:test';
import { API, SERVICES, StatusError, apiInfo, baseUrl, ping, systemStatus } from '../app/services/status.mjs';

/**
 * The bodies below are the ones the pinned Radarr actually answered on 2026-12-12, cut down to
 * the fields this module reads: `version` from `/api/v3/system/status`, and the two issues a
 * fresh install reports about itself. The key is the 32-hex one a seeded `config.xml` carried.
 */

/** The key from a fresh `config.xml`, and the port a walk of the range handed out. */
const KEY = '0123456789abcdef0123456789abcdef';
const PORT = 17787;
const BASE = baseUrl(PORT);

/** A `get` that answers from a table, and fails loudly on a URL the test did not expect. */
function canned(routes) {
  const asked = [];

  const get = async (url) => {
    asked.push(url);
    if (!(url in routes)) {
      throw Object.assign(new Error(`unexpected ${url}`), { code: 'EUNEXPECTED' });
    }

    return routes[url];
  };

  return { get, asked };
}

/** The two URLs a version read makes, keyed by the prefix the service answers on. */
function statusRoutes(api, { status, health }) {
  return {
    [`${BASE}/api/${api}/system/status?apikey=${KEY}`]: status,
    [`${BASE}/api/${api}/health?apikey=${KEY}`]: health,
  };
}

test('the status surface lists the three services and the optional fourth', () => {
  assert.deepEqual(SERVICES, ['radarr', 'sonarr', 'prowlarr', 'flaresolverr']);
});

test("the ping a start waits on is the service's own, asked on loopback", async () => {
  const { get, asked } = canned({ [`${BASE}/ping`]: { status: 200, body: { status: 'OK' } } });

  const answered = await ping({ port: PORT, get });

  assert.deepEqual(answered, { status: 'OK', port: PORT });
  assert.deepEqual(asked, [`${BASE}/ping`], 'no key, no prefix, nothing else');
});

test('a ping that answers anything but OK is the one error shape', async () => {
  const { get } = canned({ [`${BASE}/ping`]: { status: 200, body: { status: 'Starting' } } });

  await assert.rejects(ping({ port: PORT, get }), (error) => {
    assert.ok(error instanceof StatusError);
    assert.match(error.message, /^ping did not answer OK \(\{"status":"Starting"\}\)$/);
    return true;
  });
});

test('the /api discovery names the prefix the service actually advertises', async () => {
  const url = `${BASE}/api?apikey=${KEY}`;
  const { get, asked } = canned({
    [url]: { status: 200, body: { current: 'v3', deprecated: [] } },
  });

  const info = await apiInfo({ port: PORT, apiKey: KEY, get });

  assert.deepEqual(info, { current: 'v3', deprecated: [] });
  assert.deepEqual(asked, [url], 'one call with the service key');
});

test('a /api body with no usable prefix or bad deprecated list is refused', async () => {
  const url = `${BASE}/api?apikey=${KEY}`;

  for (const body of [null, {}, { current: 'three' }, { current: 'v3', deprecated: 'v1' }, { current: 'v3', deprecated: [1] }]) {
    const { get } = canned({ [url]: { status: 200, body } });
    await assert.rejects(
      apiInfo({ port: PORT, apiKey: KEY, get }),
      (error) => {
        assert.ok(error instanceof StatusError);
        assert.equal(error.where, 'api');
        return true;
      },
    );
  }
});

test('a canned system status yields the version it is running and the issues it reports', async () => {
  const { get, asked } = canned(
    statusRoutes('v3', {
      status: { status: 200, body: { version: '7.0.3.10918', appName: 'Radarr', branch: 'master' } },
      health: {
        status: 200,
        body: [
          { source: 'IndexerRssCheck', type: 'error' },
          { source: 'DownloadClientCheck', type: 'warning' },
        ],
      },
    }),
  );

  const status = await systemStatus({ port: PORT, apiKey: KEY, api: 'v3', get });

  assert.equal(status.version, '7.0.3.10918', 'the version the service reported, not the pin');
  assert.deepEqual(status.health, [
    { source: 'IndexerRssCheck', type: 'error', message: '' },
    { source: 'DownloadClientCheck', type: 'warning', message: '' },
  ]);
  assert.equal(asked.length, 2, 'status and health, and nothing guessed');
});

test('API records the prefix each service answers on, and the prefix is a parameter', async () => {
  assert.deepEqual(API, { radarr: 'v3', sonarr: 'v3', prowlarr: 'v1' });

  const { get, asked } = canned(
    statusRoutes('v1', {
      status: { status: 200, body: { version: '1.27.3.5033' } },
      health: { status: 200, body: [] },
    }),
  );

  const status = await systemStatus({ port: PORT, apiKey: KEY, api: 'v1', get });

  assert.equal(status.version, '1.27.3.5033');
  assert.deepEqual(status.health, []);
  assert.match(asked[0], /\/api\/v1\/system\/status\?apikey=/, 'Prowlarr is asked on v1');
});

test('a 401 is the same error shape, carrying the status and the url that earned it', async () => {
  const url = `${BASE}/api/v3/system/status?apikey=${KEY}`;
  const { get } = canned({ [url]: { status: 401, body: 'Unauthorized' } });

  await assert.rejects(systemStatus({ port: PORT, apiKey: KEY, api: 'v3', get }), (error) => {
    assert.ok(error instanceof StatusError);
    assert.equal(error.message, 'api/v3/system/status answered 401');
    assert.equal(error.status, 401);
    assert.equal(error.url, url);
    assert.equal(error.body, 'Unauthorized', 'what it said is kept, so a screen can say it');
    return true;
  });
});

test('a status body without a version is refused rather than rendered blank', async () => {
  const url = `${BASE}/api/v3/system/status?apikey=${KEY}`;
  const { get } = canned({ [url]: { status: 200, body: { appName: 'Radarr' } } });

  await assert.rejects(
    systemStatus({ port: PORT, apiKey: KEY, api: 'v3', get }),
    /api\/system\/status carries no version \(\{"appName":"Radarr"\}\)/,
  );
});

test('a health answer that is not a list is refused, not read as healthy', async () => {
  const { get } = canned(
    statusRoutes('v3', {
      status: { status: 200, body: { version: '7.0.3.10918' } },
      health: { status: 200, body: { issues: [] } },
    }),
  );

  await assert.rejects(
    systemStatus({ port: PORT, apiKey: KEY, api: 'v3', get }),
    /health did not answer a list of issues/,
  );
});

test('a service that is not listening is the same error shape as a bad key', async () => {
  const get = async () => {
    throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:17787'), { code: 'ECONNREFUSED' });
  };

  await assert.rejects(ping({ port: PORT, get }), (error) => {
    assert.ok(error instanceof StatusError);
    assert.match(error.message, /^ping could not be reached \(ECONNREFUSED\)$/);
    assert.equal(error.url, `${BASE}/ping`);
    return true;
  });
});

test('FlareSolverr is pinged on its root URL and answers ready with its version', async () => {
  const { get, asked } = canned({
    [`${BASE}/`]: {
      status: 200,
      body: { msg: 'FlareSolverr is ready!', version: '3.5.2' },
    },
  });

  const answered = await ping({ port: PORT, service: 'flaresolverr', get });

  assert.deepEqual(answered, { status: 'OK', port: PORT, version: '3.5.2' });
  assert.deepEqual(asked, [`${BASE}/`], 'no /ping and no key: the root is its whole health answer');
});

test('a FlareSolverr status carries its version and an empty health list from the root', async () => {
  const { get, asked } = canned({
    [`${BASE}/`]: {
      status: 200,
      body: { msg: 'FlareSolverr is ready!', version: '3.5.2' },
    },
  });

  const status = await systemStatus({ port: PORT, service: 'flaresolverr', api: null, apiKey: null, get });

  assert.deepEqual(status, { version: '3.5.2', health: [] });
  assert.deepEqual(asked, [`${BASE}/`]);
});

test('a FlareSolverr body that is not ready or carries no version is refused', async () => {
  for (const body of [
    { msg: 'Starting', version: '3.5.2' },
    { msg: 'FlareSolverr is ready!' },
    { msg: 'FlareSolverr is ready!', version: '   ' },
  ]) {
    const { get } = canned({ [`${BASE}/`]: { status: 200, body } });
    await assert.rejects(ping({ port: PORT, service: 'flaresolverr', get }), (error) => {
      assert.ok(error instanceof StatusError);
      assert.equal(error.where, 'flaresolverr');
      return true;
    });
  }
});

test('a FlareSolverr that is not listening is the same error shape as a closed Servarr port', async () => {
  const get = async () => {
    throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:8191'), { code: 'ECONNREFUSED' });
  };

  await assert.rejects(ping({ port: PORT, service: 'flaresolverr', get }), (error) => {
    assert.ok(error instanceof StatusError);
    assert.match(error.message, /^flaresolverr could not be reached \(ECONNREFUSED\)$/);
    assert.equal(error.url, `${BASE}/`);
    return true;
  });
});

test('a prefix that is neither v1 nor v3 is refused before a request is made', async () => {
  const { get, asked } = canned({});

  await assert.rejects(
    systemStatus({ port: PORT, apiKey: KEY, api: 'v2', get }),
    /api is not one of v3, v1 \(v2\)/,
  );
  assert.deepEqual(asked, [], 'nothing was asked');
});
