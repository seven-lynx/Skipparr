import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { REQUIRED as SERVICES } from '../app/boot.mjs';
import { SelftestError, readPinned, report, rowFor, runAppSelftest } from '../app/selftest.mjs';

/**
 * The application's own gate, driven by a manifest this file writes and a launch this file answers.
 *
 * The real `--selftest` starts three real services from a packaged tree; the suite never does, so the
 * launch, the status call and the file read are handed in. What is left to prove is the gate's own
 * judgement - three answers compared to the manifest, every disagreement named, nothing left running -
 * and the shape of `app/main.mjs`'s branch, which is what makes the gate windowless.
 */

/** A directory under the OS temp that the test deletes when it ends. */
function scratch(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), `skipparr-app-selftest-${prefix}-`));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  return dir;
}

/** The three versions the current pin holds, as the manifest records them. */
const PINNED = { radarr: '7.1.2.11103', sonarr: '4.0.20.3014', prowlarr: '3.2.1.5871' };

/**
 * The layout both writers produce: a vendor tree with the manifest beside it.
 *
 * `scripts/package.mjs` assembles `build/Skipparr/{vendor,manifest.json}` and electron-builder
 * unpacks the same two names into `resources\`, so this is the shape the gate reads in an install.
 */
function tree(t, pinned = PINNED) {
  const dir = scratch(t, 'tree');
  const vendor = join(dir, 'vendor');
  mkdirSync(vendor, { recursive: true });

  const apps = {};
  for (const service of SERVICES) {
    apps[service] = { version: pinned[service], exe: `vendor/${service}/${service}.exe` };
  }

  writeFileSync(
    join(dir, 'manifest.json'),
    `${JSON.stringify({
      name: 'skipparr',
      version: '0.0.1',
      pin: '2026-12-21',
      parts: ['app', 'package.json', 'vendor'],
      apps,
    })}\n`,
  );

  return { dir, vendor };
}

/** A launch answering `boot`'s shape, with a supervisor per running service that records its stop. */
function launchOf({ running = [...SERVICES], willNotStop = [] } = {}) {
  const stopped = [];

  return {
    stopped,
    launch: async ({ tree: handed, root, probe }) => ({
      tree: handed,
      root,
      probe,
      services: SERVICES.map((service, index) => {
        const up = running.includes(service);

        return {
          service,
          port: 7100 + index,
          apiKey: 'key',
          state: up ? 'running' : 'failed',
          problem: up ? null : `the tree holds no vendor/${service}/${service}.exe`,
          supervisor: up
            ? {
                stop: async () => {
                  stopped.push(service);
                  if (willNotStop.includes(service)) throw new Error('did not exit within 15000ms');
                },
              }
            : null,
        };
      }),
      ports: Object.fromEntries(SERVICES.map((service, index) => [service, 7100 + index])),
      refused: SERVICES.filter((service) => !running.includes(service)),
      ok: running.length === SERVICES.length,
    }),
  };
}

/** The loopback a service would answer on, canned per port: the versions the run should see. */
function served(versions) {
  return async ({ port }) => ({ version: versions[SERVICES[port - 7100]] });
}

/** The `/api` answer per port: the prefix each service advertises today. */
function apiServed(current = { radarr: 'v3', sonarr: 'v3', prowlarr: 'v1' }) {
  return async ({ port }) => ({ current: current[SERVICES[port - 7100]], deprecated: [] });
}

test('the manifest is read beside the tree, which is where both writers put it', (t) => {
  const { dir, vendor } = tree(t);
  const { file, pinned } = readPinned(vendor);

  assert.equal(file, join(dir, 'manifest.json'));
  assert.deepEqual(pinned, PINNED);
});

test('three versions equal to the manifest are a green gate', async (t) => {
  const { vendor } = tree(t);
  const fleet = launchOf();

  const { rows, ok } = await runAppSelftest({
    tree: vendor,
    data: scratch(t, 'data'),
    launch: fleet.launch,
    status: served(PINNED),
    api: apiServed(),
  });

  assert.equal(ok, true);
  assert.deepEqual(
    rows.map((row) => [row.service, row.version, row.ok]),
    SERVICES.map((service) => [service, PINNED[service], true]),
  );
  assert.deepEqual(fleet.stopped, [...SERVICES], 'every service that started was stopped');
  assert.match(report(rows).join('\n'), /radarr\s+7\.1\.2\.11103\s+matches the pin/);
  assert.match(report(rows).join('\n'), /radarr\s+7\.1\.2\.11103\s+matches the pin  api v3/, 'the gate names the /api prefix');
});

test('a version that disagrees is a red gate naming the service', async (t) => {
  const { vendor } = tree(t);
  const fleet = launchOf();

  const { rows, ok } = await runAppSelftest({
    tree: vendor,
    data: scratch(t, 'data'),
    launch: fleet.launch,
    status: served({ ...PINNED, sonarr: '4.0.19.3000' }),
    api: apiServed(),
  });

  assert.equal(ok, false);
  const sonarr = rows.find((row) => row.service === 'sonarr');
  assert.equal(sonarr.version, '4.0.19.3000', 'the version it answered, not the one it should have');
  assert.equal(sonarr.pinned, PINNED.sonarr);

  const lines = report(rows).join('\n');
  assert.match(lines, /sonarr\s+4\.0\.19\.3000\s+does not match the pin's 4\.0\.20\.3014/);
  assert.match(lines, /radarr\s+7\.1\.2\.11103\s+matches the pin/, 'the other two were still read');
  assert.deepEqual(fleet.stopped, [...SERVICES]);
});

test('a service the launch could not start is a failed row, and the walk continues', async (t) => {
  const { vendor } = tree(t);
  const fleet = launchOf({ running: ['radarr', 'prowlarr'] });

  const { rows, ok } = await runAppSelftest({
    tree: vendor,
    data: scratch(t, 'data'),
    launch: fleet.launch,
    status: served(PINNED),
    api: apiServed(),
  });

  assert.equal(ok, false);
  const sonarr = rows.find((row) => row.service === 'sonarr');
  assert.match(sonarr.problem, /the tree holds no vendor\/sonarr\/sonarr\.exe/);
  assert.equal(sonarr.version, null, 'no version is invented for a service that never started');
  assert.deepEqual(rows.filter((row) => row.ok).map((row) => row.service), ['radarr', 'prowlarr']);
  assert.deepEqual(fleet.stopped, ['radarr', 'prowlarr'], 'the two that started were stopped');
});

test('a service that would not stop fails the gate rather than pass half-running', async (t) => {
  const { vendor } = tree(t);
  const fleet = launchOf({ willNotStop: ['prowlarr'] });

  const { rows, ok } = await runAppSelftest({
    tree: vendor,
    data: scratch(t, 'data'),
    launch: fleet.launch,
    status: served(PINNED),
    api: apiServed(),
  });

  assert.equal(ok, false);
  const prowlarr = rows.find((row) => row.service === 'prowlarr');
  assert.match(prowlarr.problem, /could not be stopped \(did not exit within 15000ms\)/);
  assert.equal(prowlarr.version, PINNED.prowlarr, 'the version was read; the stop is what failed');
});

test('a tree with no manifest beside it is refused before anything is launched', async (t) => {
  await assert.rejects(
    runAppSelftest({
      tree: scratch(t, 'tree'),
      data: scratch(t, 'data'),
      launch: async () => {
        throw new Error('a gate that refused must not start a service');
      },
      status: served(PINNED),
      api: apiServed(),
    }),
    (error) => error instanceof SelftestError && /manifest\.json is not beside/.test(error.message),
  );
});

test('a manifest with no version for one service is refused, naming the service', async (t) => {
  const { dir, vendor } = tree(t);
  const written = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  delete written.apps.sonarr.version;
  writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(written)}\n`);

  await assert.rejects(
    runAppSelftest({
      tree: vendor,
      data: scratch(t, 'data'),
      launch: launchOf().launch,
      status: served(PINNED),
      api: apiServed(),
    }),
    (error) => error instanceof SelftestError && /manifest\.json: sonarr names no version/.test(error.message),
  );
});

test("a gate with no data directory is refused, because it would seed the user's own", async (t) => {
  const { vendor } = tree(t);

  await assert.rejects(runAppSelftest({ tree: vendor }), /was given no data directory/);
});

test('a row is false when either half is missing', () => {
  assert.equal(rowFor('radarr', '7.1.2.11103', { version: '7.1.2.11103' }).ok, true);
  assert.equal(rowFor('radarr', '7.1.2.11103', { version: '7.1.2.11103', problem: 'refused' }).ok, false);
  assert.equal(rowFor('radarr', '7.1.2.11103', {}).ok, false);
  assert.match(report([rowFor('radarr', '1.0.0', {})])[0], /no answer\s+does not match the pin's 1\.0\.0/);
  assert.match(
    report([rowFor('radarr', '1.0.0', { version: '1.0.0', api: 'v5' })])[0],
    /matches the pin  api v5/,
    'the /api prefix is part of the pin report',
  );
});

test('a /api prefix that differs from the pinned map is warned about, and still named', async (t) => {
  const { vendor } = tree(t);
  const fleet = launchOf();
  const lines = [];

  const { rows, ok } = await runAppSelftest({
    tree: vendor,
    data: scratch(t, 'data'),
    launch: fleet.launch,
    status: served(PINNED),
    api: apiServed({ radarr: 'v3', sonarr: 'v5', prowlarr: 'v1' }),
    log: (line) => lines.push(line),
  });

  assert.equal(ok, true, 'a new prefix is reported before a pin crosses it, not hidden');
  assert.equal(rows.find((row) => row.service === 'sonarr').api, 'v5');
  assert.match(lines.join('\n'), /warn\s+sonarr advertises \/api v5, while this build calls v3/);
});

test('main runs the gate before the lock and the window, and builds neither on that path', () => {
  const main = readFileSync(new URL('../app/main.mjs', import.meta.url), 'utf8');
  const branch = main.indexOf('process.argv.includes(SELFTEST)');

  assert.ok(branch > 0, 'the application reads the flag the release gate passes');
  assert.ok(
    branch < main.indexOf('claimSingleInstance({'),
    'a gate must not take the lock an installed Skipparr is holding',
  );
  assert.ok(branch < main.indexOf('createWindow();'), 'a gate must be decided before a window is built');

  const gate = main.slice(main.indexOf('async function selftest('), branch);
  assert.doesNotMatch(gate, /new BrowserWindow|createTray\(|applyStartAtLogin\(/);
});

test('the app selftest module imports no Electron, so the gate is provable in this suite', () => {
  const text = readFileSync(new URL('../app/selftest.mjs', import.meta.url), 'utf8');

  assert.ok(!/from\s+['"]electron['"]/.test(text));
  assert.ok(!/require\(\s*['"]electron['"]\s*\)/.test(text));
});
