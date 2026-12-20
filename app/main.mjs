import { join } from 'node:path';
import { app, BrowserWindow, Menu, Tray, WebContentsView, nativeImage } from 'electron';
import {
  applyStartAtLogin,
  claimSingleInstance,
  createQuitPath,
  createTray,
  hideOnClose,
  revealWindow,
} from './lifecycle.mjs';
import { WEB_PREFERENCES, applyPolicy } from './policy.mjs';
import { PREFERRED } from './services/layout.mjs';
import { createTabHost } from './tabs.mjs';

/**
 * The Electron main process: the one window this product is seen through.
 *
 * `npm start` runs `electron .`, which loads this file because `package.json` names it in
 * `main`. Electron is pinned to an exact version and is the only stack the tree installs, so a
 * rebuild cannot hand the user a different Chromium than the one the suite was proven against.
 *
 * The window carries one tab per service. A view is created the first time its tab is activated
 * and reused after, so an unused tab costs nothing. One process owns the window, the tray and
 * the services: a second launch raises the first window and exits, closing the window hides it
 * to the tray, and the tray's Quit stops every service before the app is allowed to quit. The
 * decisions themselves live in `lifecycle.mjs`; this file hands Electron's objects to them.
 *
 * `npm test` never imports this file. A test that launched Electron would open a window, so the
 * suite reads the pin and the entry path from `package.json` instead, and the tab model is
 * proven with a view constructor handed in rather than with `WebContentsView`.
 */

/** Our own facts live under `%LOCALAPPDATA%\Skipparr`, never in the checkout. */
const ROOT = join(process.env.LOCALAPPDATA ?? app.getPath('appData'), 'Skipparr');

/**
 * The services this process stops on quit, registered as each supervisor starts.
 *
 * A service that never started is not in the list, so quitting asks only the ones that own a
 * process. The quit path stops each before it quits the app.
 */
const services = [];

/** Stops every service and then quits; installed for the tray and for an OS shutdown alike. */
const quitPath = createQuitPath({ app, services });
quitPath.install();

/** Held so a second window is never created, and so `closed` can release the first. */
let mainWindow = null;

/** Held for the process lifetime so the tray icon is not collected while it is the way back. */
let tray = null;

/** The content area, which is the whole window until the chrome steps take a strip off the top. */
function place(window, view) {
  const [width, height] = window.getContentSize();
  view.setBounds({ x: 0, y: 0, width, height });
}

/**
 * One `WebContentsView` on the tab's loopback URL, added to the window and held hidden until
 * the host presents it.
 *
 * The load is the service's own page. A refusal is the service not listening yet, which is not
 * the window failing, so the rejection is caught and the view keeps the URL it was given.
 */
function createServiceView(window, tab) {
  const view = new WebContentsView({ webPreferences: WEB_PREFERENCES });
  applyPolicy(view.webContents);
  view.setVisible(false);
  window.contentView.addChildView(view);
  place(window, view);
  view.webContents.loadURL(tab.url).catch(() => {
    // A connection refusal is the service not listening yet. The view keeps its URL.
  });

  return view;
}

/**
 * The three tabs, on the ports handed in, with a view built the first time each is shown.
 *
 * `ports` is the layout's answer. The ready path passes the preferred ports, which are what a
 * free machine records.
 */
function attachTabs(window, ports) {
  const shown = [];
  const host = createTabHost({
    ports,
    createView(tab) {
      const view = createServiceView(window, tab);
      shown.push(view);

      return view;
    },
    present(view) {
      for (const other of shown) other.setVisible(other === view);
      place(window, view);
    },
  });

  const placeShown = () => {
    if (mainWindow !== window) return;
    for (const view of shown) place(window, view);
  };

  window.on('resize', placeShown);
  window.on('ready-to-show', placeShown);
  host.activate(host.tabs[0].id);

  return host;
}

/** The window the whole application is seen through: dark until a service's page fills it. */
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    backgroundColor: '#101014',
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  hideOnClose({ window: mainWindow, isQuitting: quitPath.isQuitting });
  attachTabs(mainWindow, PREFERRED);

  return mainWindow;
}

/**
 * The tray: the way back to a hidden window, and the one Quit that stops the services first.
 *
 * The icon is created with the app rather than loaded from the checkout so a fresh clone has
 * no asset to find before the window opens.
 */
function createAppTray() {
  tray = createTray({
    Tray,
    Menu,
    icon: nativeImage.createEmpty(),
    onShow: () => revealWindow(mainWindow),
    onQuit: () => {
      void quitPath.quit();
    },
  });

  return tray;
}

if (
  claimSingleInstance({
    app,
    reveal: () => revealWindow(mainWindow),
  })
) {
  app.whenReady().then(() => {
    applyStartAtLogin({ root: ROOT, app });
    createWindow();
    createAppTray();
  });

  app.on('window-all-closed', () => {
    void quitPath.quit();
  });
}
