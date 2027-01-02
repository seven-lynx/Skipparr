import { readState, writeState } from './lifecycle.mjs';

/**
 * The persisted FlareSolverr toggle and the small state machine that installs and runs it.
 *
 * The toggle lives in `skipparr.json` under the app data root beside the first run's answers and
 * start at login: off unless a person turned it on, and remembered across a restart. Its runtime
 * state is the four words the window paints - off, installing, running, error - and a failed
 * install leaves the switch off and the error visible rather than a half-installed service.
 *
 * The installer, the starter and the stopper are arguments, so the suite drives every transition
 * without downloading 360 MB, spawning a process or opening a window.
 */

/** The state-file fact that remembers whether the user wants FlareSolverr. */
export const FLARESOLVERR_ENABLED = 'flaresolverrEnabled';

/** The state-file fact that remembers whether Skipparr may fetch its own updates. */
export const UPDATE_AUTOMATIC = 'updateAutomatic';

/** The state-file fact that remembers whether that fetch may install without asking first. */
export const UPDATE_INSTALL_ON_QUIT = 'updateInstallOnQuit';

/** The four states the toggle can read, in the order a person sees them. */
export const FLARE_STATES = Object.freeze(['off', 'installing', 'running', 'error']);

/** Named after the setting that refused, the way `LifecycleError` is. */
export class SettingsError extends Error {
  constructor(where, problem) {
    super(`${where} ${problem}`);
    this.name = 'SettingsError';
    this.where = where;
  }
}

/** Whether FlareSolverr is switched on, off by default, refusing a non-boolean fact. */
export function readFlareEnabled({ root, read = readState } = {}) {
  const state = read(root);
  const value = state?.[FLARESOLVERR_ENABLED];

  if (value === undefined) return false;
  if (typeof value !== 'boolean') {
    throw new SettingsError('flaresolverr toggle', `is not true or false (${JSON.stringify(value)})`);
  }

  return value;
}

/** Persists the toggle beside the other facts in `skipparr.json`. */
export function writeFlareEnabled({ root, enabled, write = writeState } = {}) {
  if (typeof enabled !== 'boolean') {
    throw new SettingsError('flaresolverr toggle', `was given ${JSON.stringify(enabled)} instead of true or false`);
  }

  write(root, { [FLARESOLVERR_ENABLED]: enabled });

  return enabled;
}

/**
 * Whether Skipparr updates itself, and whether it installs without asking: both off by default.
 *
 * Off is not a preference, it is the product's promise - a first launch downloads nothing. `true`
 * has to be written by a person through the window, and anything that is not a boolean is a
 * refusal rather than a truthy string turning a 434 MB download on.
 *
 * `installOnQuit` is answered false whenever `automatic` is false: an install at quit with nothing
 * fetched is a promise the app could not keep, and a switch the window shows disabled should read
 * as off whatever an older file happens to hold.
 */
export function readUpdateSettings({ root, read = readState } = {}) {
  const state = read(root);

  const flag = (key) => {
    const value = state?.[key];
    if (value === undefined) return false;
    if (typeof value !== 'boolean') {
      throw new SettingsError('update setting', `is not true or false (${JSON.stringify(value)})`);
    }

    return value;
  };

  const automatic = flag(UPDATE_AUTOMATIC);
  const installOnQuit = flag(UPDATE_INSTALL_ON_QUIT);

  return { automatic, installOnQuit: automatic ? installOnQuit : false };
}

/**
 * Persists one of the two update facts, keeping whatever else the file holds.
 *
 * Only the key named is patched, so turning updates on cannot drop the wizard's answers or the
 * login fact that share the file. A value that is not a boolean is refused before the write.
 */
export function writeUpdateSettings({ root, automatic, installOnQuit, read = readState, write = writeState } = {}) {
  const patch = {};

  for (const [key, value] of [
    [UPDATE_AUTOMATIC, automatic],
    [UPDATE_INSTALL_ON_QUIT, installOnQuit],
  ]) {
    if (value === undefined) continue;
    if (typeof value !== 'boolean') {
      throw new SettingsError('update setting', `was given ${JSON.stringify(value)} instead of true or false`);
    }

    patch[key] = value;
  }

  if (Object.keys(patch).length === 0) {
    throw new SettingsError('update setting', 'was given neither fact to write');
  }

  write(root, patch);

  return { automatic: patch[UPDATE_AUTOMATIC] ?? false, installOnQuit: patch[UPDATE_AUTOMATIC] === false ? false : patch[UPDATE_INSTALL_ON_QUIT] ?? false };
}

/**
 * The toggle's controller: what is persisted, what is running, and the one path between them.
 *
 * `set(true)` persists on, sets `installing`, awaits the installer and then the starter; a
 * failure there surfaces the error, puts the switch back off on disk and stops anything the
 * starter may have left running. A FlareSolverr that already answers its own ping is adopted:
 * there is nothing to install, so the starter is asked to adopt it instead. `set(false)` persists
 * off and stops what was started without asking the installer or starter anything. `resume()`
 * replays a remembered on at launch.
 */
export function createFlareToggle({
  root,
  ensure,
  start,
  stop,
  alreadyRunning = async () => false,
  persist = writeFlareEnabled,
  read = readFlareEnabled,
  onChange = () => {},
  log = () => {},
} = {}) {
  if (typeof root !== 'string' || root === '') {
    throw new SettingsError('settings', 'was given no app data root');
  }
  if (typeof ensure !== 'function' || typeof start !== 'function' || typeof stop !== 'function') {
    throw new SettingsError('flaresolverr toggle', 'was given no installer, starter and stopper');
  }

  let enabled = read({ root });
  let state = 'off';
  let problem = null;

  function snapshot() {
    return { enabled, state, problem };
  }

  function notify() {
    const value = snapshot();
    onChange(value);

    return value;
  }

  async function startFlare() {
    if (!enabled) {
      state = 'off';
      problem = null;
      return notify();
    }

    state = 'installing';
    problem = null;
    notify();

    try {
      const running = await alreadyRunning();

      if (running) {
        log('flaresolverr: adopting the instance already answering');
      } else {
        log('flaresolverr: installing');
        await ensure();
      }

      const started = await start();
      state = 'running';
      // A starter that answered with a problem, and did not throw, kept the service up and lost
      // something else on the way - Prowlarr refusing the proxy is one. The window says running
      // and the reason rides beside it, because "running" over a missing proxy is half a feature.
      problem = typeof started?.problem === 'string' && started.problem.trim() !== '' ? started.problem.trim() : null;
      return notify();
    } catch (error) {
      problem = error?.message ?? String(error);
      enabled = false;
      state = 'error';
      persist({ root, enabled: false });
      log(`flaresolverr: ${problem}`);
      try {
        await stop();
      } catch {
        // The install already failed; a stop that fails too does not hide that error.
      }
      return notify();
    }
  }

  async function set(next) {
    if (typeof next !== 'boolean') {
      throw new SettingsError('flaresolverr toggle', `was given ${JSON.stringify(next)} instead of true or false`);
    }

    if (next === false) {
      enabled = false;
      persist({ root, enabled: false });

      let stopProblem = null;
      try {
        await stop();
      } catch (error) {
        stopProblem = error?.message ?? String(error);
      }

      state = stopProblem === null ? 'off' : 'error';
      problem = stopProblem;
      return notify();
    }

    enabled = true;
    persist({ root, enabled: true });

    return startFlare();
  }

  async function resume() {
    return startFlare();
  }

  return { snapshot, set, resume };
}
