/**
 * Our own page's one bridge: the strip asks the window to present a tab, and the bar hears the
 * reports the window read. That is all.
 *
 * This file is CommonJS on purpose. The page it belongs to is given `sandbox: true` like every
 * other view, and Electron runs a sandboxed preload as plain script: `require` there can load
 * the `electron` module and nothing else, and an `import` is refused. So the two channel names
 * are spelled here as well as in `app/chrome.mjs`, and `test/chrome.test.js` reads both so the
 * two cannot drift.
 *
 * No service view is given this preload, and the bridge carries one request and one subscription
 * per answer the window pushes rather than a channel of them: a page that can ask which tab to
 * show and hear what the three services and this build reported cannot read a file, spawn a
 * process or reach a service's API on its own.
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('skipparr', {
  /** Ask the window to present the tab `id`; the strip's buttons carry those ids. */
  activate: (id) => ipcRenderer.send('skipparr:activate', id),

  /**
   * Hear the bar's reports: one message per read of the three services.
   *
   * The channel is fixed here rather than taken from the page, so a page can hear what the window
   * chose to say and cannot subscribe to anything else. A handler that is not a function is
   * ignored instead of becoming a `TypeError` inside Electron's own dispatch.
   */
  onStatus: (handler) => {
    if (typeof handler !== 'function') return;

    ipcRenderer.on('skipparr:status', (_event, reports) => handler(reports));
  },

  /**
   * Hear what the window measured about itself: the version it is running and the bytes its own
   * processes occupy.
   *
   * One message per read, on the same fixed channel rule as the bar's: the page hears what the
   * window chose to say and cannot subscribe to anything else.
   */
  onAbout: (handler) => {
    if (typeof handler !== 'function') return;

    ipcRenderer.on('skipparr:about', (_event, facts) => handler(facts));
  },

  /**
   * Hear the log drawer: whether it is open, which service is on screen, and that service's
   * redacted tail. The window answers with its own state rather than the state the page asked
   * for, so a click that changed nothing cannot leave the page believing it did.
   */
  onLog: (handler) => {
    if (typeof handler !== 'function') return;

    ipcRenderer.on('skipparr:log', (_event, state) => handler(state));
  },

  /** Ask the window to start `id` again. One service, named; the page cannot name two. */
  restart: (id) => ipcRenderer.send('skipparr:restart', id),

  /** Ask the window to open or close the log drawer. */
  log: (open) => ipcRenderer.send('skipparr:pane', open === true),

  /**
   * Hear the first run: the questions to ask on a launch that was never answered, the refusal an
   * answer earned, or `answered` on a launch with nothing to ask.
   *
   * The questions are the state machine's own list and travel as data, because the page may
   * import nothing outside the renderer tree - and the one thing it must not carry is a second
   * copy of a question the plan has no answer for.
   */
  onWizard: (handler) => {
    if (typeof handler !== 'function') return;

    ipcRenderer.on('skipparr:wizard', (_event, payload) => handler(payload));
  },

  /**
   * Hand the window the answers a person typed. It is the state machine that validates them,
   * refuses one it cannot use and decides whether the first run is done; nothing is decided here.
   */
  answerWizard: (answers) => ipcRenderer.send('skipparr:wizard-answer', answers),

  /**
   * Hear what the three services hold, read back in the main process after the plan ran: one row
   * per promised piece, present or outstanding with its reason. `null` means nothing was read.
   */
  onWiring: (handler) => {
    if (typeof handler !== 'function') return;

    ipcRenderer.on('skipparr:wiring', (_event, facts) => handler(facts));
  },

  /**
   * Hear the FlareSolverr toggle: whether it is enabled and which of off, installing, running or
   * error it is in. One message per change, on the same fixed channel rule as the rest.
   */
  onFlare: (handler) => {
    if (typeof handler !== 'function') return;

    ipcRenderer.on('skipparr:flare', (_event, snapshot) => handler(snapshot));
  },

  /** Ask the window to switch FlareSolverr on or off; the window decides and answers on onFlare. */
  setFlare: (enabled) => ipcRenderer.send('skipparr:flare-toggle', enabled === true),

  /**
   * Ask the window to read the release feed now, and hear what it said.
   *
   * The request carries nothing: the only update this product fetches is its own, named by its own
   * feed, so a page with this bridge cannot ask the window to read any other address or save
   * anything anywhere.
   */
  checkForUpdates: () => ipcRenderer.send('skipparr:update-check'),

  /** Hear the answer to a check, and every later one: the state, both versions and the reason. */
  onUpdate: (handler) => {
    if (typeof handler !== 'function') return;

    ipcRenderer.on('skipparr:update', (_event, answer) => handler(answer));
  },

  /**
   * Turn one update switch on or off. `which` is `automatic` or `installOnQuit` and `on` is a
   * boolean; anything else is refused by the window rather than by this bridge.
   */
  setUpdateSettings: (which, on) => ipcRenderer.send('skipparr:update-settings', which, on === true),

  /**
   * Ask the window to navigate the service on screen: `back`, `forward` or `refresh`.
   *
   * The page cannot reach a service view - it has no webContents - so the action travels to the
   * main process, which applies it to the tab the strip is presenting.
   */
  nav: (action) => ipcRenderer.send('skipparr:nav', action),

  /**
   * Hear what the service on screen allows: its id, and whether its own history has a page
   * behind it or ahead of it. `service` is null on our own page, which has no history.
   */
  onNavState: (handler) => {
    if (typeof handler !== 'function') return;

    ipcRenderer.on('skipparr:nav-state', (_event, state) => handler(state));
  },
});
