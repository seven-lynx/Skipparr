import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

/**
 * Electron, pinned, as the one stack this tree installs.
 *
 * The risk this file covers is a version that is a range rather than a version. A caret lets a
 * rebuild pick a different Chromium without a commit that says so, and Electron is a browser
 * with its own CVE calendar, so the pin is read from `package.json` and nothing else is asked.
 * The lock is read with it, because a fresh clone installs what `npm ci` resolves and not what
 * the author's node_modules happened to hold. The entry is read last, so `npm start` cannot
 * name a file the tree does not have.
 *
 * Nothing here launches Electron: a test that opened a window is a test that cannot run on a
 * runner, and the pin is provable without one.
 *
 * One build tool sits beside it. `electron-builder` produces the installer and the portable zip
 * from the packaged tree, and it is a devDependency for the same reason the pin is: a rebuild
 * that resolved a newer NSIS or a different archiver would be a release nothing here measured.
 * The shipped tree holds neither it nor any runtime dependency, so the entries are read as two
 * exact pins and an empty `dependencies`.
 */

/** A file at the repository root, parsed fresh per test. */
function json(name) {
  return JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), 'utf8'));
}

/** A version, and only a version: a range or a tag would let the tree move under the pin. */
const EXACT = /^\d+\.\d+\.\d+$/;

test('electron and its one build tool are pinned to exact versions', () => {
  const { devDependencies = {} } = json('package.json');

  assert.ok(devDependencies.electron, 'electron is a dependency, not a mention in a doc');
  assert.match(devDependencies.electron, EXACT, `a range is not a pin: ${devDependencies.electron}`);
  assert.ok(devDependencies['electron-builder'], 'the build tool that makes the installer is declared');
  assert.match(
    devDependencies['electron-builder'],
    EXACT,
    `a range is not a pin: ${devDependencies['electron-builder']}`,
  );
});

test('the lock installs the version package.json pins', () => {
  const { devDependencies = {} } = json('package.json');
  const lock = json('package-lock.json');

  assert.equal(
    lock.packages?.['node_modules/electron']?.version,
    devDependencies.electron,
    'npm ci would install a different Electron than the pin names',
  );
});

test('nothing the shipped app needs is a dependency, and the build tool is only a devDependency', () => {
  const { dependencies = {}, devDependencies = {} } = json('package.json');

  assert.deepEqual(Object.keys(dependencies), [], 'nothing is added to what the three services ship');
  assert.deepEqual(
    Object.keys(devDependencies).sort(),
    ['electron', 'electron-builder'],
    'the stack and the tool that packages it, and every other import is a Node built-in',
  );
});

test('the start script launches an entry the tree has', () => {
  const { main, scripts = {} } = json('package.json');

  assert.match(scripts.start ?? '', /^electron\b/, 'npm start hands the tree to Electron');
  assert.ok(main, 'package.json names the main process, or `electron .` has nothing to load');
  assert.ok(existsSync(new URL(`../${main}`, import.meta.url)), `${main} is in the tree`);
});
