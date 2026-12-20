import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  LifecycleError,
  STATE_FILE,
  applyStartAtLogin,
  claimSingleInstance,
  createQuitPath,
  createTray,
  hideOnClose,
  readState,
  revealWindow,
  setStartAtLogin,
  stateFile,
  trayTemplate,
  writeState,
} from '../app/lifecycle.mjs';

/**
 * The lifecycle decisions, driven through injected fakes: no Electron process, no window and no
 * tray icon exist in this file. An EventEmitter stands in for `app` and the window, and the
 * tray constructor and menu builder record what they were given so the Quit item can be clicked
 * as a user would.
 */

/** A state root under the OS temp that the test removes when it ends. */
function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), 'skipparr-lifecycle-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  return root;
}

/** An `app` stand-in: lock answer, quit count, and the before-quit event Electron emits. */
function fakeApp({ first = true } = {}) {
  const app = new EventEmitter();
  app.lockAsked = 0;
  app.quits = 0;
  app.prevented = 0;
  app.requestSingleInstanceLock = () => {
    app.lockAsked++;

    return first;
  };
  app.quit = () => {
    app.quits++;
    app.emit('before-quit', {
      preventDefault: () => {
        app.prevented++;
      },
    });
  };

  return app;
}

/** A window stand-in that records what was done to it and can emit a close event. */
function fakeWindow({ minimized = false } = {}) {
  const window = new EventEmitter();
  window.minimized = minimized;
  window.hidden = false;
  window.actions = [];
  window.isMinimized = () => window.minimized;
  window.restore = () => {
    window.minimized = false;
    window.actions.push('restore');
  };
  window.show = () => {
    window.hidden = false;
    window.actions.push('show');
  };
  window.focus = () => window.actions.push('focus');
  window.hide = () => {
    window.hidden = true;
    window.actions.push('hide');
  };
  window.closeRequest = () => {
    let prevented = false;
    window.emit('close', {
      preventDefault: () => {
        prevented = true;
      },
    });

    return prevented;
  };

  return window;
}

/** A Tray constructor and Menu builder that keep the template so its Quit can be clicked. */
function fakeTray() {
  const created = [];
  const menus = [];

  class FakeTray extends EventEmitter {
    constructor(icon) {
      super();
      this.icon = icon;
      this.tooltips = [];
      this.contextMenu = null;
      created.push(this);
    }

    setToolTip(text) {
      this.tooltips.push(text);
    }

    setContextMenu(menu) {
      this.contextMenu = menu;
    }
  }

  return {
    created,
    menus,
    Tray: FakeTray,
    Menu: {
      buildFromTemplate(template) {
        menus.push(template);

        return template;
      },
    },
  };
}

/** Waits for an asynchronous chain to settle without depending on a fixed sleep. */
async function until(predicate, { ms = 1000, every = 5 } = {}) {
  const started = Date.now();
  while (Date.now() - started < ms) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, every));
  }

  return false;
}

test('the first launch keeps the instance lock and a second launch quits without revealing anything', () => {
  const first = fakeApp({ first: true });
  const reveals = [];

  assert.equal(claimSingleInstance({ app: first, reveal: () => reveals.push('reveal') }), true);
  assert.equal(first.lockAsked, 1);
  assert.equal(first.quits, 0);
  assert.equal(first.listenerCount('second-instance'), 1, 'the first instance waits for a second launch');

  const second = fakeApp({ first: false });
  assert.equal(claimSingleInstance({ app: second, reveal: () => reveals.push('second') }), false);
  assert.equal(second.quits, 1, 'the second launch exits');
  assert.equal(second.listenerCount('second-instance'), 0, 'and does not wait for anything');
  assert.deepEqual(reveals, [], 'the losing launch never creates or reveals a window');
});

test('a second launch raises the hidden or minimized first window and focuses it', () => {
  const app = fakeApp();
  const window = fakeWindow({ minimized: true });
  claimSingleInstance({ app, reveal: () => revealWindow(window) });

  app.emit('second-instance', [], process.cwd());
  assert.deepEqual(window.actions, ['restore', 'show', 'focus'], 'a minimized window is restored first');

  window.actions = [];
  window.show();
  window.actions = [];
  window.hidden = true;
  window.minimized = false;

  app.emit('second-instance');
  assert.deepEqual(window.actions, ['show', 'focus'], 'a window hidden to the tray comes back');

  assert.doesNotThrow(() => revealWindow(null), 'a launch before the first window exists is harmless');
});

test('closing the window hides it to the tray and leaves every service running', () => {
  const window = fakeWindow();
  const stopped = [];
  const app = fakeApp();
  const quitPath = createQuitPath({
    app,
    services: [
      () => stopped.push('radarr'),
      () => stopped.push('sonarr'),
      () => stopped.push('prowlarr'),
    ],
  });
  hideOnClose({ window, isQuitting: quitPath.isQuitting });

  const prevented = window.closeRequest();

  assert.equal(prevented, true, 'the close is refused');
  assert.equal(window.hidden, true, 'the window is hidden, not destroyed');
  assert.deepEqual(stopped, [], 'closing the window does not stop any service');
  assert.equal(app.quits, 0);
});

test('the tray Quit stops all three services before it quits the app, and quits once', async () => {
  const trace = [];
  const app = fakeApp();
  const services = ['radarr', 'sonarr', 'prowlarr'].map((name) => async () => {
    await new Promise((resolve) => setTimeout(resolve, 1));
    trace.push(`stop:${name}`);
  });
  app.on('before-quit', () => trace.push('before-quit'));
  const quitPath = createQuitPath({ app, services });
  quitPath.install();

  const { created, menus, Tray, Menu } = fakeTray();
  let shown = 0;
  const tray = createTray({
    Tray,
    Menu,
    icon: 'icon',
    onShow: () => {
      shown++;
    },
    onQuit: () => quitPath.quit(),
  });

  assert.equal(created.length, 1);
  assert.equal(tray.icon, 'icon');
  assert.deepEqual(tray.tooltips, ['Skipparr']);
  assert.equal(menus.length, 1);

  const quitItem = menus[0].find((item) => item.label === 'Quit');
  assert.ok(quitItem, 'the tray menu carries a Quit item');

  const template = trayTemplate({ onShow: () => {}, onQuit: () => {} });
  assert.deepEqual(
    template.map((item) => item.label ?? item.type),
    ['Open Skipparr', 'separator', 'Quit'],
  );

  tray.emit('click');
  assert.equal(shown, 1, 'clicking the icon raises the window');

  await quitItem.click();
  await quitPath.quit();

  assert.deepEqual(
    trace.slice(0, 3).sort(),
    ['stop:prowlarr', 'stop:radarr', 'stop:sonarr'],
    'every service was stopped',
  );
  assert.equal(trace[3], 'before-quit', 'the app quit only after all three stops settled');
  assert.equal(app.quits, 1, 'a repeated quit request shares the one run');
  assert.equal(quitPath.stopped(), true);

  // Once the quit path has stopped everything, the window may really close.
  const window = fakeWindow();
  hideOnClose({ window, isQuitting: quitPath.isQuitting });
  assert.equal(window.closeRequest(), false);
});

test('a service that refuses to stop does not keep the other two running', async () => {
  const stopped = [];
  const problems = [];
  const app = fakeApp();
  const quitPath = createQuitPath({
    app,
    services: [
      async () => {
        stopped.push('radarr');
        throw new Error('radarr did not exit');
      },
      async () => stopped.push('sonarr'),
      { stop: async () => stopped.push('prowlarr') },
    ],
    onError: (problem) => problems.push(problem.message),
  });

  await quitPath.quit();

  assert.deepEqual(stopped.sort(), ['prowlarr', 'radarr', 'sonarr'], 'every stop was attempted');
  assert.deepEqual(problems, ['radarr did not exit'], 'the refusal is reported, not swallowed');
  assert.equal(app.quits, 1, 'the app still quits instead of hanging forever');
});

test('an OS shutdown takes the same before-quit path: prevented until the services are gone', async () => {
  const trace = [];
  const app = fakeApp();
  const quitPath = createQuitPath({
    app,
    services: ['radarr', 'sonarr', 'prowlarr'].map((name) => async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      trace.push(`stop:${name}`);
    }),
  });
  quitPath.install();

  app.quit = () => {
    app.quits++;
    app.emit('before-quit', {
      preventDefault: () => {
        app.prevented++;
      },
    });
  };

  app.emit('before-quit', {
    preventDefault: () => {
      app.prevented++;
      trace.push('prevented');
    },
  });

  assert.equal(await until(() => app.quits === 1), true, 'the quit finishes after the stops');
  assert.equal(app.prevented, 1, 'only the first pass is prevented');
  assert.equal(trace[0], 'prevented');
  assert.deepEqual(
    trace.slice(1, 4).sort(),
    ['stop:prowlarr', 'stop:radarr', 'stop:sonarr'],
  );
});

test('start at login is a boolean fact in skipparr.json, and the OS setting follows it', (t) => {
  const root = scratch(t);
  const settings = [];
  const app = { setLoginItemSettings: (value) => settings.push(value) };

  assert.equal(stateFile(root), join(root, STATE_FILE));
  assert.deepEqual(readState(root), {}, 'no state file yet is no facts');

  assert.deepEqual(setStartAtLogin({ root, enabled: true, app }), { startAtLogin: true });
  assert.deepEqual(readState(root), { startAtLogin: true });
  assert.equal(
    readFileSync(join(root, 'skipparr.json'), 'utf8'),
    '{\n  "startAtLogin": true\n}\n',
  );
  assert.deepEqual(settings, [{ openAtLogin: true }]);

  writeState(root, { theme: 'dark' });
  assert.deepEqual(setStartAtLogin({ root, enabled: false, app }), { theme: 'dark', startAtLogin: false });
  assert.deepEqual(settings[1], { openAtLogin: false });
  assert.deepEqual(readState(root), { theme: 'dark', startAtLogin: false }, 'other facts survive');

  assert.equal(applyStartAtLogin({ root, app }), false);
  assert.deepEqual(settings[2], { openAtLogin: false });

  setStartAtLogin({ root, enabled: true });
  assert.equal(applyStartAtLogin({ root, app }), true);
  assert.deepEqual(settings[3], { openAtLogin: true });
});

test('a malformed state file or a non-boolean login fact is refused rather than guessed', (t) => {
  const root = scratch(t);

  writeFileSync(join(root, STATE_FILE), '{not json', 'utf8');
  assert.throws(() => readState(root), LifecycleError);

  writeFileSync(join(root, STATE_FILE), '[]', 'utf8');
  assert.throws(() => readState(root), (error) => error instanceof LifecycleError && /not a JSON object/.test(error.message));

  writeFileSync(join(root, STATE_FILE), JSON.stringify({ startAtLogin: 'yes' }), 'utf8');
  assert.throws(
    () => applyStartAtLogin({ root, app: { setLoginItemSettings: () => {} } }),
    (error) => error instanceof LifecycleError && /is not true or false/.test(error.message),
  );

  assert.throws(
    () => setStartAtLogin({ root, enabled: 'true' }),
    (error) => error instanceof LifecycleError && /instead of true or false/.test(error.message),
  );
  assert.throws(
    () => applyStartAtLogin({ root: scratch(t), app: {} }),
    (error) => error instanceof LifecycleError && /setLoginItemSettings/.test(error.message),
  );
});

test('main.mjs wires the lifecycle: lock before any window, close hides, tray and quit stop children first', () => {
  const main = readFileSync(new URL('../app/main.mjs', import.meta.url), 'utf8');

  assert.match(main, /import \{[^}]*claimSingleInstance[^}]*\} from '\.\/lifecycle\.mjs'/s);
  assert.match(main, /claimSingleInstance\(/);
  assert.ok(
    main.indexOf('claimSingleInstance(') < main.indexOf('app.whenReady()'),
    'a second launch must quit before the ready path can create a window',
  );
  assert.match(main, /hideOnClose\(/);
  assert.match(main, /createTray\(/);
  assert.match(main, /createQuitPath\(/);
  assert.match(main, /quitPath\.quit\(\)/);
  assert.match(main, /applyStartAtLogin\(/);
});
