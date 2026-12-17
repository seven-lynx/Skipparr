import { app, BrowserWindow } from 'electron';

/**
 * The Electron main process: the one window this product is seen through.
 *
 * `npm start` runs `electron .`, which loads this file because `package.json` names it in
 * `main`. Electron is pinned to an exact version and is the only stack the tree installs, so a
 * rebuild cannot hand the user a different Chromium than the one the suite was proven against.
 *
 * The window opens empty at this step. The tab host, the preferences every view is given, the
 * tray and the quit path that stops the three children hang off this file as their steps land:
 * they decide what the window carries, and they do not create a second one.
 *
 * `npm test` never imports this file. A test that launched Electron would open a window, so the
 * suite reads the pin and the entry path from `package.json` instead.
 */

/** Held so a second window is never created, and so `closed` can release the first. */
let mainWindow = null;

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

  return mainWindow;
}

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  app.quit();
});
