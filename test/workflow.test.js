import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

/**
 * The release workflow, read as text.
 *
 * There is no YAML parser in this tree and there is not going to be one for a file the
 * repository owns: what has to be true is that the schedule is six-hourly, that the release job
 * hangs off the watcher, and that exit 3 is the one code that turns into a green skip. Each of
 * those is a line, so each is asserted as one - a workflow that drifted would fail here rather
 * than on a scheduled runner at two in the morning.
 */

/** The workflow, read fresh per test: a cached copy would hide an edit made mid-run. */
function workflow() {
  return readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8');
}

test('the watcher runs on a six-hour schedule, and on demand', () => {
  const text = workflow();

  assert.match(text, /^on:\s*$/m);
  assert.match(text, /^ {2}schedule:\s*$/m);
  assert.match(text, /^ {4}- cron: '0 \*\/6 \* \* \*'$/m, 'six-hourly, quoted so the stars stay stars');
  assert.match(text, /^ {2}workflow_dispatch:\s*$/m, 'a person can run it without waiting for the clock');
});

test('both jobs run on the product\'s platform, and the release may write', () => {
  const text = workflow();

  assert.equal(text.match(/runs-on: windows-latest/g)?.length, 2, 'both the watcher and the release run on Windows');
  assert.match(text, /^permissions:\s*\n {2}contents: write$/m, 'committing the pin and a tag needs write');
});

test('the release job hangs off the watcher and cannot run on an exit 3', () => {
  const text = workflow();

  assert.match(text, /^ {2}release:\s*$/m);
  assert.match(text, /^ {4}needs: watch$/m, 'the release job waits for the comparison');
  assert.match(
    text,
    /^ {4}if: needs\.watch\.outputs\.moved == 'true' \|\| inputs\.version != ''$/m,
    'a movement starts it, or a dispatch that names the version',
  );
  assert.ok(text.includes('moved: ${{ steps.watch.outputs.moved }}'), 'the watch job answers with one output');
  assert.match(text, /^ {8}id: watch$/m);
});

test('a first release is dispatched with the version it publishes at', () => {
  const text = workflow();

  assert.match(text, /^ {2}workflow_dispatch:\s*\n {4}inputs:\s*\n {6}version:/m, 'the person names the version');
  assert.match(text, /^ {8}required: false$/m, 'watching without a version is still the default');
  assert.match(
    text,
    /\$\{\{ inputs\.version != '' && format\('--first \{0\}', inputs\.version\) \|\| '' \}\}/,
    'the flag reaches the verb only when the version is there',
  );
});

test('exit 3 becomes moved=false and a green run, and any other failure stays red', () => {
  const text = workflow();
  const branch = text.indexOf('if [ "$code" = "3" ]');
  const quiet = text.indexOf('echo "moved=false" >> "$GITHUB_OUTPUT"');
  const loud = text.indexOf('echo "moved=true" >> "$GITHUB_OUTPUT"');
  const refuses = text.indexOf('exit "$code"');

  assert.ok(branch !== -1, 'the watcher\'s exit code is compared, not the text it printed');
  assert.ok(quiet > branch && quiet < loud, 'nothing moved is the branch that says moved=false');
  assert.ok(refuses !== -1 && refuses < loud, 'a watcher that could not read a feed fails instead of publishing');
  assert.match(text, /^ {8}shell: bash$/m, 'the exit code is kept by a shell that has one');
});

test('the watcher gets a token, so a scheduled run is not rate-limited out of its answer', () => {
  const text = workflow();

  assert.match(text, /^ {10}GITHUB_TOKEN: \$\{\{ secrets\.GITHUB_TOKEN \}\}$/m);
});
