import assert from 'node:assert/strict';
import test from 'node:test';
import { TabsError, createTabHost, partitionFor, tabsFor } from '../app/tabs.mjs';

/**
 * The tab model, driven with a view constructor the test owns.
 *
 * Nothing here opens a window. A `WebContentsView` is a Chromium view, and a test that
 * constructed one would be a test that cannot run on a runner. The constructor is an argument,
 * so reuse, the unused tab, and the three loopback URLs are facts about this module.
 */

/** The ports the layout records when the preferred ones are free. */
const PORTS = { radarr: 7878, sonarr: 8989, prowlarr: 9696, flaresolverr: 8191 };

/** A constructor that records every view it builds and never touches Electron. */
function fakeViews() {
  const created = [];

  return {
    created,
    createView(tab) {
      const view = { id: tab.id, url: tab.url };
      created.push(view);

      return view;
    },
  };
}

test('the three services resolve to loopback URLs, and the optional fourth only when it is on', () => {
  const tabs = tabsFor({ prowlarr: 9696, radarr: 7878, sonarr: 8989, flaresolverr: 8191 });

  assert.deepEqual(tabs, [
    { id: 'radarr', label: 'Radarr', url: 'http://127.0.0.1:7878', partition: 'persist:radarr' },
    { id: 'sonarr', label: 'Sonarr', url: 'http://127.0.0.1:8989', partition: 'persist:sonarr' },
    { id: 'prowlarr', label: 'Prowlarr', url: 'http://127.0.0.1:9696', partition: 'persist:prowlarr' },
  ]);
  assert.deepEqual(tabsFor(PORTS, { flare: true }).at(-1), {
    id: 'flaresolverr',
    label: 'FlareSolverr',
    url: 'http://127.0.0.1:8191',
    partition: 'persist:flaresolverr',
  });
  assert.deepEqual(
    tabs.map((tab) => tab.url),
    tabsFor(PORTS).map((tab) => tab.url),
    'strip order is the module\'s, not the order the ports were written in',
  );
});

test('each tab has its own persistent session partition, so cookies on 127.0.0.1 are not shared', () => {
  const tabs = tabsFor(PORTS, { flare: true });
  const partitions = tabs.map((tab) => tab.partition);

  assert.deepEqual(partitions, ['persist:radarr', 'persist:sonarr', 'persist:prowlarr', 'persist:flaresolverr']);
  assert.equal(new Set(partitions).size, tabs.length, 'no two services share a jar');
  assert.equal(partitionFor('radarr'), 'persist:radarr');
  assert.notEqual(partitionFor('radarr'), partitionFor('sonarr'));
});

test('a port the layout moved, including one recorded as text, is that service\'s URL', () => {
  const tabs = tabsFor({ radarr: 17001, sonarr: '17990', prowlarr: 9696, flaresolverr: 8191 }, { flare: true });

  assert.equal(tabs[0].url, 'http://127.0.0.1:17001');
  assert.equal(tabs[1].url, 'http://127.0.0.1:17990');
  assert.match(tabs[2].url, /^http:\/\/127\.0\.0\.1:\d+$/, 'loopback, never a name and never https');
});

test('a second activation reuses the view, and an unused tab creates none', () => {
  const { created, createView } = fakeViews();
  const shown = [];
  const host = createTabHost({
    ports: PORTS,
    createView,
    present(view) {
      shown.push(view);
    },
  });

  const first = host.activate('radarr');
  const second = host.activate('radarr');

  assert.equal(second, first, 'the same view, not a second Chromium view');
  assert.deepEqual(created, [first], 'the constructor ran once');
  assert.deepEqual(shown, [first, first], 'a reuse is still shown');
  assert.equal(host.active(), 'radarr');
  assert.equal(host.view('sonarr'), null, 'an unused tab costs nothing');
  assert.equal(host.view('prowlarr'), null);

  const sonarr = host.activate('sonarr');

  assert.notEqual(sonarr, first);
  assert.equal(created.length, 2, 'the second tab pays for its own view, once');
  assert.equal(host.activate('sonarr'), sonarr);
  assert.equal(host.view('prowlarr'), null);
});

test('a tab with no usable port is refused before any view is created', () => {
  const { created, createView } = fakeViews();

  assert.throws(
    () => createTabHost({ ports: { radarr: 7878, sonarr: 8989 }, createView }),
    (error) => {
      assert.ok(error instanceof TabsError);
      assert.match(error.message, /^prowlarr has no usable port \(undefined\)$/);
      return true;
    },
  );
  assert.deepEqual(created, [], 'a refusal creates no view');

  // A disabled FlareSolverr needs no port at all: the tab does not exist, so nothing loads.
  const threeOnly = createTabHost({ ports: { radarr: 7878, sonarr: 8989, prowlarr: 9696 }, createView });
  assert.deepEqual(threeOnly.tabs.map((tab) => tab.id), ['radarr', 'sonarr', 'prowlarr']);

  // The moment it is on, the tab it adds is the one that must have a port.
  assert.throws(
    () =>
      createTabHost({ ports: { radarr: 7878, sonarr: 8989, prowlarr: 9696 }, flare: true, createView }),
    /flaresolverr has no usable port \(undefined\)/,
  );
});

test('an unknown tab is refused and does not build a view', () => {
  const { created, createView } = fakeViews();
  const host = createTabHost({ ports: PORTS, createView });

  assert.throws(() => host.activate('lidarr'), /tab is not one of radarr, sonarr, prowlarr \(lidarr\)/);
  assert.deepEqual(created, []);
  assert.equal(host.active(), null);
});
