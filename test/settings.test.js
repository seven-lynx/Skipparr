import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { FLARE_CHANNEL, FLARE_TOGGLE_CHANNEL } from '../app/chrome.mjs';
import { flarePane } from '../app/renderer/flare.js';
import {
  FLARESOLVERR_ENABLED,
  SettingsError,
  createFlareToggle,
  readFlareEnabled,
  writeFlareEnabled,
} from '../app/settings.mjs';

/**
 * The FlareSolverr toggle, driven with an installer, a starter and a stopper the test owns.
 *
 * Nothing here downloads a binary or starts a process: the promises are the transitions - off
 * starts nothing, on calls the installer before the starter, a failed install surfaces error and
 * stays off, and the value is still there after a restart reads the same state file.
 */

function scratch(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), `skipparr-settings-${prefix}-`));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  return dir;
}

function fakeActors(order, { failEnsure = null, failStart = null } = {}) {
  return {
    ensure: async () => {
      order.push('ensure');
      if (failEnsure !== null) throw new Error(failEnsure);
    },
    start: async () => {
      order.push('start');
      if (failStart !== null) throw new Error(failStart);
    },
    stop: async () => {
      order.push('stop');
    },
  };
}

test('the toggle is off until written, and the value survives a restart', (t) => {
  const root = scratch(t, 'persist');

  assert.equal(readFlareEnabled({ root }), false, 'a first launch has never turned it on');

  writeFlareEnabled({ root, enabled: true });
  const raw = JSON.parse(readFileSync(join(root, 'skipparr.json'), 'utf8'));
  assert.equal(raw[FLARESOLVERR_ENABLED], true);
  assert.equal(readFlareEnabled({ root }), true, 'a new read sees the same value');

  writeFlareEnabled({ root, enabled: false });
  assert.equal(readFlareEnabled({ root }), false);
  assert.throws(() => writeFlareEnabled({ root, enabled: 'yes' }), SettingsError);
});

test('toggle off starts nothing, and only stops what may have been running', async (t) => {
  const root = scratch(t, 'off');
  const order = [];
  const toggle = createFlareToggle({ root, ...fakeActors(order) });

  const resumed = await toggle.resume();
  assert.deepEqual(order, [], 'a remembered off installs and starts nothing');
  assert.deepEqual(resumed, { enabled: false, state: 'off', problem: null });

  const off = await toggle.set(false);
  assert.deepEqual(order, ['stop'], 'off asks the stopper and neither the installer nor the starter');
  assert.equal(off.state, 'off');
});

test('toggle on calls the installer then the starter, and remembers on across a restart', async (t) => {
  const root = scratch(t, 'on');
  const order = [];
  const toggle = createFlareToggle({ root, ...fakeActors(order) });

  const snapshot = await toggle.set(true);

  assert.deepEqual(order, ['ensure', 'start'], 'install first, then start');
  assert.deepEqual(snapshot, { enabled: true, state: 'running', problem: null });
  assert.equal(readFlareEnabled({ root }), true);

  const afterRestart = [];
  const again = createFlareToggle({ root, ...fakeActors(afterRestart) });
  assert.equal(again.snapshot().enabled, true, 'the value survived the restart');
  const resumed = await again.resume();

  assert.deepEqual(afterRestart, ['ensure', 'start'], 'a remembered on is installed and started again');
  assert.equal(resumed.state, 'running');
});

test('an instance already answering is adopted: running, and nothing is installed', async (t) => {
  const root = scratch(t, 'attach');
  const order = [];
  const toggle = createFlareToggle({
    root,
    ...fakeActors(order),
    alreadyRunning: async () => true,
  });

  const snapshot = await toggle.set(true);

  assert.deepEqual(order, ['start'], 'no 360 MB install: the running instance is adopted');
  assert.deepEqual(snapshot, { enabled: true, state: 'running', problem: null });
  assert.equal(readFlareEnabled({ root }), true);
});

test('a proxy Prowlarr refused reads running with the reason beside it', async (t) => {
  const root = scratch(t, 'proxy');
  const order = [];
  const actors = fakeActors(order);
  const toggle = createFlareToggle({
    root,
    ...actors,
    start: async () => {
      order.push('start');

      return { service: 'flaresolverr', state: 'attached', problem: 'prowlarr refused the proxy (401)' };
    },
  });

  const snapshot = await toggle.set(true);

  assert.deepEqual(order, ['ensure', 'start'], 'a refused proxy is not a failed install');
  assert.equal(snapshot.state, 'running', 'FlareSolverr is running; only the proxy is missing');
  assert.equal(snapshot.problem, 'prowlarr refused the proxy (401)', 'the reason travels in the snapshot');

  const pane = flarePane(snapshot);
  assert.equal(pane.problem, snapshot.problem, 'the window shows the reason, not only the log');
});

test('a failed install surfaces error, stops anything started, and leaves the toggle off on disk', async (t) => {
  const root = scratch(t, 'error');
  const order = [];
  const toggle = createFlareToggle({
    root,
    ...fakeActors(order, { failEnsure: 'flaresolverr: sha256 does not match the pin' }),
  });

  const snapshot = await toggle.set(true);

  assert.deepEqual(order, ['ensure', 'stop'], 'the failed install is followed by a stop, never a start');
  assert.equal(snapshot.state, 'error');
  assert.equal(snapshot.enabled, false, 'the switch stays off after a failure');
  assert.match(snapshot.problem, /sha256 does not match the pin/);
  assert.equal(readFlareEnabled({ root }), false, 'the failure is persisted as off');

  const afterRestart = [];
  const again = createFlareToggle({ root, ...fakeActors(afterRestart) });
  assert.equal(again.snapshot().enabled, false);
  assert.deepEqual(await again.resume(), { enabled: false, state: 'off', problem: null });
  assert.deepEqual(afterRestart, [], 'a restart after failure starts nothing');
});

test('a start that fails after the install is also an error with the switch off', async (t) => {
  const root = scratch(t, 'start-error');
  const order = [];
  const toggle = createFlareToggle({
    root,
    ...fakeActors(order, { failStart: 'flaresolverr.exe did not answer' }),
  });

  const snapshot = await toggle.set(true);

  assert.deepEqual(order, ['ensure', 'start', 'stop']);
  assert.equal(snapshot.state, 'error');
  assert.equal(snapshot.enabled, false);
  assert.equal(readFlareEnabled({ root }), false);
});

test('turning a running toggle off stops it and persists off', async (t) => {
  const root = scratch(t, 'stop');
  const order = [];
  const toggle = createFlareToggle({ root, ...fakeActors(order) });

  await toggle.set(true);
  const snapshot = await toggle.set(false);

  assert.deepEqual(order, ['ensure', 'start', 'stop']);
  assert.deepEqual(snapshot, { enabled: false, state: 'off', problem: null });
  assert.equal(readFlareEnabled({ root }), false);
});

test('the renderer labels the four toggle states and shows the error line', () => {
  for (const state of ['off', 'installing', 'running', 'error']) {
    const shown = flarePane({ enabled: state === 'running' || state === 'installing', state });

    assert.equal(shown.state, state);
    assert.equal(shown.label, state, 'the four words a person sees are the four states');
  }

  assert.deepEqual(flarePane({ enabled: true, state: 'installing', problem: ' wait ' }), {
    enabled: true,
    state: 'installing',
    label: 'installing',
    problem: 'wait',
  });
  assert.equal(flarePane({ state: 'something-else' }).state, 'off', 'an unknown state reads off');
  assert.equal(flarePane().state, 'off');
});

test('the window and the preload carry the toggle on the chrome channels, and the page shows it', () => {
  const index = readFileSync(new URL('../app/renderer/index.html', import.meta.url), 'utf8');
  const preload = readFileSync(new URL('../app/preload.cjs', import.meta.url), 'utf8');
  const main = readFileSync(new URL('../app/main.mjs', import.meta.url), 'utf8');

  assert.equal(FLARE_CHANNEL, 'skipparr:flare');
  assert.equal(FLARE_TOGGLE_CHANNEL, 'skipparr:flare-toggle');
  assert.match(preload, /on\('skipparr:flare'/);
  assert.match(preload, /send\('skipparr:flare-toggle'/);
  assert.match(index, /id="flare-toggle"/);
  assert.match(index, /onFlare/);
  assert.match(index, /setFlare/);
  assert.match(main, /createFlareToggle\(/);
  assert.match(main, /ensureInstall\(/);
  assert.match(main, /FLARE_TOGGLE_CHANNEL/);
  assert.match(main, /alreadyRunning:/, 'the toggle asks the port before it downloads anything');
  assert.match(main, /prepared\.attach/, 'an instance already answering is adopted, not spawned');
  assert.match(main, /const problem = await applyFlareProxy/, 'the proxy refusal is carried back, not only logged');
});
