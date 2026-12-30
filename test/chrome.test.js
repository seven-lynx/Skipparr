import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  ACTIVATE_CHANNEL,
  BAR_HEIGHT,
  BRIDGE_NAME,
  CHROME_TAB,
  ChromeError,
  LOG_CHANNEL,
  LOG_HEIGHT,
  NAV_ACTIONS,
  NAV_CHANNEL,
  NAV_STATE_CHANNEL,
  PANE_CHANNEL,
  RESTART_CHANNEL,
  STATUS_CHANNEL,
  STATUS_HEIGHT,
  STRIP_HEIGHT,
  chromeBounds,
  createChrome,
  stripTabs,
} from '../app/chrome.mjs';
import { navPane } from '../app/renderer/nav.js';
import { serviceRows, servicesMarkup } from '../app/renderer/services.js';

/**
 * Our own chrome: the strip across the top, the bar along the bottom, the rectangle a service
 * view is given between them, and the one activation the page forwards.
 *
 * Nothing here opens a window. The tab host is a fake, `hideAll` is a counter, and the page and
 * the preload are read as text: the heights the stylesheet paints and the heights the bounds
 * reserve are the same two numbers, and the strip's buttons are the model's ids. The page cannot
 * import this module - it is served from the renderer tree and may import nothing outside it -
 * so the drift between the paint and the model is what these reads are for.
 */

const PAGE = readFileSync(new URL('../app/renderer/index.html', import.meta.url), 'utf8');
const PRELOAD = readFileSync(new URL('../app/preload.cjs', import.meta.url), 'utf8');
const MAIN = readFileSync(new URL('../app/main.mjs', import.meta.url), 'utf8');

/** A host and a hide that record what an activation asked for, and nothing else. */
function fakeChrome({ flare = false } = {}) {
  const presented = [];
  const hidden = [];
  const navigated = [];

  return {
    presented,
    hidden,
    navigated,
    chrome: createChrome({
      host: {
        activate(id) {
          presented.push(id);
        },
      },
      hideAll() {
        hidden.push('hidden');
      },
      navigate(service, action) {
        navigated.push([service, action]);
      },
      flare,
    }),
  };
}

test('the strip is Skipparr and the three services, and the optional fourth only while it is on', () => {
  assert.deepEqual(stripTabs(), [
    { id: 'skipparr', label: 'Skipparr' },
    { id: 'radarr', label: 'Radarr' },
    { id: 'sonarr', label: 'Sonarr' },
    { id: 'prowlarr', label: 'Prowlarr' },
  ]);
  assert.equal(stripTabs({ flare: true }).length, 5, 'a machine that turned FlareSolverr on sees the fourth tab');
  assert.deepEqual(stripTabs({ flare: true }).at(-1), { id: 'flaresolverr', label: 'FlareSolverr' });
  assert.equal(stripTabs()[0].id, CHROME_TAB, 'Skipparr is the way back, so it is first');
});

test('the bounds leave the status and tab strips at the top and the bar at the bottom uncovered', () => {
  const { status, strip, content, bar } = chromeBounds(1440, 900);

  assert.deepEqual(status, { x: 0, y: 0, width: 1440, height: STATUS_HEIGHT });
  assert.deepEqual(strip, { x: 0, y: STATUS_HEIGHT, width: 1440, height: STRIP_HEIGHT });
  assert.deepEqual(content, {
    x: 0,
    y: STATUS_HEIGHT + STRIP_HEIGHT,
    width: 1440,
    height: 900 - STATUS_HEIGHT - STRIP_HEIGHT - BAR_HEIGHT,
  });
  assert.deepEqual(bar, { x: 0, y: 900 - BAR_HEIGHT, width: 1440, height: BAR_HEIGHT });
  assert.equal(content.y + content.height, bar.y, 'a view stops where the bar begins');
  assert.ok(content.height > 0, 'the three services still get a window to live in');
});

test('a window shorter than its own chrome yields no negative rectangle', () => {
  for (const height of [40, 20, 0]) {
    const { status, strip, content, log, bar } = chromeBounds(960, height, { log: LOG_HEIGHT });

    assert.equal(content.height, 0, `${height}px leaves no content area`);

    for (const rect of [status, strip, content, log, bar]) {
      assert.ok(rect.height >= 0, 'no rectangle has a negative height');
      assert.ok(rect.y >= 0 && rect.y + rect.height <= height, 'nothing hangs below the window');
    }
  }
});

test('an open drawer comes out of the content area and leaves the bar where it was', () => {
  const { content, log, bar } = chromeBounds(1440, 900, { log: LOG_HEIGHT });

  assert.equal(content.height, 900 - STATUS_HEIGHT - STRIP_HEIGHT - BAR_HEIGHT - LOG_HEIGHT, 'the drawer costs content');
  assert.deepEqual(log, { x: 0, y: content.y + content.height, width: 1440, height: LOG_HEIGHT });
  assert.equal(log.y + log.height, bar.y, 'the drawer stops where the bar begins');
  assert.equal(bar.height, BAR_HEIGHT, 'the bar keeps the height it had');
});

test('a window too short for both keeps the bar and collapses the drawer first', () => {
  const { content, log, bar } = chromeBounds(960, 70, { log: LOG_HEIGHT });

  assert.equal(log.height, 0, 'the drawer goes before the bar does');
  assert.equal(content.height, 0);
  assert.equal(bar.height, 70 - STATUS_HEIGHT - STRIP_HEIGHT, 'the bar takes what is left below the top strips');
  assert.equal(bar.y + bar.height, 70, 'and still reaches the bottom of the window');
});

test('a size that is not a pixel count is refused', () => {
  for (const size of [['1440', 900], [1440, -1], [Number.NaN, 900], [1440, 12.5], [undefined, 900]]) {
    assert.throws(() => chromeBounds(...size), ChromeError);
  }
});

test("a service activation presents that tab's view, and Skipparr's presents none", () => {
  const { chrome, presented, hidden } = fakeChrome();

  assert.equal(chrome.active(), CHROME_TAB, 'the window opens on our own page');

  assert.equal(chrome.activate('radarr'), 'radarr');
  assert.deepEqual(presented, ['radarr'], 'the host is asked for that service');
  assert.deepEqual(hidden, [], 'presenting a service hides nothing, the host does that itself');

  assert.equal(chrome.activate(CHROME_TAB), CHROME_TAB);
  assert.deepEqual(presented, ['radarr'], 'Skipparr asks the host for no view at all');
  assert.deepEqual(hidden, ['hidden'], 'and every service view is hidden instead');
});

test('a tab the strip does not carry is refused before either collaborator runs', () => {
  const { chrome, presented, hidden } = fakeChrome();

  assert.throws(
    () => chrome.activate('lidarr'),
    /tab is not one of skipparr, radarr, sonarr, prowlarr \(lidarr\)/,
  );
  assert.deepEqual(presented, []);
  assert.deepEqual(hidden, []);
  assert.equal(chrome.active(), CHROME_TAB, 'a refusal presents nothing and changes nothing');

  assert.throws(() => createChrome({ host: {}, hideAll: () => {}, navigate: () => {} }), ChromeError);
  assert.throws(() => createChrome({ host: { activate: () => {} }, navigate: () => {} }), ChromeError);
  assert.throws(
    () => createChrome({ host: { activate: () => {} }, hideAll: 'all', navigate: () => {} }),
    ChromeError,
  );
  assert.throws(() => createChrome({ host: { activate: () => {} }, hideAll: () => {} }), ChromeError);
});

test('the optional tab appears with its toggle and leaves with it, never leaving a hidden tab active', () => {
  const { chrome, presented, hidden } = fakeChrome();

  assert.throws(
    () => chrome.activate('flaresolverr'),
    /tab is not one of skipparr, radarr, sonarr, prowlarr \(flaresolverr\)/,
    'a disabled FlareSolverr owns no button for the page to send',
  );

  assert.deepEqual(
    chrome.setFlare(true).map((tab) => tab.id),
    ['skipparr', 'radarr', 'sonarr', 'prowlarr', 'flaresolverr'],
    'turning the toggle on adds the tab',
  );
  assert.equal(chrome.activate('flaresolverr'), 'flaresolverr');
  assert.deepEqual(presented, ['flaresolverr']);

  chrome.setFlare(false);
  assert.deepEqual(
    chrome.tabs.map((tab) => tab.id),
    ['skipparr', 'radarr', 'sonarr', 'prowlarr'],
    'and turning it off removes it again',
  );
  assert.equal(chrome.active(), CHROME_TAB, 'the window comes back to our own page');
  assert.deepEqual(hidden, ['hidden'], 'and no service view is left on screen');
  assert.throws(() => chrome.activate('flaresolverr'), ChromeError);

  const service = fakeChrome({ flare: true });
  service.chrome.activate('radarr');
  service.chrome.setFlare(false);
  assert.equal(service.chrome.active(), 'radarr', 'a service the strip still carries stays where it was');
  assert.deepEqual(service.hidden, [], 'and its view is not hidden');
});

test('back, forward and refresh act on the service view on screen and are refused on Skipparr', () => {
  const { chrome, navigated } = fakeChrome({ flare: true });
  assert.deepEqual(NAV_ACTIONS, ['back', 'forward', 'refresh'], 'three controls, and no fourth');

  assert.throws(
    () => chrome.navigate('back'),
    /nav has no service view on screen \(back\)/,
    'our own page has no service history to walk',
  );
  assert.deepEqual(navigated, [], 'and nothing was asked of a view');

  chrome.activate('sonarr');
  assert.equal(chrome.navigate('back'), 'back');
  chrome.navigate('forward');
  chrome.navigate('refresh');
  assert.deepEqual(navigated, [
    ['sonarr', 'back'],
    ['sonarr', 'forward'],
    ['sonarr', 'refresh'],
  ]);

  chrome.activate('radarr');
  chrome.navigate('refresh');
  assert.deepEqual(navigated.at(-1), ['radarr', 'refresh'], 'the controls follow the tab on screen');

  assert.throws(() => chrome.navigate('stop'), /nav is not one of back, forward, refresh \(stop\)/);
});

test('the nav controls are hidden on our own page and disabled when the history has nowhere to go', () => {
  assert.deepEqual(navPane({ service: null }), {
    service: null,
    visible: false,
    back: false,
    forward: false,
    refresh: false,
  });
  assert.deepEqual(navPane({ service: 'sonarr', back: true, forward: false }), {
    service: 'sonarr',
    visible: true,
    back: true,
    forward: false,
    refresh: true,
  });
  assert.deepEqual(navPane({}), navPane({ service: null }), 'nothing said is no service on screen');
  assert.deepEqual(
    navPane({ service: 'sonarr', back: 'yes', forward: 1 }).back,
    false,
    'a flag that is not true is not a button a person can press',
  );
});

test('the page carries the three nav buttons and hears their state from the window', () => {
  const navButtons = [...PAGE.matchAll(/<button[^>]*data-nav="([^"]+)"/g)].map(([, action]) => action);
  assert.deepEqual(navButtons, [...NAV_ACTIONS], 'one button per nav action, in the strip');
  assert.match(PAGE, /id="nav"[^>]*hidden/, 'the controls start hidden: the window opens on our own page');
  assert.match(PAGE, /skipparr\?\.onNavState\?\./, 'the page hears which service is on screen');
  assert.match(PAGE, /skipparr\?\.nav\?\.\(button\.dataset\.nav\)/, 'and asks the window to navigate');
  assert.match(PRELOAD, new RegExp(`send\\('${NAV_CHANNEL}'`), 'on the one nav channel');
  assert.match(PRELOAD, new RegExp(`on\\('${NAV_STATE_CHANNEL}'`), 'and hears the state the window measured');
});

test('the Skipparr page lists each service with the version and state its own report named', () => {
  const reports = {
    radarr: { version: '5.14.0.9383', health: [] },
    sonarr: { version: '4.0.15.2941', health: [{ type: 'warning', message: 'indexer failed' }] },
    prowlarr: null,
    flaresolverr: { enabled: false },
  };

  const rows = serviceRows(reports);
  assert.deepEqual(
    rows.map((row) => [row.id, row.version, row.state, row.health]),
    [
      ['radarr', '5.14.0.9383', 'running', 'no issues'],
      ['sonarr', '4.0.15.2941', 'running', '1 warning'],
      ['prowlarr', 'unknown', 'down', ''],
      ['flaresolverr', 'unknown', 'off', ''],
    ],
    'the version is the service\'s own answer, and a service that did not answer says down',
  );

  const markup = servicesMarkup(rows);
  assert.match(markup, /data-service="radarr"[^>]*data-state="running"/, 'the panel carries each service by id');
  assert.match(markup, /data-service="prowlarr"[^>]*data-state="down"/, 'and its state as a fact a reviewer can read');
  assert.match(markup, /5\.14\.0\.9383/, 'the version the service reported is painted');

  assert.match(PAGE, /<section id="services"/, 'the Skipparr page has the panel');
  assert.match(PAGE, /servicesMarkup\(serviceRows\(reports\)\)/, 'and paints it from the same reports the strip reads');
  assert.match(
    PAGE,
    /onStatus\?\.\(\(reports\) => \{\s*window\.renderStatus\(reports\);\s*window\.renderServices\(reports\);/,
    'one status message paints both the strip and the panel',
  );
});

test("the page paints a status strip, a tab strip, a bar and a drawer at the heights the model reserves", () => {
  const statusHeight = PAGE.match(/--status-height:\s*(\d+)px/);
  const stripHeight = PAGE.match(/--strip-height:\s*(\d+)px/);
  const barHeight = PAGE.match(/--bar-height:\s*(\d+)px/);
  const logHeight = PAGE.match(/--log-height:\s*(\d+)px/);

  assert.ok(statusHeight, 'the page names the height it paints the status strip at');
  assert.equal(Number(statusHeight[1]), STATUS_HEIGHT, 'the status strip painted is the top band reserved');
  assert.ok(stripHeight, 'the page names the height it paints the strip at');
  assert.equal(Number(stripHeight[1]), STRIP_HEIGHT, 'the strip painted is the strip reserved');
  assert.ok(barHeight, 'the page names the height it paints the bar at');
  assert.equal(Number(barHeight[1]), BAR_HEIGHT, 'the bar painted is the bar reserved');
  assert.ok(logHeight, 'the page names the height it paints the drawer at');
  assert.equal(Number(logHeight[1]), LOG_HEIGHT, 'the drawer painted is the drawer reserved');

  const ids = [...PAGE.matchAll(/<button[^>]*data-tab="([^"]+)"/g)].map(([, id]) => id);
  assert.deepEqual(
    ids,
    stripTabs({ flare: true }).map((tab) => tab.id),
    'one button per tab the strip can carry, in strip order',
  );
  assert.match(PAGE, /data-tab="flaresolverr"[^>]*hidden/, 'the optional tab starts hidden on a fresh machine');
  assert.match(PAGE, /flareTab\.hidden = !shown\.enabled/, 'and is shown exactly while the toggle is on');
  assert.match(PAGE, /globalThis\.skipparr\?\.activate\(/, 'a click asks the window rather than deciding');
});

test("the page hears the bar's reports over the one bridge rather than asking a service itself", () => {
  assert.match(PAGE, /skipparr\?\.onStatus\?\.\(/, 'it subscribes to the reads the window makes');
  assert.match(PAGE, /window\.renderStatus\(reports\)/, 'and paints them with the one function the bar has');

  // The page has no key and no socket: every version it shows was read in the main process.
  assert.doesNotMatch(PAGE, /fetch\(|XMLHttpRequest/, 'no service is reached from the page');
});

test('the drawer is closed until the window says otherwise, and asks before it shows anything', () => {
  assert.match(PAGE, /<section id="logpane"[^>]*hidden/, 'the pane starts hidden');
  assert.match(PAGE, /id="log-toggle"[^>]*aria-pressed="false"/, 'and so does its button');
  assert.match(PAGE, /skipparr\?\.onLog\?\.\(/, 'it hears the drawer from the window');
  assert.match(PAGE, /skipparr\?\.log\?\.\(/, 'it asks the window to open or close it');
  assert.match(PAGE, /skipparr\?\.restart\?\.\(/, 'and asks for a restart by service id');
});

test("the preload exposes one bridge, one request and one subscription, on the model's names", () => {
  assert.match(PRELOAD, new RegExp(`exposeInMainWorld\\('${BRIDGE_NAME}'`), 'the page finds one name');
  assert.match(PRELOAD, new RegExp(`send\\('${ACTIVATE_CHANNEL}'`), 'on the channel the main process listens to');
  assert.match(PRELOAD, new RegExp(`on\\('${STATUS_CHANNEL}'`), "on the channel the bar's reports arrive on");
  assert.match(PRELOAD, new RegExp(`on\\('${LOG_CHANNEL}'`), 'and on the one the drawer arrives on');
  assert.match(PRELOAD, new RegExp(`send\\('${RESTART_CHANNEL}'`), 'one restart, by service id');
  assert.match(PRELOAD, new RegExp(`send\\('${PANE_CHANNEL}'`), 'and one drawer, open or closed');
  assert.match(PRELOAD, /require\('electron'\)/, 'a sandboxed preload loads the electron module');

  // The page asks with one verb and cannot reach anything else; the one channel it hears is the
  // bar's, named in the bridge rather than chosen by the page.
  assert.doesNotMatch(
    PRELOAD,
    /ipcRenderer\.(?:invoke|sendSync|postMessage)/,
    'one request verb, and no second way to ask',
  );
  assert.doesNotMatch(PRELOAD, /require\('node:/, 'no built-in reaches the page');
});

test('main hands the preload to its own page and never to a service view', () => {
  assert.match(MAIN, /preload: CHROME_PRELOAD/, 'the window carries the bridge');
  assert.match(MAIN, /preload\.cjs/);
  assert.match(
    MAIN,
    /new WebContentsView\(\{ webPreferences: viewPreferences\(tab\) \}\)/,
    'a service view keeps the policy plus its own session partition, so it cannot ask for anything else',
  );
  assert.match(MAIN, /ipcMain\.on\(ACTIVATE_CHANNEL/);
  assert.match(MAIN, /event\.sender !== mainWindow\.webContents/, 'only our own page may activate');
  assert.match(MAIN, /createChrome\(/);
  assert.match(MAIN, /ipcMain\.on\(NAV_CHANNEL/, 'the page asks for nav on one channel');
  assert.match(
    MAIN,
    /navigationHistory\.goBack\(\)|navigationHistory\.goForward\(\)/,
    'back and forward walk the active view\'s own history',
  );
  assert.match(MAIN, /navigationHistory\.canGoBack\(\)/, 'and the state says when there is nowhere to go');
  assert.match(MAIN, /webContents\.reload\(\)/, 'refresh reloads the view it is on');
  assert.match(
    MAIN,
    /chromeBounds\(width, height, \{ log: logOpen \? LOG_HEIGHT : 0 \}\)\.content/,
    'a view fills the content area only, the drawer included',
  );
});
