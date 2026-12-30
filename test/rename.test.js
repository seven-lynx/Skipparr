import assert from 'node:assert/strict';
import test from 'node:test';

import { pause, renameIntoPlace } from '../scripts/rename.mjs';

test('a rename Windows locks for a moment is retried and still lands', () => {
  const waits = [];
  let calls = 0;
  const rename = (from, to) => {
    calls += 1;
    if (calls <= 2) {
      const error = new Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'`);
      error.code = 'EPERM';
      throw error;
    }
  };

  renameIntoPlace('a.staging', 'a', { rename, wait: (ms) => waits.push(ms) });

  assert.equal(calls, 3, 'the third attempt is the one that renamed');
  assert.equal(waits.length, 2, 'and it waited once before each retry');
  assert.ok(waits.every((ms) => ms > 0), 'the wait is a wait, not a spin with no pause');
});

test('a lock that never clears is refused after a bounded number of attempts', () => {
  let calls = 0;
  const rename = () => {
    calls += 1;
    const error = new Error('EPERM: operation not permitted');
    error.code = 'EPERM';
    throw error;
  };

  assert.throws(
    () => renameIntoPlace('a.staging', 'a', { rename, wait: () => {}, attempts: 4 }),
    /EPERM/,
    'the reason Windows gave is the one the caller reads',
  );
  assert.equal(calls, 4, 'and it stops instead of retrying forever');
});

test('a rename that fails for a reason other than a lock is not retried', () => {
  let calls = 0;
  const rename = () => {
    calls += 1;
    const error = new Error('ENOENT: no such file or directory');
    error.code = 'ENOENT';
    throw error;
  };

  assert.throws(() => renameIntoPlace('missing.staging', 'missing', { rename, wait: () => {} }), /ENOENT/);
  assert.equal(calls, 1, 'a path that is not there will not be there on the second look either');
});

test('a caller that asks for no attempts is refused before anything is renamed', () => {
  let calls = 0;

  assert.throws(
    () => renameIntoPlace('a.staging', 'a', { rename: () => { calls += 1; }, wait: () => {}, attempts: 0 }),
    /attempts instead of a positive whole number/,
  );
  assert.equal(calls, 0, 'the mistake is the caller\'s, so the rename is never attempted');
});

test('the pause a retry waits is a real wait, not a spin', () => {
  const started = Date.now();
  pause(40);

  assert.ok(Date.now() - started >= 30, 'the thread slept for about the time it was asked to');
});
