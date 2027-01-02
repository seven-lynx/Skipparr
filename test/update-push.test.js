import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ABOUT_CHANNEL } from '../app/chrome.mjs';
import { readOnce } from '../app/updater.mjs';
import { aboutMarkup } from '../app/renderer/about.js';

/**
 * The update answer reaching the panel: one read per launch, and the panel painted from it.
 *
 * `app/main.mjs` cannot be imported here - it imports Electron, and the suite never opens a window -
 * so the two halves are proved where each one lives. The once-per-launch contract is driven as a
 * function with its read handed in, and the handover is read out of the window, the preload and the
 * page as text, the way the rest of this tree proves a composition it cannot run.
 */

const MAIN = readFileSync(new URL('../app/main.mjs', import.meta.url), 'utf8');
const PRELOAD = readFileSync(new URL('../app/preload.cjs', import.meta.url), 'utf8');
const PAGE = readFileSync(new URL('../app/renderer/index.html', import.meta.url), 'utf8');

/** A read that counts how many times it was asked, and answers what it was built with. */
function counted(answer) {
  const asked = [];
  const read = async (options) => {
    asked.push(options);

    return answer;
  };

  return { read, asked };
}

const ANSWER = { state: 'current', current: '0.0.0', latest: '0.0.0', reason: null };

test('the feed is asked once, and every later caller reads the answer it produced', async () => {
  const { read, asked } = counted(ANSWER);
  const feed = readOnce({ current: '0.0.0', read });

  assert.equal(feed.answer(), null, 'before the read returns, nothing has been read');

  const [first, second] = await Promise.all([feed.ask(), feed.ask()]);
  const third = await feed.ask();

  assert.deepEqual(asked, [{ current: '0.0.0', portable: false }], 'one read, with this build as its subject');
  assert.deepEqual([first, second, third], [ANSWER, ANSWER, ANSWER]);
  assert.deepEqual(feed.answer(), ANSWER, 'and the painter has it after the fact');
});

test('a portable build is decided before the read, so a zip never asks', async () => {
  const { read, asked } = counted(ANSWER);
  const feed = readOnce({ current: '0.0.0', portable: true, read });

  await feed.ask();

  assert.deepEqual(asked, [{ current: '0.0.0', portable: true }], 'the read is told, and `readUpdate` refuses to fetch');
});

test('a read that fails is a rejection the window names, not a silent up-to-date', async () => {
  const feed = readOnce({
    current: '0.0.0',
    read: async () => {
      throw new RangeError('the body was not a body');
    },
  });

  await assert.rejects(feed.ask(), RangeError);
  assert.equal(feed.answer(), null, 'nothing was read, so nothing is stated');
});

test('the window asks the feed on the tick, sends the answer on the panel message, and repaints when it lands', () => {
  assert.match(MAIN, /import \{ createUpdateCheck, isPortable, readOnce \} from '\.\/updater\.mjs'/, 'the window holds the reader');

  // The tick the bar is painted from is what asks: one painter, one message.
  const tick = MAIN.slice(MAIN.indexOf('function startPolling'), MAIN.indexOf('if (', MAIN.indexOf('function startPolling')));
  assert.match(tick, /pushAbout\(window\)/, 'the panel is repainted on the same tick as the bar');

  assert.match(MAIN, /readOnce\(\{ current: app\.getVersion\(\), portable \}\)/, 'the subject is this build');
  assert.match(MAIN, /isPortable\(dirname\(process\.execPath\)\)/, 'and portable is read from where the executable sits');
  assert.match(MAIN, /update: readFeed\(window\)/, 'the answer rides the panel message');
  assert.match(MAIN, /if \(!window\.isDestroyed\(\)\) pushAbout\(window\)/, 'and the panel is painted again the moment it arrives');

  assert.match(PRELOAD, new RegExp(`on\\('${ABOUT_CHANNEL}'`), 'the page hears it on the channel the chrome names');
  assert.match(PAGE, /onAbout\?\.\(\(facts\) => window\.renderAbout\(facts\)\)/, 'and paints what the window sent');
});

test('the message the window sends is the panel it paints', () => {
  const html = aboutMarkup({ version: '0.0.0', memory: 1_048_576, update: ANSWER });

  assert.match(html, /data-update="current"/, 'the state travels');
  assert.match(html, /up to date: 0\.0\.0/);
  assert.match(html, /1 MB/, 'and the measured bytes beside it');
});

test('a launch that has not been told yet sends the truth: nothing was read', () => {
  const html = aboutMarkup({ version: '0.0.0', update: null });

  assert.match(html, /data-update="unknown"/);
  assert.doesNotMatch(html, /up to date/, 'an unread feed is never painted as a current build');
});
