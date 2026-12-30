/**
 * The tab model: one tab per service, as data, with a view created only when the tab is shown.
 *
 * A tab is a service id, a label, and the URL built from the port the layout recorded. The view
 * that shows it is created the first time the tab is activated and reused after, so an unused
 * tab costs nothing - three services plus three Chromium views is a real resident cost, and a
 * tab the user has not opened should not pay it.
 *
 * The view constructor is an argument. The suite drives activation against a fake and never
 * opens a window; the main process hands Electron's `WebContentsView` when the window is real.
 */

/** The strip, in the order a user expects to find the services; FlareSolverr is the optional fourth. */
export const TABS = [
  { id: 'radarr', label: 'Radarr' },
  { id: 'sonarr', label: 'Sonarr' },
  { id: 'prowlarr', label: 'Prowlarr' },
  { id: 'flaresolverr', label: 'FlareSolverr' },
];

/**
 * The tabs whose service is optional: fetched on demand, and shown only while it is switched on.
 *
 * FlareSolverr is off until a person turns it on, so a tab pointing at its port on a machine
 * that never installed it is a button that loads nothing at all. The strip is Skipparr plus the
 * three bundled services on a fresh machine, and the fourth tab appears with the toggle.
 */
export const OPTIONAL_TABS = Object.freeze(['flaresolverr']);

/** Loopback, never a name that could resolve off this machine. */
const BIND = '127.0.0.1';

/** Named after the tab that could not be built, the way `LayoutError` is. */
export class TabsError extends Error {
  constructor(where, problem) {
    super(`${where} ${problem}`);
    this.name = 'TabsError';
    this.where = where;
  }
}

/**
 * The port the layout recorded, as a number.
 *
 * The in-memory answer is an integer. The file records the same port as text, so a numeric
 * string is the same port and anything else is a refusal - a tab that loaded a guess would be
 * a window pointed at the wrong process.
 */
function recordedPort(service, value) {
  const port = typeof value === 'string' && /^[0-9]+$/.test(value) ? Number(value) : value;

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new TabsError(service, `has no usable port (${value})`);
  }

  return port;
}

/** `http://127.0.0.1:<port>`, and nothing else this product would load a tab from. */
export function loopbackUrl(port) {
  return `http://${BIND}:${port}`;
}

/**
 * The persistent session a tab's view is given.
 *
 * Cookies for a host are shared across every port on that host, so Radarr, Sonarr and Prowlarr on
 * `127.0.0.1:<port>` would otherwise share one cookie jar. Electron's `partition` starting with
 * `persist:` gives the tab its own persistent session, so one service's cookie, cache and
 * localStorage cannot be read by another.
 */
export function partitionFor(service) {
  return `persist:${service}`;
}

/**
 * The tabs a strip carries, given whether the optional service is switched on.
 *
 * `chrome.mjs` reads this too, so the buttons the page paints and the tabs this host can
 * activate cannot name two different sets of services.
 */
export function shownTabs({ flare = false } = {}) {
  return TABS.filter(({ id }) => !OPTIONAL_TABS.includes(id) || flare === true);
}

/**
 * The tabs, in strip order, each pointing at its own loopback URL.
 *
 * Key order in `ports` is ignored: the strip is this module's order, not the order a caller
 * happened to write the object in. A missing or unusable port is a refusal before any view
 * exists, because a tab with no URL is a tab that would load nothing - and a service whose tab
 * is not carried needs no port at all.
 */
export function tabsFor(ports, { flare = false } = {}) {
  if (ports === null || typeof ports !== 'object') {
    throw new TabsError('tabs', 'were given no ports');
  }

  return shownTabs({ flare }).map(({ id, label }) => {
    const port = recordedPort(id, ports[id]);

    return { id, label, url: loopbackUrl(port), partition: partitionFor(id) };
  });
}

/**
 * A host that creates a view the first time a tab is activated and returns the same one after.
 *
 * `createView` is called with the tab, once. A second activation of the same id does not call
 * it again. `present` runs on every activation, including the reuse, so the window can show the
 * view it already holds. Neither is Electron: both are arguments, and an unused tab never
 * reaches either.
 */
export function createTabHost({ ports, flare = false, createView, present = () => {} }) {
  const tabs = tabsFor(ports, { flare });

  if (typeof createView !== 'function') {
    throw new TabsError('tabs', 'have no view constructor');
  }
  if (typeof present !== 'function') {
    throw new TabsError('tabs', 'were given a present that is not a function');
  }

  const byId = new Map(tabs.map((tab) => [tab.id, tab]));
  const views = new Map();
  let active = null;

  function activate(id) {
    const tab = byId.get(id);
    if (!tab) {
      throw new TabsError('tab', `is not one of ${tabs.map((item) => item.id).join(', ')} (${id})`);
    }

    let view = views.get(id);
    if (view === undefined) {
      view = createView(tab);
      if (view == null) {
        throw new TabsError(tab.id, 'view constructor returned nothing');
      }
      views.set(id, view);
    }

    active = id;
    present(view, tab);

    return view;
  }

  return {
    tabs,
    activate,
    /** The view already created for this tab, or `null` when the tab has never been shown. */
    view(id) {
      return views.get(id) ?? null;
    },
    /** The id of the tab last activated, or `null` before the first one. */
    active() {
      return active;
    },
  };
}
