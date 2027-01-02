import { shownTabs } from './tabs.mjs';

/**
 * Our own chrome: the strip across the top, the bar along the bottom, the rectangle a service
 * view may fill between them, the one activation the page is allowed to ask for, and the channel
 * the bar's reports arrive on.
 *
 * The page under `app/renderer/` paints the strip and the bar itself. What it cannot do is
 * decide what the window shows, so a button's click travels through the preload bridge to this
 * module, and this module either asks the tab host for that service's view or hides every view
 * so the page beneath the strip is what a user sees.
 *
 * The heights are data and the page's stylesheet spells the same two numbers as its own
 * `--strip-height` and `--bar-height`; `test/chrome.test.js` reads both, so the rectangle a view
 * is given and the strip painted over it cannot drift apart. Everything here takes its
 * collaborators as arguments, so the suite drives an activation without a window.
 */

/** The strip's first button, and the id that presents no service view at all. */
export const CHROME_TAB = 'skipparr';

/** The height the status strip occupies above the tabs at the top of the window, in pixels. */
export const STATUS_HEIGHT = 28;

/** The height the tab strip occupies under it, in pixels. */
export const STRIP_HEIGHT = 34;

/** The height the bar occupies at the bottom of the window, in pixels. */
export const BAR_HEIGHT = 28;

/**
 * The height the log drawer occupies when it is open, in pixels.
 *
 * It sits between the content area and the bar, so a service view never covers it and the bar
 * stays under both. The page's stylesheet spells the same number as `--log-height`, and
 * `test/chrome.test.js` reads both: a drawer painted taller than its bound is a drawer a view
 * paints over.
 */
export const LOG_HEIGHT = 140;

/** The one channel our page may send on: a tab id, and nothing else. */
export const ACTIVATE_CHANNEL = 'skipparr:activate';

/**
 * The channel the bar's reports arrive on: the window speaks, our own page listens.
 *
 * The page cannot read a service - it has no key and no socket - so the reports are read in the
 * main process and pushed here. One channel for the bar, spelled in `app/preload.cjs` as well,
 * and `test/chrome.test.js` reads both so the two cannot drift.
 */
export const STATUS_CHANNEL = 'skipparr:status';

/**
 * The channel our own page's panel arrives on: the version this build is running and the bytes
 * its processes occupy, both read in the main process and pushed to the page.
 */
export const ABOUT_CHANNEL = 'skipparr:about';

/** The channel the log drawer arrives on: open or closed, the active service, and its tail. */
export const LOG_CHANNEL = 'skipparr:log';

/** The one channel our page may ask a restart on: a service id, and nothing else. */
export const RESTART_CHANNEL = 'skipparr:restart';

/** The one channel our page may open or close the drawer on: `true` or `false`. */
export const PANE_CHANNEL = 'skipparr:pane';

/**
 * The channel the first run arrives on: the questions to ask, or the refusal an answer earned.
 *
 * The page cannot read our state file and may not import the state machine - it is served from
 * the renderer tree alone - so both travel here, and a launch already answered hears `answered`
 * and paints no form at all.
 */
export const WIZARD_CHANNEL = 'skipparr:wizard';

/** The one channel our page may send a first run's answers on: the answers, and nothing else. */
export const WIZARD_ANSWER_CHANNEL = 'skipparr:wizard-answer';

/**
 * The channel the wiring readback arrives on: the four promised pieces, each with what the
 * services answered about it.
 *
 * The page cannot read a service - it has no key and no socket - so the readback is made in the
 * main process once the plan has run, and the verdict travels here as data.
 */
export const WIRING_CHANNEL = 'skipparr:wiring';

/** The channel the FlareSolverr toggle's state arrives on: enabled plus off/installing/running/error. */
export const FLARE_CHANNEL = 'skipparr:flare';

/** The one channel our page may switch FlareSolverr on or off on: a boolean, and nothing else. */
export const FLARE_TOGGLE_CHANNEL = 'skipparr:flare-toggle';

/**
 * The channel the update answer arrives on: what the feed said, how this build compares, and the
 * asset an available answer carries.
 *
 * The page cannot read `latest.yml` - it has no socket and no key - so the read happens in the main
 * process and the answer travels here. `UPDATE_CHECK_CHANNEL` is the one thing the page may ask: a
 * check now, with nothing in it, because the only update this product fetches is its own.
 */
export const UPDATE_CHANNEL = 'skipparr:update';

export const UPDATE_CHECK_CHANNEL = 'skipparr:update-check';

/**
 * The one channel our page may turn either update switch on or off on.
 *
 * It carries one of two words and a boolean - `automatic` or `installOnQuit` - and the window decides
 * whether the pair is allowed: install-on-quit with nothing downloaded is stored as off, because a
 * promise the app cannot keep is not a preference.
 */
export const UPDATE_SETTINGS_CHANNEL = 'skipparr:update-settings';

/** The one name the preload exposes to our page, and no service view is given it. */
export const BRIDGE_NAME = 'skipparr';

/**
 * The three navigation controls a service tab carries, in the order the strip paints them.
 *
 * A service's own page is the interface, and the way back through its history is part of using
 * it. There is no fourth: address bar, home and stop belong to a browser, and this window is not
 * one.
 */
export const NAV_ACTIONS = Object.freeze(['back', 'forward', 'refresh']);

/** The one channel our page may navigate the active service view on: an action, and nothing else. */
export const NAV_CHANNEL = 'skipparr:nav';

/**
 * The channel the active view's history arrives on: which service is on screen, and whether the
 * view has a page behind it or ahead of it. The page paints the three buttons from this and
 * decides nothing itself.
 */
export const NAV_STATE_CHANNEL = 'skipparr:nav-state';

/** Named after the chrome that could not be built, the way `TabsError` is. */
export class ChromeError extends Error {
  constructor(where, problem) {
    super(`${where} ${problem}`);
    this.name = 'ChromeError';
    this.where = where;
  }
}

/**
 * The strip's buttons, in the order a user reads them: Skipparr first, then one per service.
 *
 * The labels and the service order are the tab model's, so the strip and the views it presents
 * cannot name two different sets of services. The optional fourth rides with its toggle: a
 * FlareSolverr nobody turned on owns no button, and so owns no view either.
 */
export function stripTabs({ flare = false } = {}) {
  return [{ id: CHROME_TAB, label: 'Skipparr' }, ...shownTabs({ flare }).map(({ id, label }) => ({ id, label }))];
}

/** A pixel count, refused rather than floored: a view placed on a guess is a view in the wrong spot. */
function pixels(where, value) {
  if (!Number.isInteger(value) || value < 0) {
    throw new ChromeError(where, `is not a pixel count (${value})`);
  }

  return value;
}

/**
 * The rectangles the window's chrome is laid out from.
 *
 * `status` and `strip` are the two top bands - the status LEDs above the tabs - `bar` the bottom
 * one, `content` the hole between them that a service view is ever given, so a view covers
 * neither the status strip nor the tabs nor the bottom bar, and `log` the drawer that opens under
 * the content area when a person asks for a service's tail. The drawer comes out of `content`,
 * never out of the bar: the bar is chrome, and a window too short for both keeps the status and
 * tabs first, then the bar, and collapses the drawer before either.
 *
 * A window shorter than its own chrome is not a refusal - it is a window the OS can shrink for a
 * moment - so the rectangles collapse to zero height rather than going negative.
 */
export function chromeBounds(width, height, { log = 0 } = {}) {
  const columns = pixels('chrome width', width);
  const rows = pixels('chrome height', height);
  const drawer = pixels('chrome log', log);

  const status = Math.min(STATUS_HEIGHT, rows);
  const afterStatus = rows - status;
  const strip = Math.min(STRIP_HEIGHT, afterStatus);
  const left = afterStatus - strip;
  const bar = Math.min(BAR_HEIGHT, left);
  const pane = Math.min(drawer, Math.max(0, left - bar));
  const content = Math.max(0, left - bar - pane);
  const logY = status + strip + content;
  const barY = logY + pane;

  return {
    status: { x: 0, y: 0, width: columns, height: status },
    strip: { x: 0, y: status, width: columns, height: strip },
    content: { x: 0, y: status + strip, width: columns, height: content },
    log: { x: 0, y: logY, width: columns, height: pane },
    bar: { x: 0, y: barY, width: columns, height: bar },
  };
}

/**
 * The chrome's one decision: which view an activation presents.
 *
 * `host` is the tab model's host - it creates a service's view the first time it is asked for
 * one - and `hideAll` is how the window takes every service view off the screen so our own page
 * shows through. Skipparr's button presents none of them, which is why it exists at all: a
 * window whose strip names only services has no way back to its own page.
 *
 * An id the strip does not carry is refused before either collaborator is called, because a
 * view built for a tab nobody rendered is a view with no button to leave it by.
 */
export function createChrome({ host, hideAll, navigate, flare = false }) {
  if (host === null || typeof host !== 'object' || typeof host.activate !== 'function') {
    throw new ChromeError('chrome', 'has no tab host to activate');
  }
  if (typeof hideAll !== 'function') {
    throw new ChromeError('chrome', 'has no way to hide the service views');
  }
  if (typeof navigate !== 'function') {
    throw new ChromeError('chrome', 'has no way to navigate a service view');
  }

  let tabs = stripTabs({ flare });
  let byId = new Map(tabs.map((tab) => [tab.id, tab]));
  let active = CHROME_TAB;

  function activate(id) {
    if (!byId.has(id)) {
      throw new ChromeError('tab', `is not one of ${[...byId.keys()].join(', ')} (${id})`);
    }

    if (id === CHROME_TAB) {
      hideAll();
    } else {
      host.activate(id);
    }

    active = id;

    return active;
  }

  /**
   * One of the three controls, against the service view on screen.
   *
   * The view is the host's, by the id this module already presents, so an action can only ever
   * reach the tab a person is looking at. Our own page has no service history, so asking there
   * is a refusal rather than a silently ignored click.
   */
  function navigateActive(action) {
    if (!NAV_ACTIONS.includes(action)) {
      throw new ChromeError('nav', `is not one of ${NAV_ACTIONS.join(', ')} (${action})`);
    }
    if (active === CHROME_TAB) {
      throw new ChromeError('nav', `has no service view on screen (${action})`);
    }

    navigate(active, action);

    return action;
  }

  return {
    get tabs() {
      return tabs;
    },
    activate,
    /** The tab last activated; the window opens on our own page, so this starts as Skipparr. */
    active() {
      return active;
    },
    /** Back, forward or refresh on the service on screen; Skipparr's own page has none. */
    navigate: navigateActive,
    /**
     * The FlareSolverr toggle's answer: the optional tab joins the strip when it is on and leaves
     * it when it is off.
     *
     * A window showing the tab it just stopped carrying comes back to our own page, because a
     * view behind a button the strip no longer paints has no way out. A service the strip still
     * carries is left exactly where it was.
     */
    setFlare(enabled) {
      tabs = stripTabs({ flare: enabled === true });
      byId = new Map(tabs.map((tab) => [tab.id, tab]));

      if (!byId.has(active)) {
        hideAll();
        active = CHROME_TAB;
      }

      return tabs;
    },
  };
}
