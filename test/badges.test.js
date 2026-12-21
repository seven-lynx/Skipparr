import assert from 'node:assert/strict';
import test from 'node:test';
import { badgesOf, platformBadge } from '../scripts/badges.mjs';

/**
 * The badge reads the state `rundown`'s writer publishes.
 *
 * `docs/platforms.json` has two authors: `rundown badge update` owns the fold and writes `states`, and a
 * repository that has never run it writes `state` on the entry by hand. The renderer read the second
 * only, so the tree whose fold had published `building` shipped an image that still said `live` - and
 * the `badges` job, which compares the image to the entry, was red on every push while the two
 * disagreed about which field was the truth.
 */

/** An entry in the shape the writer leaves: a count, the states it published, and the platforms. */
function entry({ states, state = 'building' } = {}) {
  return {
    progress: { closed: 1, total: 1 },
    ...(states === undefined ? {} : { states }),
    platforms: [{ id: 'cli', name: 'cli', state }],
  };
}

test('the state the writer published is the one the image names', () => {
  const [badge] = badgesOf(entry({ states: { cli: 'live' }, state: 'building' }));

  assert.equal(badge.id, 'cli', 'the platform badge, before the count badge');
  assert.match(badge.text, /cli: live/, 'the fold publishes the state, so the image reads it there first');
  assert.match(badge.text, /#4c1/, "and the colour is that state's own, not the entry's");
});

test('a hand-written entry with no states map still renders its own state', () => {
  const [badge] = badgesOf(entry({ state: 'building' }));

  assert.match(badge.text, /cli: building/, 'no writer has run here, so the entry is the only word on it');
});

test('a state outside the seven is refused wherever it is written', () => {
  assert.throws(
    () => badgesOf(entry({ states: { cli: 'shipped' }, state: 'live' })),
    /not one of the seven states/,
    'a published state this file does not know is a stopped run, not an invented colour',
  );
  assert.throws(() => platformBadge({ id: 'cli', name: 'cli', state: 'shipped' }), /not one of the seven states/);
});
