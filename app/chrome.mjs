import { TABS } from './tabs.mjs';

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

/** The height the strip occupies at the top of the window, in pixels. */
export const STRIP_HEIGHT = 34;

/** The height the bar occupies at the bottom of the window, in pixels. */
export const BAR_HEIGHT = 28;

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

/** The one name the preload exposes to our page, and no service view is given it. */
export const BRIDGE_NAME = 'skipparr';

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
 * cannot name two different sets of services.
 */
export function stripTabs() {
  return [{ id: CHROME_TAB, label: 'Skipparr' }, ...TABS.map(({ id, label }) => ({ id, label }))];
}

/** A pixel count, refused rather than floored: a view placed on a guess is a view in the wrong spot. */
function pixels(where, value) {
  if (!Number.isInteger(value) || value < 0) {
    throw new ChromeError(where, `is not a pixel count (${value})`);
  }

  return value;
}

/**
 * The three rectangles the window's chrome is laid out from.
 *
 * `strip` is the top band, `bar` the bottom one, and `content` the hole between them: the one
 * rectangle a service view is ever given, so a view covers neither the strip nor the bar. A
 * window shorter than its own chrome is not a refusal - it is a window the OS can shrink for a
 * moment - so the rectangles collapse to zero height rather than going negative.
 */
export function chromeBounds(width, height) {
  const columns = pixels('chrome width', width);
  const rows = pixels('chrome height', height);

  const strip = Math.min(STRIP_HEIGHT, rows);
  const content = Math.max(0, rows - STRIP_HEIGHT - BAR_HEIGHT);
  const barY = strip + content;

  return {
    strip: { x: 0, y: 0, width: columns, height: strip },
    content: { x: 0, y: strip, width: columns, height: content },
    bar: { x: 0, y: barY, width: columns, height: Math.max(0, Math.min(BAR_HEIGHT, rows - barY)) },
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
export function createChrome({ host, hideAll }) {
  if (host === null || typeof host !== 'object' || typeof host.activate !== 'function') {
    throw new ChromeError('chrome', 'has no tab host to activate');
  }
  if (typeof hideAll !== 'function') {
    throw new ChromeError('chrome', 'has no way to hide the service views');
  }

  const tabs = stripTabs();
  const byId = new Map(tabs.map((tab) => [tab.id, tab]));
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

  return {
    tabs,
    activate,
    /** The tab last activated; the window opens on our own page, so this starts as Skipparr. */
    active() {
      return active;
    },
  };
}
