import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

/**
 * The cadence workflow, read as text.
 *
 * The same instrument `test/workflow.test.js` uses, and for the same reason: this tree parses no YAML,
 * and what has to be true here is a handful of lines - a monthly schedule that does not wait for an
 * upstream, one call to `scripts/deps.mjs --check`, and a job with no permission to bump anything. A
 * workflow that drifted would otherwise fail on the first of a month, in a run nobody is watching.
 */

/** The workflow, read fresh per test: a cached copy would hide an edit made mid-run. */
function workflow() {
  return readFileSync(new URL('../.github/workflows/electron.yml', import.meta.url), 'utf8');
}

test('the cadence runs monthly, on its own clock', () => {
  const text = workflow();

  assert.match(text, /^on:\s*$/m);
  assert.match(text, /^ {2}schedule:\s*$/m);
  assert.match(text, /^ {4}- cron: '0 6 1 \* \*'$/m, 'the first of the month, quoted so the stars stay stars');
  assert.match(text, /^ {2}workflow_dispatch:\s*$/m, 'a person can ask without waiting for the first');
});

test('day-of-month is a fixed day, not a wildcard that would read as six-hourly', () => {
  const cron = /^ {4}- cron: '([^']+)'$/m.exec(workflow());

  assert.ok(cron, 'the workflow has a cron line');
  assert.equal(cron[1].split(' ')[2], '1', `day-of-month is a day, not ${cron[1].split(' ')[2]}`);
});

test('the job asks Electron the question through the module, and only reads', () => {
  const text = workflow();

  assert.match(text, /run: node scripts\/deps\.mjs --check/, 'the check is the exit code the job reads');
  assert.match(text, /^permissions:\s*\n {2}contents: read$/m, 'a cadence check writes nothing here');
  assert.doesNotMatch(text, /contents: write/, "a Chromium bump is a person's commit, never a scheduled one");
});

test("it is not the release workflow's job, because that one never asks this feed", () => {
  const text = workflow();

  assert.match(text, /^ {2}cadence:\s*$/m);
  assert.doesNotMatch(text, /needs: watch/, 'nothing here waits on the upstream comparison');
  assert.match(text, /^ {4}runs-on: ubuntu-latest$/m, 'it reads a feed: no service starts and no window opens');
});

test('the feed is read with a token, so a scheduled run is not rate-limited out of its answer', () => {
  assert.match(workflow(), /GITHUB_TOKEN: \$\{\{ secrets\.GITHUB_TOKEN \}\}/);
});
