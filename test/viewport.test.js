import assert from 'node:assert/strict';
import { test } from 'node:test';

import { REMEASURE_SCRIPT, remeasureViewport } from '../app/viewport.mjs';

/** A `webContents` that records what the app asked its page to do, and answers as told. */
function fakeView({ destroyed = false, answer = true } = {}) {
  const calls = [];

  return {
    calls,
    isDestroyed: () => destroyed,
    executeJavaScript(script, userGesture) {
      calls.push({ script, userGesture });

      return answer ? Promise.resolve(0) : Promise.reject(new Error('view is gone'));
    },
  };
}

test('a service view is asked to re-measure its viewport, once, with a gesture', async () => {
  const view = fakeView();

  assert.equal(await remeasureViewport(view), true);
  assert.equal(view.calls.length, 1);
  assert.equal(view.calls[0].script, REMEASURE_SCRIPT);
  assert.equal(view.calls[0].userGesture, true);
});

test('the nudge is a resize, the event a lazy list re-checks itself on', () => {
  // Radarr's list marks a poster loaded only when its wrapper measures inside the viewport at
  // mount, and re-checks on a window resize or scroll. A blank poster is one that measured
  // outside a viewport that was not yet the real one, so the nudge is the resize itself.
  assert.match(REMEASURE_SCRIPT, /dispatchEvent/);
  assert.match(REMEASURE_SCRIPT, /"resize"|'resize'/);
  assert.doesNotMatch(REMEASURE_SCRIPT, /scrollBy|scrollTo/);
  assert.doesNotMatch(REMEASURE_SCRIPT, /innerHTML|document\.write/);
});

test('a destroyed view is left alone rather than asked', async () => {
  const view = fakeView({ destroyed: true });

  assert.equal(await remeasureViewport(view), false);
  assert.equal(view.calls.length, 0);
});

test('a page that refuses the script is not an exception the launch has to carry', async () => {
  const view = fakeView({ answer: false });

  assert.equal(await remeasureViewport(view), false);
});

test('nothing at all is answered false, not thrown', async () => {
  assert.equal(await remeasureViewport(null), false);
  assert.equal(await remeasureViewport(undefined), false);
  assert.equal(await remeasureViewport({}), false);
});
