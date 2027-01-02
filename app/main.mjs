import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, Menu, Tray, WebContentsView, ipcMain, nativeImage, protocol } from 'electron';
import { boot, probePort } from './boot.mjs';
import { ABOUT_CHANNEL, ACTIVATE_CHANNEL, CHROME_TAB, FLARE_CHANNEL, FLARE_TOGGLE_CHANNEL, LOG_CHANNEL, LOG_HEIGHT, NAV_CHANNEL, NAV_STATE_CHANNEL, PANE_CHANNEL, RESTART_CHANNEL, STATUS_CHANNEL, UPDATE_CHANNEL, UPDATE_CHECK_CHANNEL, UPDATE_SETTINGS_CHANNEL, WIRING_CHANNEL, WIZARD_ANSWER_CHANNEL, WIZARD_CHANNEL, chromeBounds, createChrome } from './chrome.mjs';
import {
  applyStartAtLogin,
  claimSingleInstance,
  createQuitPath,
  createTray,
  hideOnClose,
  readState,
  revealWindow,
} from './lifecycle.mjs';
import {
  CHROME_SCHEME,
  CHROME_URL,
  WEB_PREFERENCES,
  applyPolicy,
  chromeFile,
  isChromeUrl,
  viewPreferences,
} from './policy.mjs';
import { workingSetBytes } from './memory.mjs';
import { remeasureViewport } from './viewport.mjs';
import { report, runAppSelftest } from './selftest.mjs';
import { createFlareToggle } from './settings.mjs';
import { EXECUTABLE as FLARESOLVERR_EXE, ensureInstall } from './services/flaresolverr.mjs';
import { PREFERRED, prepareService } from './services/layout.mjs';
import { pollServices } from './services/poll.mjs';
import { ping as statusPing } from './services/status.mjs';
import { createSupervisor } from './services/supervisor.mjs';
import { provisionFromPlan, readWiringBack, syncFlaresolverrProxy } from './services/wiring.mjs';
import { createTabHost } from './tabs.mjs';
import { appMenuTemplate } from './menu.mjs';
import {
  createAutoUpdate,
  createPendingInstall,
  createUpdateCheck,
  downloadAsset,
  isPortable,
  readOnce,
  runInstaller,
} from './updater.mjs';
import { readUpdateSettings, writeUpdateSettings } from './settings.mjs';
import { QUESTIONS, WizardError, isFirstRun, runWizard } from './wizard.mjs';

/**
 * The Electron main process: the one window this product is seen through.
 *
 * `npm start` runs `electron .`, which loads this file because `package.json` names it in
 * `main`. Electron is pinned to an exact version and is the only stack the tree installs, so a
 * rebuild cannot hand the user a different Chromium than the one the suite was proven against.
 *
 * The window opens on Skipparr's own page, and the three services start behind it. The page is
 * served over a scheme this file registers, because Chromium refuses a page's module import from
 * a `file://` origin and a bar that never paints is the failure that would hide. That page is the
 * window's own surface: a strip of one button per tab across its top, the bar along its bottom,
 * and the content area between them, which is the whole rectangle a service view is ever given.
 * Each service is a tab beside our page: a view is created the first time its button presents it
 * and reused after, so an unused tab costs nothing, and Skipparr's button presents none of them.
 * One process owns the window, the tray and the services: a second launch raises the first window
 * and exits, closing the window hides it to the tray, and the tray's Quit stops every service the
 * launch started before the app is allowed to quit. The decisions themselves live in
 * `lifecycle.mjs`; this file hands Electron's objects to them.
 *
 * The first run is the page's questions and the state machine's answer. `openPage` reads whether
 * this launch was ever answered and pushes the questions when it was not; the reply travels back
 * to `runWizard`, which refuses an answer it cannot use and writes the done fact only for one it
 * can. A refusal goes back to the page, beside the form, and leaves no fact behind - so the next
 * launch asks again rather than trusting a half-answer.
 *
 * What the plan landed is proved rather than assumed. Once the plan has run, `pushWiring` reads
 * all three services' own lists back and pushes the four promised pieces to the page, so a piece
 * that is missing is outstanding with the reason the readback wrote - never a green row nobody
 * checked, and never an empty screen standing in for a chain.
 *
 * `npm test` never imports this file. A test that launched Electron would open a window, so the
 * suite reads the pin and the entry path from `package.json` instead, the launch is proven in
 * `boot.mjs` with its collaborators handed in, and the tab model is proven with a view
 * constructor handed in rather than with `WebContentsView`.
 *
 * `--selftest` is the application proving itself: the branch above the single-instance lock and
 * before the window starts the three services from the vendor tree this build carries, prints one
 * row per service, and exits 0 only when every version equals the manifest beside that tree. The
 * release gate spawns this executable with that flag, so what a person downloads is what was
 * proven, and a gate ran beside an installed Skipparr does not take the lock away from it.
 */

/** The one flag that turns a launch into the gate a release is published from. */
const SELFTEST = '--selftest';

/**
 * Our own page's scheme, registered before the app is ready because that is the only moment the
 * call works. A standard scheme is what gives the page a real origin, and a real origin is what
 * its module import needs; `secure` and a fetch API are what a page loaded this way expects.
 */
protocol.registerSchemesAsPrivileged([
  { scheme: CHROME_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

/** Our own facts live under `%LOCALAPPDATA%\Skipparr`, never in the checkout. */
const ROOT = join(process.env.LOCALAPPDATA ?? app.getPath('appData'), 'Skipparr');

/** The vendor tree this build starts from: beside the app when packaged, in the checkout otherwise. */
const TREE = app.isPackaged ? join(process.resourcesPath, 'vendor') : join(app.getAppPath(), 'vendor');

/** The renderer tree our own page is served from, beside this file. */
const CHROME_ROOT = fileURLToPath(new URL('./renderer/', import.meta.url));

/** The image the tray is drawn with: a 32x32 ring beside this file, packed with the rest of `app/`. */
const TRAY_ICON = fileURLToPath(new URL('./assets/tray.png', import.meta.url));

/**
 * The bridge our own page asks through, beside this file.
 *
 * Only the window's own page is given it. It is a sandboxed preload, so it is CommonJS: the one
 * activation the strip forwards travels on a channel `chrome.mjs` names, and the page can ask for
 * nothing else.
 */
const CHROME_PRELOAD = fileURLToPath(new URL('./preload.cjs', import.meta.url));

/**
 * Every supervisor a launch handed over, in the order it came up.
 *
 * The quit path is built before a launch can finish, so it is handed one stop that reads this
 * list when the quit arrives. A list captured at construction would be empty by definition, and
 * the three children it exists to stop would outlive the window.
 */
const running = [];

/**
 * How often the bar is repainted from the three services, in milliseconds.
 *
 * Five seconds is a bar that notices a crashed service while a person is looking at it, and a
 * poll that costs three loopback calls nobody would notice. It is not a health check: the
 * supervisor is what decides a service is up, and this only says what the service last told us.
 */
const POLL_MS = 5_000;

/** The bar's poll, held so the quit path can end it rather than leaving it ticking. */
let pollTimer = null;

/** Ends the poll. Safe before it ever started, which is why the quit path always calls it. */
const stopPolling = () => {
  if (pollTimer !== null) clearInterval(pollTimer);
  pollTimer = null;
};

/** Stops every service and then quits; installed for the tray and for an OS shutdown alike. */
const stopRunning = async () => {
  await removeFlareProxy();
  await Promise.all(running.map((service) => service.stop()));
};

/**
 * Runs the installer a verified download left behind, after every service is stopped.
 *
 * The installer replaces the whole installed tree, so a service still holding one of those files is
 * a replacement that fails halfway. Stopping comes first and a refusal from any stop means no
 * installer at all: a build that stays on its old version is the safe answer, and a half-replaced
 * tree is not. Nothing is spawned here unless a download this process hashed is remembered, and the
 * refusal is named on stderr rather than swallowed.
 */
const installOnQuit = async () => {
  if (pendingInstall.pending() === null) return;

  try {
    await runInstaller({ pending: pendingInstall });
  } catch (error) {
    console.error(`update: ${error.message}`);
  }
};

const quitPath = createQuitPath({ app, services: [stopRunning, stopPolling, installOnQuit] });
quitPath.install();

/**
 * The automatic check, once the app is ready and this build's own address is known.
 *
 * It reads the setting every time it starts, so switching the setting off and on again in one launch
 * is the setting deciding, not a value captured at boot. Nothing is started before a feed and a
 * download folder exist, which is why it is built on first use rather than at import.
 */
let autoUpdate = null;

function startAutoUpdate() {
  if (autoUpdate === null) {
    autoUpdate = createAutoUpdate({
      current: app.getVersion(),
      portable: isBuildPortable(),
      settings: () => readUpdateSettings({ root: ROOT }),
      download: (asset) => downloadAsset({ asset, into: updaterFolder() }),
      remember: (landed) => pendingInstall.remember(landed),
      now: () => new Date(),
    });
  }

  void autoUpdate.start().catch((error) => console.error(`update: ${error.message}`));
}

/** The folder a download lands in: the per-user updater folder, beside the app data root. */
function updaterFolder() {
  return join(dirname(ROOT), 'skipparr-updater');
}

/**
 * The feed this launch asks: one read, kept, and read by the panel on every tick.
 *
 * `null` is a launch that has not asked yet. Whether a portable build can replace itself is decided
 * before anything is read, and `readOnce` is what makes the question one request per launch rather
 * than one per repaint.
 */
let feed = null;

/**
 * The check a click runs, or `null` until the first one.
 *
 * Separate from `feed` on purpose: `feed` is the launch's one read, and this is the reader a person
 * asked for. Two clicks share one in-flight read through the controller, and a click after an answer
 * reads again.
 */
let updateCheck = null;

/**
 * The verified installer a download left, or nothing.
 *
 * One launch holds at most one: the installer replaces the whole tree, so a second download of the
 * same release is the same file, and `downloadAsset` reuses one that still verifies.
 */
const pendingInstall = createPendingInstall();

/**
 * How this build replaces itself, asked three times and answered once.
 *
 * `isPortable` is about the installer's own file - an NSIS install carries `Uninstall Skipparr.exe`
 * beside the executable - and a launch reads it for the panel, for a click and for the clock. Asking
 * the file once keeps the three answers the same, and a read that throws (a directory that cannot be
 * listed) is the truth "not portable" rather than a launch that cannot update at all.
 */
function isBuildPortable() {
  try {
    return isPortable(dirname(process.execPath));
  } catch (error) {
    console.error(`update: ${error.message}`);

    return false;
  }
}

/** Held so a second window is never created, and so `closed` can release the first. */
let mainWindow = null;

/** Held for the process lifetime so the tray icon is not collected while it is the way back. */
let tray = null;

/**
 * The chrome a launch composed, or `null` until it has one.
 *
 * The strip's click handler is installed before a launch can finish, so it reads this rather
 * than a value captured at install time: a click that arrives before the services are up asks
 * for nothing, and the next one after the launch is what presents a view.
 */
let chrome = null;

/** The FlareSolverr toggle controller, or `null` before the app is ready. */
let flareToggle = null;

/** The supervisor this launch started for FlareSolverr, while it runs. */
let flareSupervisor = null;

/** The port FlareSolverr was started on, so the status poll reads the port it is running on. */
let flarePort = null;

/**
 * Whether the log drawer is open. The window owns this rather than the page: the page asks, and
 * what it paints is the state this flag decided, echoed back to it.
 */
let logOpen = false;

/** Re-places every view a launch built; `attachTabs` fills it in, and before that there is nothing. */
let relayout = () => {};

/**
 * Re-measures the view that is on screen; `attachTabs` fills it in, and before that nothing is on
 * screen but our own page.
 *
 * Held rather than captured for the same reason as `relayout`: the tray is built before a launch
 * has any view, and a reveal that arrives before one asks for nothing.
 */
let remeasureShown = () => {};

/**
 * Pushes the active view's navigation state to our own page; `attachTabs` fills it in.
 *
 * The page has no webContents, so which service is on screen and where its history can go is
 * read here and handed over. Before the tab host exists there is no service view, and the page's
 * controls stay hidden.
 */
let pushNav = () => {};

/**
 * What the launch answered, once `boot` returned: its rows and the ports it allocated.
 *
 * Held as the promise rather than its value, because the window is up before the services are:
 * an answer typed while they are still starting waits for them instead of provisioning against
 * the ports a free machine would have used.
 */
let launch = null;

/**
 * The rectangle a service view fills: the content area `chrome.mjs` lays out - the whole window
 * less the strip across the top, the bar along the bottom and the log drawer when it is open -
 * so none of the three is ever covered.
 */
function place(window, view) {
  const [width, height] = window.getContentSize();
  view.setBounds(chromeBounds(width, height, { log: logOpen ? LOG_HEIGHT : 0 }).content);
}

/**
 * One `WebContentsView` on the tab's loopback URL, added to the window and held hidden until
 * the host presents it.
 *
 * The view gets the tab's own persistent session partition, so the three services on 127.0.0.1
 * do not share one cookie jar.
 *
 * The load is the service's own page. A refusal is the service not listening yet, which is not
 * the window failing, so the rejection is caught and the view keeps the URL it was given.
 */
function createServiceView(window, tab, onNavigate) {
  const view = new WebContentsView({ webPreferences: viewPreferences(tab) });
  applyPolicy(view.webContents);
  view.setVisible(false);
  window.contentView.addChildView(view);
  place(window, view);
  view.webContents.loadURL(tab.url).catch(() => {
    // A connection refusal is the service not listening yet. The view keeps its URL.
  });

  // Moving through a service's own pages changes what its Back and Forward may do.
  view.webContents.on('did-navigate', () => onNavigate());
  view.webContents.on('did-navigate-in-page', () => onNavigate());

  // The list a service paints is measured against the viewport it was loaded in; once the page
  // has its bytes, that measurement is what a lazy grid never repeats on its own.
  view.webContents.on('did-finish-load', () => {
    void remeasureViewport(view.webContents);
  });

  return view;
}

/**
 * The chrome, over three tabs on the ports the launch prepared, with a view built the first time
 * one is shown.
 *
 * `ports` is the launch's answer, so a tab points at the process that belongs to it rather than
 * at the port a free machine would have used. The chrome is this file's answer to the strip: it
 * either asks this host for a service's view or hides every view it built, so Skipparr's button
 * shows the page beneath it.
 */
function attachTabs(window, ports, flare) {
  const shown = [];
  const host = createTabHost({
    ports,
    flare,
    createView(tab) {
      const view = createServiceView(window, tab, () => pushNav());
      shown.push(view);

      return view;
    },
    present(view) {
      for (const other of shown) other.setVisible(other === view);
      place(window, view);
      // Presenting is the moment the person's viewport and the page's differ again: a grid that
      // measured itself while the tab was hidden has to be told it is now the page on screen.
      void remeasureViewport(view.webContents);
    },
  });

  const placeShown = () => {
    if (mainWindow !== window) return;
    for (const view of shown) place(window, view);
  };

  window.on('resize', placeShown);
  window.on('ready-to-show', placeShown);

  // The drawer's height is part of the layout, so opening it re-places what is on screen.
  relayout = placeShown;

  // The view on screen is the only one with a viewport to measure by; the others are hidden and
  // are re-measured by `present` when they come back.
  remeasureShown = () => {
    const active = host.active();
    const view = active === null ? null : host.view(active);

    if (view !== null) void remeasureViewport(view.webContents);
  };

  /** The service on screen, its own history, and whether each of the three controls can act. */
  pushNav = () => {
    if (mainWindow !== window || chrome === null) return;

    const active = chrome.active();
    const service = active === CHROME_TAB ? null : active;
    const view = service === null ? null : host.view(service);
    const webContents = view === null || view.webContents.isDestroyed() ? null : view.webContents;

    window.webContents.send(NAV_STATE_CHANNEL, {
      service,
      back: webContents !== null && webContents.navigationHistory.canGoBack(),
      forward: webContents !== null && webContents.navigationHistory.canGoForward(),
    });
  };

  // Nothing is presented here. The strip is what presents a tab, and until it does, our own page
  // is what the window shows; a view that was never activated was never created either.
  return createChrome({
    host,
    flare,
    /** The active view's own history; a control on our own page never reaches here. */
    navigate(service, action) {
      const view = host.view(service);
      if (view === null || view.webContents.isDestroyed()) return;

      if (action === 'back') {
        view.webContents.navigationHistory.goBack();
      } else if (action === 'forward') {
        view.webContents.navigationHistory.goForward();
      } else {
        view.webContents.reload();
      }
    },
    hideAll() {
      for (const view of shown) view.setVisible(false);
    },
  });
}

/**
 * Serves our own page: one handler, over the renderer tree, and nothing else on this scheme.
 *
 * `file://` cannot host it - Chromium refuses the page's module import from an opaque origin -
 * so the bytes come from a scheme this process registered. The content type is explicit because
 * a module script served as anything but JavaScript is refused, and a 404 is what a path outside
 * the renderer tree gets: the handler never reads a file `chromeFile` did not name.
 */
function serveChrome() {
  protocol.handle(CHROME_SCHEME, (request) => {
    const found = chromeFile(request.url, CHROME_ROOT);

    if (found === null) {
      return new Response('not found', { status: 404, headers: { 'content-type': 'text/plain' } });
    }

    return new Response(readFileSync(found.file), { headers: { 'content-type': found.type } });
  });
}

/**
 * The window the whole application is seen through: our own page, before any service answers.
 *
 * The page is ours and the window may not leave it: a navigation that is not this scheme and
 * this host is refused before it happens, so the surface a user opens Skipparr on cannot become
 * a browser. The load is not awaited - a paint that failed is not a launch that failed - and the
 * window exists either way, so the tray's Quit is always reachable.
 */
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    backgroundColor: '#101014',
    // The window's own page is the one view that carries the bridge, because the strip asks
    // through it. Every other preference is the policy's, sandbox included; a service view is
    // given `WEB_PREFERENCES` alone and cannot ask for anything.
    webPreferences: { ...WEB_PREFERENCES, preload: CHROME_PRELOAD },
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  hideOnClose({ window: mainWindow, isQuitting: quitPath.isQuitting });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!isChromeUrl(url)) event.preventDefault();
  });

  void mainWindow.loadURL(CHROME_URL);

  // The page is what asks to be told, and this is the moment it is ready to hear: the first run
  // is decided once the bytes are loaded, so a page opened outside the window hears nothing.
  mainWindow.webContents.on('did-finish-load', () => openPage(mainWindow));

  return mainWindow;
}

/**
 * The first run, pushed to our own page: the questions to ask, or nothing at all.
 *
 * The fact is read from our state file, which is the one place the wizard's answer lives: a
 * launch that was never answered is a first run, and a launch that was answered once paints no
 * form. A state file that cannot be read is treated as a first run, because asking again is the
 * answer that cannot leave a person with three services pointing at a root they never chose -
 * and `runWizard` refuses in its own words if the file cannot be written either.
 */
function openPage(window) {
  if (window === null || window.isDestroyed()) return;

  let state;
  try {
    state = readState(ROOT);
  } catch (error) {
    console.error(`state: ${error.message}`);
    state = {};
  }

  if (isFirstRun(state)) {
    window.webContents.send(WIZARD_CHANNEL, { state: 'ask', questions: QUESTIONS });
    window.webContents.send(WIRING_CHANNEL, null);
    pushFlare(window);

    return;
  }

  window.webContents.send(WIZARD_CHANNEL, { state: 'answered' });
  pushFlare(window);

  // The first run's answers are what the readback is compared against, and the state file kept
  // the two facts a comparison needs - the media root and the client's kind - without the
  // credentials. A launch that ran the plan yesterday is read back as honestly as one that ran it
  // a minute ago: the screen exists to say what the services hold now.
  void pushWiring(window, state.wizardPlan ?? null).catch((error) => console.error(`wiring: ${error.message}`));
}

/**
 * What the three services hold, read back and pushed to our own page.
 *
 * `readWiringBack` is handed the root and the two facts the state file kept - the media root and
 * the client's kind - so a root folder at another path, or a client of another kind, is
 * outstanding rather than green. The ports are the launch's, so the read asks the processes this
 * launch started and never the ports a free machine would have used. The facts travel as data:
 * the page formats them and decides nothing.
 */
async function pushWiring(window, plan) {
  const launched = launch === null ? null : await launch;

  const back = await readWiringBack({
    root: ROOT,
    ports: launched?.ports,
    attached: attachedServices(launched),
    mediaRoot: plan?.mediaRoot ?? null,
    clientKind: plan?.downloadClient?.kind ?? null,
  });

  if (window.isDestroyed()) return;

  window.webContents.send(WIRING_CHANNEL, back.facts);
}

/**
 * The tray: the way back to a hidden window, and the one Quit that stops the services first.
 *
 * The icon is a 32x32 ring shipped under `app/assets/`, which the builder packs because `files`
 * carries `app/**`. A tray built from an empty image is a blank slot in the notification area, and
 * the tray is the whole way back to a window that closed to it - so a build that cannot decode the
 * file says so on stderr and keeps the empty image, because a tray with no picture is still the way
 * back and a window with no tray at all is a window a person cannot find.
 */
function createAppTray() {
  let icon = nativeImage.createEmpty();

  try {
    const loaded = nativeImage.createFromPath(TRAY_ICON);

    if (loaded.isEmpty()) {
      console.error(`tray: ${TRAY_ICON} did not decode, so the tray has no icon`);
    } else {
      icon = loaded;
    }
  } catch (error) {
    console.error(`tray: ${error.message}`);
  }

  tray = createTray({
    Tray,
    Menu,
    icon,
    onShow: () => {
      revealWindow(mainWindow);
      // A window hidden while a service painted its list comes back to a grid that measured
      // itself against a viewport nothing was showing; the reveal is when it re-checks.
      remeasureShown();
    },
    onQuit: () => {
      void quitPath.quit();
    },
  });

  return tray;
}

/** Removes the Prowlarr FlareSolverr proxy when there is a Prowlarr to ask; a refusal is logged. */
async function removeFlareProxy() {
  await applyFlareProxy({ enabled: false });
}

/**
 * Points Prowlarr's FlareSolverr proxy at the port this launch uses, or removes it.
 *
 * Answers the reason the proxy was not written, or null. A refusal is logged and returned, so the
 * toggle can paint it beside a running service instead of leaving the reason in a console nobody
 * watching the window reads.
 */
async function applyFlareProxy({ enabled, port = null }) {
  try {
    const launched = launch === null ? null : await launch;
    if (!launched?.ports?.prowlarr) return null;

    const result = await syncFlaresolverrProxy({
      enabled,
      root: ROOT,
      ports: launched.ports,
      ...(port === null ? {} : { port }),
      attached: attachedServices(launched),
    });
    if (result.ok) return null;

    const problem = result.problem ?? 'prowlarr did not take the FlareSolverr proxy';
    console.error(`flaresolverr proxy: ${problem}`);

    return problem;
  } catch (error) {
    const problem = `prowlarr: ${error.message}`;
    console.error(`flaresolverr proxy: ${error.message}`);

    return problem;
  }
}

/**
 * Starts FlareSolverr alone: its directory and port come from the layout, and its supervisor is
 * the one the bundled services use. It is registered for the quit path like the rest.
 *
 * A port another FlareSolverr already answers on is an install this product does not own: it is
 * adopted the way the bundled three are, never spawned and never registered, so turning the
 * toggle off removes the proxy without stopping a process nobody here started.
 */
async function startFlare() {
  if (flareSupervisor !== null) return flareSupervisor.status();

  const prepared = await prepareService({ service: 'flaresolverr', root: ROOT, probe: probePort });
  flarePort = prepared.port;

  if (prepared.attach) {
    const problem = await applyFlareProxy({ enabled: true, port: prepared.port });

    return { service: 'flaresolverr', state: 'attached', port: prepared.port, problem };
  }

  const supervisor = createSupervisor({
    service: 'flaresolverr',
    exe: join(prepared.dir, FLARESOLVERR_EXE),
    dir: prepared.dir,
    port: prepared.port,
    ping: (port) => statusPing({ port, service: 'flaresolverr' }),
  });

  flareSupervisor = supervisor;
  running.push(supervisor);
  await supervisor.start();

  const problem = await applyFlareProxy({ enabled: true, port: prepared.port });

  const status = supervisor.status();

  return problem === null ? status : { ...status, problem };
}

/** Stops FlareSolverr, removes its Prowlarr proxy first, and takes it off the quit path. */
async function stopFlare() {
  const supervisor = flareSupervisor;
  flareSupervisor = null;
  flarePort = null;

  if (supervisor !== null) {
    const at = running.indexOf(supervisor);
    if (at !== -1) running.splice(at, 1);
  }

  await removeFlareProxy();

  if (supervisor !== null) await supervisor.stop();
}

/** Pushes the toggle's snapshot to our own page. */
function pushFlare(window) {
  if (window === null || window.isDestroyed() || flareToggle === null) return;
  window.webContents.send(FLARE_CHANNEL, flareToggle.snapshot());
}

/**
 * Whether the FlareSolverr toggle is on, as this launch recorded it.
 *
 * The toggle is what decides the optional tab, and a controller that could not be built is off:
 * a strip that grew a button for a service nobody can switch on would be a tab that never loads.
 */
function flareOn() {
  return flareToggle !== null && flareToggle.snapshot().enabled === true;
}

/**
 * Starts the three services behind a window that is already up.
 *
 * The window is created first, so a launch shows Skipparr at once: a service that takes twenty
 * seconds to answer is a bar that says so, not an application that has not appeared. A launch
 * that cannot run at all - no tree, no probe - is named once on stderr and the window stays
 * open, because the tray's Quit is the way out of it.
 */
async function startServices(window) {
  try {
    const launched = await boot({
      tree: TREE,
      root: ROOT,
      probe: probePort,
      register: (service) => running.push(service),
    });

    // The bar first, so the three slots read what the services answered even if the tab host
    // refuses; the tabs are what presents a service, not what makes it readable.
    startPolling(window, launched.services);
    chrome = attachTabs(window, launched.ports, flareOn());

    // A remembered on is installed and started after the three are up; off starts nothing.
    if (flareToggle !== null) {
      void flareToggle.resume().catch((error) => console.error(`flaresolverr: ${error.message}`));
    }

    return launched;
  } catch (error) {
    console.error(`boot: ${error.message}`);

    return null;
  }
}

/**
 * The services this launch adopted rather than started, named for the wiring layer.
 *
 * `boot` is the only place that knows a service already answered on its port, and wiring cannot
 * tell an adopted service from one of ours by reading a file: a root an earlier build wrote holds
 * a config for both. So the launch states which services it does not own, and their keys come
 * from their own install rather than from the file under this one.
 */
function attachedServices(launched) {
  return launched === null
    ? []
    : launched.services.filter((row) => row.attach === true).map((row) => row.service);
}

/**
 * Executes the plan the first run answered, against the services this launch started.
 *
 * The order is the wiring layer's, not the order a person answered: Prowlarr's applications,
 * then the root folder and the quality profile, then the download client, over the ports `boot`
 * allocated and the root this build owns. A call that refuses is a row there rather than an
 * exception here, so one unreachable service does not abandon the other three pieces - and the
 * credentials in this plan reach Radarr and Sonarr through their APIs and nothing else, because
 * the plan is the state machine's and the state file kept only the root, the kind and the URL.
 *
 * The launch is awaited rather than assumed: an answer typed before `boot` returned waits for the
 * services it is about, and a launch that refused is provisioned against the ports a free
 * machine would have used, which is where those services are not.
 */
async function runPlan(window, plan) {
  const launched = launch === null ? null : await launch;

  const wired = await provisionFromPlan({ root: ROOT, ports: launched?.ports, plan, attached: attachedServices(launched) });

  for (const row of wired.rows) {
    if (row.ok === false) console.error(`wiring ${row.step}: ${row.problem}`);
  }

  // The plan's rows say what each call answered; the readback is what the services' own lists say
  // afterwards, which is the screen's verdict. A refused row is exactly why this still runs.
  await pushWiring(window, plan);
}

/**
 * One read of the three services, handed to our own page.
 *
 * The bar formats and decides nothing, so the reports travel as data: one message per read on the
 * channel `chrome.mjs` names. A poll does not throw for a service that did not answer - that
 * service is `null` and paints unknown - so the only thing left to survive here is a window that
 * is gone by the time the read came back, which is what the guard is for.
 */
async function pushStatus(window, services) {
  const reports = await pollServices({ services });

  // FlareSolverr's slot is dim while its toggle is off; when on, its own report decides the LED,
  // and a service that did not answer is null - down, never green.
  const flare = flareToggle === null ? null : flareToggle.snapshot();
  if (flare === null || flare.enabled !== true) {
    reports.flaresolverr = { enabled: false };
  } else if (flare.state !== 'running' || flarePort === null) {
    reports.flaresolverr = null;
  } else {
    const flareReports = await pollServices({
      services: [{ service: 'flaresolverr', port: flarePort, apiKey: null }],
    });
    reports.flaresolverr = flareReports.flaresolverr;
  }

  if (window.isDestroyed()) return;

  window.webContents.send(STATUS_CHANNEL, reports);
}

/**
 * Whether our own page is the one on screen: a presented service view covers it.
 *
 * `chrome` is null between the launch and the tab host, and that is still our own page - the
 * window paints Skipparr before any service view exists.
 */
function showingOurPage() {
  return chrome === null || chrome.active() === CHROME_TAB;
}

/**
 * The check a click runs: one read now, and the answer pushed to our own page.
 *
 * A portable build is decided here too, so the panel keeps painting the same sentence it always
 * did and the click confirms it without asking the feed. A read that fails is still an answer -
 * `readUpdate` says `unreadable` and why - and that is what the page paints rather than an
 * exception nobody catches.
 */
async function updateNow(window) {
  if (updateCheck === null) updateCheck = createUpdateCheck({ current: app.getVersion(), portable: isBuildPortable() });

  let answer;
  try {
    answer = await updateCheck.check();
  } catch (error) {
    console.error(`update: ${error.message}`);

    return null;
  }

  if (!window.isDestroyed()) {
    window.webContents.send(UPDATE_CHANNEL, answer);
    pushAbout(window);
  }

  return answer;
}

/**
 * What the feed said about a newer release, or the truth that it has not been read yet.
 *
 * The first call builds the one reader this launch will ever have and starts its read; the panel is
 * pushed again the moment the answer arrives rather than on the next tick, because the tick that
 * arrived before it carried `null` and `null` paints unknown. A build that cannot replace its own
 * files is decided by `isPortable` over the directory the executable sits in before anything is
 * asked - in a checkout that directory holds Electron rather than an installer, which is the truth
 * about a build nobody installed.
 *
 * A read that rejects is named on stderr and leaves the panel saying nothing was read, which is the
 * one thing the page already states honestly.
 */
function readFeed(window) {
  if (feed === null) {
    let portable = false;
    try {
      portable = isPortable(dirname(process.execPath));
    } catch (error) {
      console.error(`update: ${error.message}`);
    }

    feed = readOnce({ current: app.getVersion(), portable });

    void feed
      .ask()
      .then(() => {
        if (!window.isDestroyed()) pushAbout(window);
      })
      .catch((error) => console.error(`update: ${error.message}`));
  }

  return feed.answer();
}

/**
 * What this build measured about itself, pushed to our own page: the version it is running and
 * the bytes its processes occupy.
 *
 * The panel is only worth painting while it is on screen, so a window sitting on a service tab
 * asks Electron for its own metrics nothing at all. A reading Electron could not give is `null`,
 * and the panel says unknown rather than a zero - the summing is `app/memory.mjs`'s, the unit is
 * the page's, and this is only the handover.
 *
 * The feed's answer rides the same message: the one read starts here, and every message after it
 * returns carries what the feed said.
 */
function pushAbout(window) {
  if (!showingOurPage() || window.isDestroyed()) return;

  let memory = null;
  try {
    memory = workingSetBytes(app.getAppMetrics());
  } catch (error) {
    console.error(`memory: ${error.message}`);
  }

  // The two switches travel with the panel, read from the state file each time: a toggle the page
  // painted from its own click and the window never wrote would be a switch that forgets itself.
  let settings = { automatic: false, installOnQuit: false };
  try {
    settings = readUpdateSettings({ root: ROOT });
  } catch (error) {
    console.error(`update: ${error.message}`);
  }

  window.webContents.send(ABOUT_CHANNEL, {
    version: app.getVersion(),
    memory,
    portable: isBuildPortable(),
    automatic: settings.automatic,
    installOnQuit: settings.installOnQuit,
    update: readFeed(window),
  });
}

/**
 * The log drawer's state, as the window holds it: open or closed, the service on screen, and the
 * tail its supervisor kept.
 *
 * The tail is the supervisor's own `status().tail`, which was redacted as each line arrived, and
 * never a file read: the log file belongs to the service, and a second reader of it would be a
 * second truth about what the service printed. A service this launch did not start - an install
 * adopted rather than spawned, or a row that refused - has no supervisor and no tail, and the
 * drawer says nothing was printed rather than guessing at a file it does not own.
 */
function pushLog(window) {
  if (window.isDestroyed()) return;

  const active = chrome === null ? null : chrome.active();
  const service = active === null || active === CHROME_TAB ? null : active;
  const label = service === null ? null : (chrome.tabs.find((tab) => tab.id === service)?.label ?? null);
  const supervisor = service === null ? null : (running.find((item) => item.service === service) ?? null);
  const tail = supervisor === null ? null : supervisor.status().tail;

  window.webContents.send(LOG_CHANNEL, { open: logOpen, service, label, tail });
}

/**
 * Keeps the bar and our own page honest for the life of the window: one read as soon as the
 * launch returned, then one every `POLL_MS`.
 *
 * The first read is not awaited, so a service that is slow to answer does not hold up anything
 * else this launch does. The interval is held in `pollTimer` and ended by the quit path, because
 * a timer outliving the window would send into a destroyed page.
 */
function startPolling(window, services) {
  const tick = () => {
    void pushStatus(window, services).catch((error) => console.error(`poll: ${error.message}`));
    pushAbout(window);
    if (logOpen) pushLog(window);
  };

  stopPolling();
  tick();
  pollTimer = setInterval(tick, POLL_MS);
}

/**
 * The argument after a flag, or `null` when the flag is not there.
 *
 * A flag with nothing after it, or followed by another flag, is `null` rather than the next word:
 * `--tree --data x` must not name a directory called `--data`. Both flags the gate reads are for a
 * person proving a build by hand; the release job passes `--selftest` alone.
 */
function after(argv, name) {
  const at = argv.indexOf(name);
  if (at === -1) return null;

  const value = argv[at + 1];

  return typeof value === 'string' && value !== '' && !value.startsWith('--') ? value : null;
}

/**
 * The gate, run by the application itself: the three services from the tree this build carries, one
 * row each, and the exit code its caller spawns it for.
 *
 * The scratch data directory is what lets a gate run on a machine that already has Skipparr on it:
 * the services are seeded somewhere the gate deletes, so a green run never touches
 * `%LOCALAPPDATA%` and never adopts an install it was not asked about. `--data` names a directory to
 * keep, which is how a person reads a refused run's logs afterwards.
 *
 * A refusal is `refused: <what>` on stderr and exit 1, exactly as `scripts/selftest.mjs` words it,
 * because the release job reads one line out of a child's output and both gates must print the same
 * one. Nothing is written to the state file, so a launch after a gate still asks a first run's
 * questions if they were never answered.
 */
async function selftest(argv) {
  const named = after(argv, '--tree');
  // Resolved, because the supervisor spawns each service with its data directory as the working
  // directory: a relative tree handed to it would be looked for under `%TEMP%`, and every row would
  // read `ENOENT` for a binary that is exactly where the caller pointed.
  const tree = named === null ? TREE : resolve(named);
  const keep = after(argv, '--data');
  const data = keep ?? mkdtempSync(join(tmpdir(), 'skipparr-app-selftest-'));

  try {
    const { rows, ok } = await runAppSelftest({ tree, data, log: (line) => console.log(line) });

    for (const line of report(rows)) console.log(line);

    if (!ok) {
      const failed = rows.filter((row) => !row.ok).map((row) => row.service);
      console.error(`selftest failed: ${failed.join(', ')}`);

      return 1;
    }

    console.log(`selftest ok - ${rows.length} services, versions equal the pin`);

    return 0;
  } catch (error) {
    console.error(`refused: ${error.message}`);

    return 1;
  } finally {
    if (keep === null) rmSync(data, { recursive: true, force: true });
  }
}

if (process.argv.includes(SELFTEST)) {
  // A gate claims no lock, builds no window and creates no tray: it must be runnable beside a
  // Skipparr a person is using, and it must be the thing that decides a build may ship. The empty
  // write is the flush - Electron's stdin and stdout are pipes under a spawn, and an exit before
  // the rows were flushed would hand the caller an empty log and a plausible code.
  const code = await selftest(process.argv.slice(1));
  await new Promise((resolve) => process.stdout.write('', resolve));
  app.exit(code);
} else if (
  claimSingleInstance({
    app,
    reveal: () => revealWindow(mainWindow),
  })
) {
  app.whenReady().then(() => {
    applyStartAtLogin({ root: ROOT, app });
    serveChrome();

    try {
      flareToggle = createFlareToggle({
        root: ROOT,
        ensure: () => ensureInstall({ root: ROOT, log: (line) => console.log(line) }),
        start: startFlare,
        stop: stopFlare,
        alreadyRunning: async () => (await probePort(PREFERRED.flaresolverr)) === 'service',
        onChange: (snapshot) => {
          // The tab strip follows the toggle before the page hears about it, so a window showing
          // FlareSolverr is already back on our own page when its button disappears.
          if (chrome !== null) {
            chrome.setFlare(snapshot.enabled === true);
            if (logOpen && mainWindow !== null && !mainWindow.isDestroyed()) pushLog(mainWindow);
            // A tab that just left the strip took its view with it, so the nav controls follow.
            pushNav();
          }

          if (mainWindow !== null && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send(FLARE_CHANNEL, snapshot);
          }
        },
        log: (line) => console.log(line),
      });
    } catch (error) {
      console.error(`flaresolverr: ${error.message}`);
    }

    // The strip's one request: a tab id, from our own page and nowhere else. A service view has
    // no preload and cannot send one, and the sender check says so rather than trusting it.
    ipcMain.on(ACTIVATE_CHANNEL, (event, id) => {
      if (mainWindow === null || event.sender !== mainWindow.webContents || chrome === null) return;

      try {
        chrome.activate(id);

        // The drawer names whichever service is now on screen, so it follows an activation.
        if (logOpen) pushLog(mainWindow);
        // And so do the nav controls: their state is the newly presented view's own history.
        pushNav();
      } catch (error) {
        console.error(`chrome: ${error.message}`);
      }
    });

    // The three nav controls, from our own page and nowhere else. The action names one control,
    // and the chrome applies it to the service view the strip is presenting - never to another
    // tab's view, and never on our own page, which has no service history.
    ipcMain.on(NAV_CHANNEL, (event, action) => {
      const target = mainWindow;
      if (target === null || event.sender !== target.webContents || chrome === null) return;

      try {
        chrome.navigate(action);
      } catch (error) {
        console.error(`nav: ${error.message}`);
      }
    });

    // A restart for one service, named by the page and checked against the supervisors this
    // launch registered: the other two are not stopped, restarted or looked at.
    ipcMain.on(RESTART_CHANNEL, (event, id) => {
      const target = mainWindow;
      if (target === null || event.sender !== target.webContents) return;

      const supervisor = running.find((item) => item.service === id);
      if (supervisor === undefined) {
        console.error(`restart: ${id} is not a service this launch started`);

        return;
      }

      void supervisor
        .restart()
        .catch((error) => console.error(`restart ${id}: ${error.message}`))
        .finally(() => pushLog(target));
    });

    // The drawer's open state belongs to the window: the page asks, this decides, and the answer
    // goes back to the page so its button and its pane cannot disagree with the layout.
    ipcMain.on(PANE_CHANNEL, (event, open) => {
      const target = mainWindow;
      if (target === null || event.sender !== target.webContents) return;

      logOpen = open === true;
      relayout();
      pushLog(target);
    });

    // The FlareSolverr toggle: only a boolean arrives, and the controller decides what to install,
    // start or stop before answering on the flare channel.
    ipcMain.on(FLARE_TOGGLE_CHANNEL, (event, enabled) => {
      const target = mainWindow;
      if (target === null || event.sender !== target.webContents || flareToggle === null) return;

      void flareToggle.set(enabled === true).catch((error) => console.error(`flaresolverr: ${error.message}`));
    });

    // The check a person asked for: our own page clicks, the window reads the feed now, and the
    // answer goes back on the update channel - the same message a later tick pushes, so the panel
    // has one shape to paint.
    ipcMain.on(UPDATE_CHECK_CHANNEL, (event) => {
      const target = mainWindow;
      if (target === null || event.sender !== target.webContents) return;

      void updateNow(target);
    });

    // One of the two update switches, from our own page. The window validates the pair rather than
    // trusting the page: an automatic off puts install-on-quit off with it, because there would be
    // nothing to install - and turning automatic on starts the clock, off stops it.
    ipcMain.on(UPDATE_SETTINGS_CHANNEL, (event, which, on) => {
      const target = mainWindow;
      if (target === null || event.sender !== target.webContents) return;

      if (which !== 'automatic' && which !== 'installOnQuit') {
        console.error(`update: ${JSON.stringify(which)} is not an update setting`);

        return;
      }
      if (typeof on !== 'boolean') {
        console.error(`update: ${which} was given ${JSON.stringify(on)} instead of true or false`);

        return;
      }

      try {
        writeUpdateSettings({
          root: ROOT,
          ...(which === 'automatic' ? { automatic: on, ...(on === false ? { installOnQuit: false } : {}) } : { installOnQuit: on }),
        });
      } catch (error) {
        console.error(`update: ${error.message}`);
      }

      if (which === 'automatic') {
        if (on) {
          startAutoUpdate();
        } else if (autoUpdate !== null) {
          autoUpdate.stop();
        }
      }

      pushAbout(target);
    });

    // The first run's answers, from our own page and nowhere else. The state machine is what
    // decides whether they are answers: a refusal is pushed back on the channel the questions
    // came down, so the page shows it beside the form, and no done fact is written - which is
    // what makes the next launch ask again.
    ipcMain.on(WIZARD_ANSWER_CHANNEL, (event, answers) => {
      const target = mainWindow;
      if (target === null || event.sender !== target.webContents) return;

      let answered;
      try {
        answered = runWizard({ root: ROOT, answers });
      } catch (error) {
        if (!(error instanceof WizardError)) console.error(`wizard: ${error.message}`);

        target.webContents.send(WIZARD_CHANNEL, {
          state: 'refused',
          where: error.where ?? 'first run',
          message: error.message ?? String(error),
          questions: QUESTIONS,
        });

        return;
      }

      target.webContents.send(WIZARD_CHANNEL, { state: 'answered' });

      // A launch that was already answered has no credentials to hand the services - the state
      // file keeps the root, the kind and the URL and never the password - so only a first run
      // executes the plan, and one that was answered is read back instead.
      const plan = answered.plan ?? null;
      if (answered.firstRun === true) {
        void runPlan(target, plan).catch((error) => console.error(`wiring: ${error.message}`));
      } else {
        void pushWiring(target, plan).catch((error) => console.error(`wiring: ${error.message}`));
      }
    });

    const window = createWindow();
    Menu.setApplicationMenu(
      Menu.buildFromTemplate(
        appMenuTemplate({
          onCheck: () => void updateNow(window),
          onAbout: () => {
            if (chrome !== null && chrome.active() !== CHROME_TAB) chrome.activate(CHROME_TAB);
            revealWindow(mainWindow);
          },
          onQuit: () => {
            void quitPath.quit();
          },
        }),
      ),
    );
    createAppTray();

    launch = startServices(window);
    startAutoUpdate();
  });

  app.on('window-all-closed', () => {
    void quitPath.quit();
  });
}
