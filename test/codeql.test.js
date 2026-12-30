import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

/**
 * The code-scanning workflow, read as text.
 *
 * This tree carries no YAML parser for a file it owns, so what CodeQL needs is asserted as the
 * lines that carry it: the languages the tree is written in, the queries, the three triggers a
 * pilot is worth, and the permissions each step is given. A workflow that drifted would fail
 * here rather than in a scheduled run nobody reads.
 */

/** The workflow, read fresh per test: a cached copy would hide an edit made mid-run. */
function workflow() {
  return readFileSync(new URL('../.github/workflows/codeql.yml', import.meta.url), 'utf8');
}

test('it scans the language the tree is written in, and asks for the extended queries', () => {
  const text = workflow();

  assert.match(text, /^ {10}languages: javascript-typescript$/m, 'the shell and the renderer are JavaScript');
  assert.equal(text.match(/^ {10}languages:/gm)?.length, 1, 'one matrix entry: a language nobody wrote is a run that finds nothing');
  assert.match(text, /^ {10}queries: security-extended$/m);
  assert.match(text, /^ {10}category: \/language:\$\{\{ matrix\.language \}\}$/m);
});

test('it runs on a pull request, a push to main, and the weekly clock', () => {
  const text = workflow();

  assert.match(text, /^ {2}pull_request:$/m);
  assert.match(text, /^ {2}push:\s*\n {4}branches: \[main\]$/m, 'the base branch, not every branch');
  assert.match(text, /^ {4}- cron: '0 4 \* \* 1'$/m, 'weekly, quoted so the stars stay stars');
});

test('the actions are pinned by tag, and the job gets exactly what it needs', () => {
  const text = workflow();

  assert.match(text, /^permissions:\s*\n {2}contents: read$/m, 'reading the tree is all the job asks for');
  assert.match(text, /^ {6}security-events: write$/m, 'uploading an analysis needs it on the job');
  assert.match(text, /uses: github\/codeql-action\/init@v3$/m);
  assert.match(text, /uses: github\/codeql-action\/analyze@v3$/m);
  assert.match(text, /^ {2}analyze:\s*$/m);
});
