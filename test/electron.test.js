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
 */

/** A file at the repository root, parsed fresh per test. */
function json(name) {
  return JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), 'utf8'));
}

/** A version, and only a version: a range or a tag would let the tree move under the pin. */
const EXACT = /^\d+\.\d+\.\d+$/;

test('electron is pinned to an exact version', () => {
  const { devDependencies = {} } = json('package.json');

  assert.ok(devDependencies.electron, 'electron is a dependency, not a mention in a doc');
  assert.match(devDependencies.electron, EXACT, `a range is not a pin: ${devDependencies.electron}`);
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

test('electron is the only dependency the tree declares', () => {
  const { dependencies = {}, devDependencies = {} } = json('package.json');

  assert.deepEqual(Object.keys(dependencies), [], 'nothing is added to what the three services ship');
  assert.deepEqual(
    Object.keys(devDependencies),
    ['electron'],
    'one stack, and every other import is a Node built-in',
  );
});

test('the start script launches an entry the tree has', () => {
  const { main, scripts = {} } = json('package.json');

  assert.match(scripts.start ?? '', /^electron\b/, 'npm start hands the tree to Electron');
  assert.ok(main, 'package.json names the main process, or `electron .` has nothing to load');
  assert.ok(existsSync(new URL(`../${main}`, import.meta.url)), `${main} is in the tree`);
});
