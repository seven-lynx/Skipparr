import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// The reader under test is chosen by the file, not by an environment variable: the same test is run
// twice, once against the reader as it shipped before this step and once against the tree.
const WHICH = process.env.UPDATER_UNDER_TEST ?? new URL('../app/updater.mjs', import.meta.url).href;

const { UpdaterError, compareVersions, updateState } = await import(WHICH);

/** [a, b, wanted answer, what it means when it is wrong]. */
const CASES = [
  ['9.9.9', '45.8.3', -1, 'a two-digit major is newer than a one-digit one'],
  ['45.8.3', '9.9.9', 1, 'and the reverse holds'],
  ['0.2.10', '0.2.9', 1, 'a patch is a number, so ten comes after nine'],
  ['0.2.9', '0.2.10', -1],
  ['10.0.0', '9.0.0', 1],
  ['2.0.0', '10.0.0', -1],
  ['0.9.0', '0.10.0', -1, 'the minor decides before the patch'],
  ['1.0.0', '1.0.0', 0, 'the same version is neither newer nor older'],
];

test('versions are three numbers, compared in turn', () => {
  const wrong = [];
  for (const [a, b, want, why] of CASES) {
    const got = compareVersions(a, b);
    if (got !== want) wrong.push(`${a} vs ${b} answered ${got}, wanted ${want}${why === undefined ? '' : ` - ${why}`}`);
  }

  assert.deepEqual(wrong, []);
});

test('a part that is not a number is refused rather than compared', () => {
  assert.throws(() => compareVersions('1.0.0-beta', '1.0.0'), UpdaterError);
  assert.throws(() => compareVersions('1.0.x', '1.0.0'), UpdaterError);
});

test('an answer follows the comparison, so a newer build is offered', () => {
  assert.equal(updateState({ current: '9.9.9', latest: '45.8.3' }).state, 'available');
  assert.equal(updateState({ current: '45.8.3', latest: '9.9.9' }).state, 'current');
  assert.equal(updateState({ current: '0.2.9', latest: '0.2.10' }).state, 'available');
});

// A guard on the test itself: it must be reading the tree it thinks it is reading.
test('the reader under test is the one named', () => {
  const text = readFileSync(new URL(WHICH), 'utf8');
  assert.ok(text.includes('export function compareVersions'));
});
