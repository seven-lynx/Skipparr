import assert from 'node:assert/strict';
import test from 'node:test';

import { createAutoUpdate } from '../app/updater.mjs';

/**
 * The clock that fetches while nobody looks: on only when a person turned it on, once at start, then
 * every 24 hours. The timer and the clock are arguments, so two days pass in the suite in no time at
 * all and nothing is downloaded unless a case says so.
 */

/** A timer that records its callbacks so the suite decides when a tick happens. */
function clock() {
  const timers = [];
  const cleared = [];

  return {
    setTimer: (callback, interval) => {
      const handle = { callback, interval };
      timers.push(handle);

      return handle;
    },
    clearTimer: (handle) => cleared.push(handle),
    tick: async () => {
      for (const timer of timers) await timer.callback();
    },
    get intervals() {
      return timers.map((timer) => timer.interval);
    },
    cleared,
  };
}

/** A download that records what it was asked for and answers a verified path. */
function downloads() {
  const asked = [];

  return {
    asked,
    download: async (asset) => {
      asked.push(asset.url);

      return { path: `C:\\updates\\${asset.url}`, name: asset.url, sha512: asset.sha512, size: asset.size, reused: false };
    },
  };
}

const ASSET = { url: 'Skipparr-9.9.9-win-x64.exe', size: 10, sha512: 'KBp7LkTg' };
const AVAILABLE = { state: 'available', current: '0.2.1', latest: '9.9.9', reason: null, asset: ASSET };
const CURRENT = { state: 'current', current: '0.2.1', latest: '0.2.1', reason: null };

test('the setting off reads the feed zero times, whatever the clock does', async () => {
  const timer = clock();
  const { asked, download } = downloads();
  let reads = 0;

  const auto = createAutoUpdate({
    settings: () => ({ automatic: false, installOnQuit: false }),
    read: async () => {
      reads += 1;
      return AVAILABLE;
    },
    download,
    remember: () => {},
    setTimer: timer.setTimer,
    clearTimer: timer.clearTimer,
  });

  auto.start();
  await timer.tick();

  assert.equal(reads, 0, 'off is off');
  assert.deepEqual(asked, []);
  assert.deepEqual(timer.intervals, []);
});

test('the setting on checks at start and then every 24 hours', async () => {
  const timer = clock();
  const { asked, download } = downloads();
  const remembered = [];
  let reads = 0;

  const auto = createAutoUpdate({
    settings: () => ({ automatic: true, installOnQuit: false }),
    read: async () => {
      reads += 1;
      return AVAILABLE;
    },
    download,
    remember: (answer) => remembered.push(answer),
    setTimer: timer.setTimer,
    clearTimer: timer.clearTimer,
  });

  await auto.start();
  assert.equal(reads, 1, 'a launch with the setting on checks at once');
  assert.deepEqual(timer.intervals, [86_400_000], 'and then once a day');
  assert.deepEqual(asked, [ASSET.url], 'the installer is fetched, because there is one');
  assert.equal(remembered.length, 1, 'and it is remembered for the quit');

  await timer.tick();
  assert.equal(reads, 2, 'a day later the feed is read again');
});

test('an up-to-date build downloads nothing and remembers nothing', async () => {
  const timer = clock();
  const { asked, download } = downloads();
  const remembered = [];

  const auto = createAutoUpdate({
    settings: () => ({ automatic: true, installOnQuit: true }),
    read: async () => CURRENT,
    download,
    remember: (answer) => remembered.push(answer),
    setTimer: timer.setTimer,
    clearTimer: timer.clearTimer,
  });

  await auto.start();

  assert.deepEqual(asked, [], 'nothing to fetch means nothing fetched');
  assert.deepEqual(remembered, []);
  assert.equal(auto.status().last.state, 'current');
});

test('two ticks at once share one download', async () => {
  const timer = clock();
  const { asked, download } = downloads();

  const auto = createAutoUpdate({
    settings: () => ({ automatic: true, installOnQuit: false }),
    read: async () => AVAILABLE,
    download,
    remember: () => {},
    setTimer: timer.setTimer,
    clearTimer: timer.clearTimer,
  });

  await Promise.all([auto.start(), timer.tick()]);

  assert.equal(asked.length, 1, 'a download in flight is not started twice');
});

test('a refusal from the feed or from the download is recorded and the next tick still runs', async () => {
  const timer = clock();
  let reads = 0;

  const auto = createAutoUpdate({
    settings: () => ({ automatic: true, installOnQuit: false }),
    read: async () => {
      reads += 1;
      if (reads === 1) return { state: 'unreadable', current: '0.2.1', latest: null, reason: 'latest.yml answered 404' };
      return AVAILABLE;
    },
    download: async () => {
      throw new Error('download Skipparr-9.9.9-win-x64.exe size 10, got 12');
    },
    remember: () => {},
    setTimer: timer.setTimer,
    clearTimer: timer.clearTimer,
  });

  await auto.start();
  assert.match(auto.status().last.problem, /answered 404/);

  await auto.tick();
  assert.match(auto.status().last.problem, /size 10, got 12/, 'a download that refuses is recorded, not thrown');

  await auto.tick();
  assert.equal(reads, 3, 'the clock keeps running after a failure');
});

test('a portable build answers its sentence, reads nothing and downloads nothing', async () => {
  const timer = clock();
  const { asked, download } = downloads();
  let reads = 0;

  const auto = createAutoUpdate({
    settings: () => ({ automatic: true, installOnQuit: true }),
    portable: true,
    read: async () => {
      reads += 1;
      return AVAILABLE;
    },
    download,
    remember: () => {},
    setTimer: timer.setTimer,
    clearTimer: timer.clearTimer,
  });

  await auto.start();

  assert.equal(reads, 0);
  assert.deepEqual(asked, []);
  assert.equal(auto.status().last.state, 'cannot');
});

test('stop clears the one timer, and start twice does not leave two', async () => {
  const timer = clock();

  const auto = createAutoUpdate({
    settings: () => ({ automatic: true, installOnQuit: false }),
    read: async () => CURRENT,
    download: async () => {
      throw new Error('not reached');
    },
    remember: () => {},
    setTimer: timer.setTimer,
    clearTimer: timer.clearTimer,
  });

  await auto.start();
  await auto.start();
  assert.equal(timer.cleared.length, 1, 'the second start ends the first timer');

  auto.stop();
  assert.equal(timer.cleared.length, 2);
  assert.equal(timer.intervals.length, 2);
});
