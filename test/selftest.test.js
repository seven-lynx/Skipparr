import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { API } from '../app/services/status.mjs';
import { report, runSelftest } from '../scripts/selftest.mjs';
import { EXECUTABLES, SERVICES } from '../scripts/upstream.mjs';

/**
 * The gate, driven by a packaged tree this file writes and a fleet this file answers for.
 *
 * The real selftest starts three real services; the suite never does, so every collaborator is
 * handed in - the layout that would seed `config.xml`, the supervisor that would spawn, the GET
 * that would reach loopback. What is left to prove is the gate's own judgement: three answers
 * compared to the manifest, every disagreement named, and nothing left running when it returns.
 */

/** A directory under the OS temp that the test deletes when it ends. */
function scratch(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), `skipparr-selftest-${prefix}-`));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** The three versions the current pin holds, as the manifest records them. */
const PINNED = { radarr: '7.0.3.10918', sonarr: '4.0.20.3014', prowlarr: '3.1.0.5799' };

/** A packaged tree: three exes under vendor and the manifest that pins their versions. */
function tree(t, pinned = PINNED) {
  const dir = scratch(t, 'tree');
  const apps = {};

  for (const service of SERVICES) {
    mkdirSync(join(dir, 'vendor', service), { recursive: true });
    writeFileSync(join(dir, 'vendor', service, EXECUTABLES[service]), 'x');
    apps[service] = { version: pinned[service], exe: `vendor/${service}/${EXECUTABLES[service]}` };
  }

  writeFileSync(
    join(dir, 'manifest.json'),
    `${JSON.stringify({
      name: 'skipparr',
      version: '0.0.0',
      pin: '2026-12-11',
      parts: ['app', 'package.json', 'vendor', 'licenses', 'THIRD-PARTY-NOTICES.md'],
      apps,
    })}\n`,
  );

  return dir;
}

/** A layout that hands each service a fixed port, in the strip's order. */
function layout() {
  const asked = [];

  async function prepare({ service }) {
    asked.push(service);
    return { service, dir: `/data/${service}`, port: 7001 + SERVICES.indexOf(service), apiKey: 'key' };
  }

  return { asked, prepare };
}

/** A supervisor that records which exe and directory it was handed, and answers as told. */
function fleet({ failToStart = [], failToStop = [] } = {}) {
  const started = [];
  const stopped = [];

  function supervisor({ service, exe, dir, port }) {
    started.push({ service, exe, dir, port });

    return {
      start: async () => {
        if (failToStart.includes(service)) {
          throw new Error(`${service} exited with code 1 before it answered ping`);
        }
        return { state: 'running' };
      },
      stop: async () => {
        stopped.push(service);
        if (failToStop.includes(service)) throw new Error('did not exit within 15000ms');
        return { state: 'stopped' };
      },
    };
  }

  return { started, stopped, supervisor };
}

/** The loopback a service would answer on, canned per port: the versions the run should see. */
function served(versions) {
  return async (url) => {
    const service = SERVICES[Number(new URL(url).port) - 7001];

    if (url.includes('/ping')) return { status: 200, body: { status: 'OK' } };
    if (url.includes('/api?')) return { status: 200, body: { current: API[service], deprecated: [] } };
    if (url.includes('/health')) return { status: 200, body: [] };
    if (url.includes('/system/status')) return { status: 200, body: { version: versions[service] } };

    return { status: 404, body: null };
  };
}

test('three versions equal to the pin are a green gate', async (t) => {
  const dir = tree(t);
  const fleetOf = fleet();

  const { rows, ok } = await runSelftest({
    tree: dir,
    data: scratch(t, 'data'),
    get: served(PINNED),
    prepare: layout().prepare,
    supervisor: fleetOf.supervisor,
  });

  assert.equal(ok, true);
  assert.deepEqual(
    rows.map((row) => [row.service, row.version, row.ok]),
    SERVICES.map((service) => [service, PINNED[service], true]),
  );
  assert.deepEqual(fleetOf.stopped, [...SERVICES], 'every service that started was stopped');
  assert.match(report(rows).join('\n'), /radarr\s+7\.0\.3\.10918\s+matches the pin/);
  assert.match(report(rows).join('\n'), /radarr\s+7\.0\.3\.10918\s+matches the pin  api v3/);
});

test('a version that disagrees is a red gate naming the service', async (t) => {
  const answered = { ...PINNED, sonarr: '4.0.19.3000' };
  const fleetOf = fleet();

  const { rows, ok } = await runSelftest({
    tree: tree(t),
    data: scratch(t, 'data'),
    get: served(answered),
    prepare: layout().prepare,
    supervisor: fleetOf.supervisor,
  });

  assert.equal(ok, false);
  const sonarr = rows.find((row) => row.service === 'sonarr');
  assert.equal(sonarr.ok, false);
  assert.equal(sonarr.version, '4.0.19.3000', 'the version it answered, not the pin it should have');
  assert.equal(sonarr.pinned, PINNED.sonarr);

  const lines = report(rows).join('\n');
  assert.match(lines, /sonarr\s+4\.0\.19\.3000\s+does not match the pin's 4\.0\.20\.3014/);
  assert.match(lines, /radarr\s+7\.0\.3\.10918\s+matches the pin/, 'the other two were still read and reported');
  assert.deepEqual(fleetOf.stopped, [...SERVICES]);
});

test('a service that will not start is a failed row, and the walk continues', async (t) => {
  const fleetOf = fleet({ failToStart: ['sonarr'] });

  const { rows, ok } = await runSelftest({
    tree: tree(t),
    data: scratch(t, 'data'),
    get: served(PINNED),
    prepare: layout().prepare,
    supervisor: fleetOf.supervisor,
  });

  assert.equal(ok, false);
  const sonarr = rows.find((row) => row.service === 'sonarr');
  assert.match(sonarr.problem, /exited with code 1 before it answered ping/);
  assert.equal(sonarr.version, null, 'no version is invented for a service that never answered');
  assert.deepEqual(rows.filter((row) => row.ok).map((row) => row.service), ['radarr', 'prowlarr']);
  assert.deepEqual(fleetOf.stopped, [...SERVICES], 'a service that started is stopped even when a later one fails');
});

test('a service that would not stop fails the gate rather than pass half-running', async (t) => {
  const fleetOf = fleet({ failToStop: ['prowlarr'] });

  const { rows, ok } = await runSelftest({
    tree: tree(t),
    data: scratch(t, 'data'),
    get: served(PINNED),
    prepare: layout().prepare,
    supervisor: fleetOf.supervisor,
  });

  assert.equal(ok, false);
  const prowlarr = rows.find((row) => row.service === 'prowlarr');
  assert.match(prowlarr.problem, /could not be stopped \(did not exit within 15000ms\)/);
  assert.equal(prowlarr.version, PINNED.prowlarr, 'the version was read; the stop is what failed');
});

test('each service is started from the packaged tree, not from the checkout', async (t) => {
  const dir = tree(t);
  const fleetOf = fleet();
  const laid = layout();

  await runSelftest({
    tree: dir,
    data: scratch(t, 'data'),
    get: served(PINNED),
    prepare: laid.prepare,
    supervisor: fleetOf.supervisor,
  });

  assert.deepEqual(laid.asked, [...SERVICES], 'prepared in the pin order, before each start');
  assert.deepEqual(
    fleetOf.started.map((entry) => entry.exe),
    SERVICES.map((service) => join(dir, 'vendor', service, EXECUTABLES[service])),
  );
  assert.deepEqual(fleetOf.started.map((entry) => entry.dir), SERVICES.map((service) => `/data/${service}`));
});

test('a tree missing one exe fails that row by name without starting it', async (t) => {
  const dir = tree(t);
  rmSync(join(dir, 'vendor', 'radarr', EXECUTABLES.radarr));
  const fleetOf = fleet();

  const { rows, ok } = await runSelftest({
    tree: dir,
    data: scratch(t, 'data'),
    get: served(PINNED),
    prepare: layout().prepare,
    supervisor: fleetOf.supervisor,
  });

  assert.equal(ok, false);
  assert.match(rows[0].problem, /the packaged tree holds no vendor\/radarr\/Radarr\.exe/);
  assert.deepEqual(fleetOf.started.map((entry) => entry.service), ['sonarr', 'prowlarr']);
});

test('a tree that was never assembled is refused before anything is started', async (t) => {
  const fleetOf = fleet();

  await assert.rejects(
    runSelftest({
      tree: scratch(t, 'tree'),
      data: scratch(t, 'data'),
      get: served(PINNED),
      prepare: layout().prepare,
      supervisor: fleetOf.supervisor,
    }),
    /manifest\.json is not there, so the tree was never assembled/,
  );
  assert.deepEqual(fleetOf.started, []);
});

test('the selftest never imports Electron, so no window can open', () => {
  const text = readFileSync(new URL('../scripts/selftest.mjs', import.meta.url), 'utf8');

  assert.ok(!/from\s+['"]electron['"]/.test(text), 'a gate that imported Electron would need a display');
  assert.ok(!/require\(\s*['"]electron['"]\s*\)/.test(text));
});
