/**
 * The shell's security policy: the preferences every view gets and the one URL shape it loads.
 *
 * A tab shows a service's own page, and that page is the service's Chromium, not ours: nothing
 * it carries may reach Node, the preload, or any origin but its own loopback port. The policy is
 * data so the suite reads the exact preferences instead of a review trusting the call site, and
 * the allowlist is one function every navigation path is checked against.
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
