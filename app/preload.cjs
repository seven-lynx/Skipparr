/**
 * Our own page's one bridge: the strip asks the window to present a tab, and that is all.
 *
 * This file is CommonJS on purpose. The page it belongs to is given `sandbox: true` like every
 * other view, and Electron runs a sandboxed preload as plain script: `require` there can load
 * the `electron` module and nothing else, and an `import` is refused. So the one channel name
 * is spelled here as well as in `app/chrome.mjs`, and `test/chrome.test.js` reads both so the
 * two cannot drift.
 *
 * No service view is given this preload, and the bridge carries one function rather than a
 * channel of them: a page that can only ask which tab to show cannot read a file, spawn a
 * process or reach a service's API.
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('skipparr', {
  /** Ask the window to present the tab `id`; the strip's buttons carry those ids. */
  activate: (id) => ipcRenderer.send('skipparr:activate', id),
});
