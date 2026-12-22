import { extname, join, resolve, sep } from 'node:path';

/**
 * The shell's security policy: the preferences every view gets and the two URL shapes it loads.
 *
 * A tab shows a service's own page, and that page is the service's Chromium, not ours: nothing
 * it carries may reach Node, the preload, or any origin but its own loopback port. The policy is
 * data so the suite reads the exact preferences instead of a review trusting the call site, and
 * the allowlist is one function every navigation path is checked against.
 *
 * Our own page is the other shape: served from a scheme this product registers, never from
 * `file://`, because Chromium refuses a module `import` from an opaque origin and our chrome is
 * a module. The scheme answers one host and one directory, so the page a user opens Skipparr on
 * cannot be anything but ours.
 */

/** The exact `webPreferences` handed to every `WebContentsView`. */
export const WEB_PREFERENCES = Object.freeze({
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInWorker: false,
  nodeIntegrationInSubFrames: false,
  sandbox: true,
  webviewTag: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
});

/**
 * The preferences for one tab's view: the policy above plus its own persistent session.
 *
 * The partition is part of the tab data `tabs.mjs` builds, so the view that shows Radarr and the
 * one that shows Sonarr cannot share cookies, cache or localStorage merely because both are on
 * `127.0.0.1`. A tab without a `persist:<service>` partition is refused rather than given the
 * default session, which is the cross-service jar this exists to prevent.
 */
export function viewPreferences(tab) {
  if (
    tab === null ||
    typeof tab !== 'object' ||
    typeof tab.partition !== 'string' ||
    !/^persist:[a-z0-9-]+$/.test(tab.partition)
  ) {
    throw new TypeError('policy needs a tab with its own persist partition');
  }

  return { ...WEB_PREFERENCES, partition: tab.partition };
}

const BIND = '127.0.0.1';

/**
 * Whether a URL is loopback over plain HTTP on 127.0.0.1 and nothing else.
 *
 * A name is refused even when it would resolve to loopback, because DNS is not part of the
 * product, and a parse failure is refused rather than caught later by Chromium.
 */
export function isAllowedUrl(value) {
  if (typeof value !== 'string' || value.length === 0) return false;

  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }

  return url.protocol === 'http:' && url.hostname === BIND;
}

/** The scheme our own chrome is served from: registered privileged before the app is ready. */
export const CHROME_SCHEME = 'app';

/** The one host that scheme answers on, so a second document cannot be served under it. */
const CHROME_HOST = 'skipparr';

/** The page the window opens on: our chrome, and the only page the window is allowed to load. */
export const CHROME_URL = `${CHROME_SCHEME}://${CHROME_HOST}/index.html`;

/**
 * What each file our chrome is made of is served as.
 *
 * Chromium refuses a module script whose content type is not JavaScript, and a handler that
 * answered every byte as `application/octet-stream` would load a page with a bar that never
 * paints - the failure this table is here to prevent.
 */
const CHROME_TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

/**
 * Whether a URL is our own page: this scheme, this host, and nothing else.
 *
 * A navigation anywhere else is refused rather than followed, so the window that shows Skipparr
 * cannot become a browser. The path is not judged here - `chromeFile` is the one that decides
 * what may be read, and it refuses before a byte is served.
 */
export function isChromeUrl(value) {
  if (typeof value !== 'string' || value.length === 0) return false;

  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }

  return url.protocol === `${CHROME_SCHEME}:` && url.hostname === CHROME_HOST;
}

/**
 * The file a chrome URL names, inside `root`, with the type it is served as - or `null`.
 *
 * `null` is the refusal, and it is answered before anything is read: a path that climbs out of
 * the renderer tree, a Windows drive, a backslash, an empty path or an extension this product
 * does not ship is not our chrome. The prefix check after the join is the belt to the segments'
 * braces, because a resolver on a platform with different separators is exactly where a
 * traversal survives a check written for another one.
 */
export function chromeFile(url, root) {
  if (typeof root !== 'string' || root === '') {
    throw new TypeError('chrome needs a directory to be served from');
  }
  if (isChromeUrl(url) === false) return null;

  let relative;
  try {
    relative = decodeURIComponent(new URL(url).pathname).replace(/^\/+/, '');
  } catch {
    // An escape the parser cannot decode is not a path this product wrote, so it is not ours.
    return null;
  }
  if (relative === '' || relative.includes('\\') || /^[A-Za-z]:/.test(relative)) return null;

  const segments = relative.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return null;

  const type = CHROME_TYPES[extname(relative).toLowerCase()];
  if (type === undefined) return null;

  const base = resolve(root);
  const file = resolve(join(base, ...segments));
  if (file !== base && !file.startsWith(`${base}${sep}`)) return null;

  return { file, type };
}

/**
 * Apply the policy to one view's `webContents`.
 *
 * Navigation, `window.open` and a `<webview>` attachment are each checked against the loopback
 * allowlist. A refusal calls `preventDefault`, or answers `deny` for the window-open handler.
 * The function takes the `webContents` as an argument so the suite can drive it with a fake
 * that never launches Electron.
 */
export function applyPolicy(webContents) {
  if (webContents == null || typeof webContents.on !== 'function') {
    throw new TypeError('policy needs a webContents to harden');
  }

  webContents.on('will-navigate', (event, url) => {
    if (!isAllowedUrl(url)) event.preventDefault();
  });

  if (typeof webContents.setWindowOpenHandler === 'function') {
    webContents.setWindowOpenHandler(({ url }) => ({
      action: isAllowedUrl(url) ? 'allow' : 'deny',
    }));
  }

  webContents.on('will-attach-webview', (event, webPreferences, params) => {
    if (!isAllowedUrl(params?.src)) {
      event.preventDefault();

      return;
    }

    Object.assign(webPreferences, WEB_PREFERENCES);
  });
}
