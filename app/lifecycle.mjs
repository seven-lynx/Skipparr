import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The desktop application's lifecycle decisions, with Electron handed in rather than imported.
 *
 * The product has one instance: a second launch of a running Skipparr raises the first window
 * and exits without building a window of its own. Closing the window is not quitting - it hides
 * to the tray and leaves the three services running - while the tray's Quit stops every service
 * first and only then quits the app, so no child outlives the window. Start at login is a fact
 * written to `skipparr.json` under our state root, and the OS setting follows that fact rather
 * than a second copy of it.
 *
 * Nothing here requires Electron at import time. The `app` object, the `Tray` constructor and
 * the `Menu` builder are arguments, so the suite drives every decision with fakes and never
 * opens a window or creates a tray icon.
 */

/** The one file our own handful of facts lives in, under `%LOCALAPPDATA%\Skipparr`. */
export const STATE_FILE = 'skipparr.json';

/** Named after the decision that earned it, the way `LogsError` is. */
export class LifecycleError extends Error {
  constructor(where, problem) {
    super(`${where} ${problem}`);
    this.name = 'LifecycleError';
    this.where = where;
  }
}

/** The state file under a root: `<root>\skipparr.json`. */
export function stateFile(root) {
  if (typeof root !== 'string' || root === '') {
    throw new LifecycleError('state', 'was given no root to live under');
  }

  return join(root, STATE_FILE);
}

/**
 * Our own facts, read back as an object, or an empty object before the file exists.
 *
 * A file that is there but is not a JSON object is a refusal: treating it as empty would erase
 * the facts a user already has on the next write, and guessing what it meant would be worse.
 */
export function readState(root, { read = readFileSync } = {}) {
  const file = stateFile(root);

  let text;
  try {
    text = read(file, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return {};

    throw new LifecycleError('state', `cannot be read (${error?.code ?? error?.message})`);
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new LifecycleError('state', `is not JSON (${error.message})`);
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new LifecycleError('state', 'is not a JSON object');
  }

  return parsed;
}

/**
 * Merges facts into the state file and answers the whole object now on disk.
 *
 * Existing facts are kept: the wizard's answers and this module's login fact share one file, and
 * a write of one must not drop the other. The file is written whole rather than appended so a
 * torn write cannot leave two objects one after the other in it.
 */
export function writeState(root, patch, { read = readFileSync, write = writeFileSync, mkdir = mkdirSync } = {}) {
  const file = stateFile(root);
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new LifecycleError('state', `was given ${JSON.stringify(patch)} instead of an object of facts`);
  }

  const next = { ...readState(root, { read }), ...patch };

  try {
    mkdir(root, { recursive: true });
    write(file, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  } catch (error) {
    throw new LifecycleError('state', `cannot be written (${error?.code ?? error?.message})`);
  }

  return next;
}

/** Whether a supplied app can apply the OS login item, refusing one that cannot. */
function loginItemApp(app) {
  if (app === undefined) return null;
  if (app === null || typeof app.setLoginItemSettings !== 'function') {
    throw new LifecycleError('start at login', 'was given an app without setLoginItemSettings');
  }

  return app;
}

/**
 * Sets start at login: the fact goes into our state file and the OS login item follows it.
 *
 * The state file is the source of truth, so it is written first and `applyStartAtLogin` replays
 * it on the next launch if the OS call fails. The app is optional so the fact can be written in
 * a test or on a machine where Electron is not running; when supplied it is the real switch.
 */
export function setStartAtLogin({ root, enabled, app } = {}) {
  if (typeof enabled !== 'boolean') {
    throw new LifecycleError('start at login', `was given ${JSON.stringify(enabled)} instead of true or false`);
  }

  const settings = loginItemApp(app);
  const state = writeState(root, { startAtLogin: enabled });
  settings?.setLoginItemSettings({ openAtLogin: enabled });

  return state;
}

/**
 * Applies the start-at-login fact already in the state file to the OS, and answers the fact.
 *
 * Absent is off: a first launch has never asked for start at login, so it does not register
 * itself silently. A fact that is present but not a boolean is a refusal rather than an
 * interpreter's truthiness deciding whether the product starts with Windows.
 */
export function applyStartAtLogin({ root, app } = {}) {
  if (app === null || typeof app?.setLoginItemSettings !== 'function') {
    throw new LifecycleError('start at login', 'was given no app with setLoginItemSettings');
  }

  const state = readState(root);
  const fact = state.startAtLogin;

  if (fact !== undefined && typeof fact !== 'boolean') {
    throw new LifecycleError('start at login', `is not true or false (${JSON.stringify(fact)})`);
  }

  const enabled = fact === true;
  app.setLoginItemSettings({ openAtLogin: enabled });

  return enabled;
}

/**
 * Brings the first window back: unminimize it, show it, and hand it focus.
 *
 * A window hidden to the tray is not minimized, so `show` is what returns it; a minimized one
 * is restored first. A null window - a second launch arriving before the first is ready - is
 * left alone rather than treated as an error.
 */
export function revealWindow(window) {
  if (window === null || window === undefined) return;

  if (typeof window.isMinimized === 'function' && window.isMinimized()) {
    if (typeof window.restore === 'function') window.restore();
  }
  if (typeof window.show === 'function') window.show();
  if (typeof window.focus === 'function') window.focus();
}

/**
 * Claims the single-instance lock; a launch that loses it quits without creating anything.
 *
 * On the first instance the lock is kept and every later launch is answered by raising the
 * window through `reveal`. A second instance has already run Electron's startup, and the only
 * thing it does here is quit: no window, no tray and no services, because the first instance
 * owns them all.
 */
export function claimSingleInstance({ app, reveal } = {}) {
  if (app === null || typeof app?.requestSingleInstanceLock !== 'function' || typeof app?.on !== 'function') {
    throw new LifecycleError('single instance', 'was given no app to claim the lock on');
  }
  if (typeof reveal !== 'function') {
    throw new LifecycleError('single instance', 'was given no reveal to raise the first window');
  }

  if (!app.requestSingleInstanceLock()) {
    app.quit();

    return false;
  }

  app.on('second-instance', () => reveal());

  return true;
}

/**
 * The quit path: every service is stopped first, and the app quits only after all of them are.
 *
 * A service is either a function that stops it or an object with a `stop` method, so the
 * supervisors' own `stop` is what runs. Every stop is attempted even if one refuses, because a
 * failure to stop Radarr is not a reason to leave Sonarr and Prowlarr behind; the failures are
 * handed to `onError` rather than swallowed, and the app still quits so the process can end.
 *
 * `before-quit` is the path an OS shutdown takes as well as the tray's Quit, and Electron would
 * otherwise close the windows before the asynchronous stops finished, so the first pass is
 * prevented and the second - after the services are gone - is allowed through. A quit requested
 * twice shares one run and calls `app.quit()` once.
 */
export function createQuitPath({ app, services = [], onError = () => {} } = {}) {
  if (app === null || typeof app?.quit !== 'function' || typeof app?.on !== 'function') {
    throw new LifecycleError('quit', 'was given no app to quit');
  }
  if (!Array.isArray(services)) {
    throw new LifecycleError('quit', 'was given services that are not a list');
  }
  if (typeof onError !== 'function') {
    throw new LifecycleError('quit', 'was given an onError that is not a function');
  }

  const stops = services.map((service, index) => {
    if (typeof service === 'function') return service;
    if (service !== null && typeof service === 'object' && typeof service.stop === 'function') {
      return () => service.stop();
    }

    throw new LifecycleError(`service ${index}`, 'has no stop to call');
  });

  let quitting = false;
  let stopped = false;
  let pending = null;
  let installed = false;

  async function stopEveryService() {
    const results = await Promise.allSettled(
      stops.map((stop) => Promise.resolve().then(() => stop())),
    );
    stopped = true;

    return results.filter((result) => result.status === 'rejected').map((result) => result.reason);
  }

  function quit() {
    if (pending !== null) return pending;

    quitting = true;
    pending = (async () => {
      const problems = await stopEveryService();
      for (const problem of problems) onError(problem);
      app.quit();

      return problems;
    })();

    return pending;
  }

  function onBeforeQuit(event) {
    if (stopped) return;

    if (event !== null && typeof event?.preventDefault === 'function') event.preventDefault();
    void quit();
  }

  const api = {
    quit,
    isQuitting: () => quitting,
    stopped: () => stopped,
    /** Registers the OS-shutdown and app.quit path on the app exactly once. */
    install() {
      if (!installed) {
        app.on('before-quit', onBeforeQuit);
        installed = true;
      }

      return api;
    },
  };

  return api;
}

/**
 * Closing the window hides it to the tray instead of ending it, unless the app is quitting.
 *
 * The services are not wired here and keep running: the tray icon is the way back, and its
 * Quit is the path that stops them. Once `isQuitting` says the quit path is under way, the
 * close event is left alone so the window can actually close.
 */
export function hideOnClose({ window, isQuitting } = {}) {
  if (window === null || typeof window?.on !== 'function' || typeof window?.hide !== 'function') {
    throw new LifecycleError('window', 'was given no window to hide on close');
  }
  if (typeof isQuitting !== 'function') {
    throw new LifecycleError('window', 'was given no isQuitting to ask');
  }

  window.on('close', (event) => {
    if (isQuitting()) return;

    if (event !== null && typeof event?.preventDefault === 'function') event.preventDefault();
    window.hide();
  });
}

/** The tray's menu, as data: bring the window back, or quit and stop every service. */
export function trayTemplate({ onShow, onQuit } = {}) {
  if (typeof onShow !== 'function') {
    throw new LifecycleError('tray', 'was given no onShow for its Open item');
  }
  if (typeof onQuit !== 'function') {
    throw new LifecycleError('tray', 'was given no onQuit for its Quit item');
  }

  return [
    { label: 'Open Skipparr', click: () => onShow() },
    { type: 'separator' },
    { label: 'Quit', click: () => onQuit() },
  ];
}

/**
 * The tray icon and its menu, built from the injected Electron constructors.
 *
 * `Tray` is the constructor and `Menu` is the builder, so the suite can read the template and
 * click Quit without a real icon. Clicking the icon itself also raises the window, which is
 * what a user expects from a tray icon that was hiding it.
 */
export function createTray({ Tray, Menu, icon, onShow, onQuit, tooltip = 'Skipparr' } = {}) {
  if (typeof Tray !== 'function') {
    throw new LifecycleError('tray', 'was given no Tray constructor');
  }
  if (Menu === null || typeof Menu?.buildFromTemplate !== 'function') {
    throw new LifecycleError('tray', 'was given no Menu builder');
  }

  const template = trayTemplate({ onShow, onQuit });
  const tray = new Tray(icon);

  if (typeof tray.setToolTip === 'function') tray.setToolTip(tooltip);
  if (typeof tray.setContextMenu === 'function') {
    tray.setContextMenu(Menu.buildFromTemplate(template));
  }
  if (typeof tray.on === 'function') tray.on('click', () => onShow());

  return tray;
}
