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

/** The alert ledger, read fresh per test: a stale copy would hide a row that lost its verdict. */
function ledger() {
  return readFileSync(new URL('../docs/codeql.md', import.meta.url), 'utf8');
}

/**
 * The rows of the ledger's tables, as objects keyed by each table's own header.
 *
 * The two tables column a fixed alert differently from a dismissed one - a fixed row has no reason
 * code to carry - so each table is read against its header rather than one shape guessed for both.
 * A row that loses a column is a row whose key is missing, which is what the tests below assert.
 */
function rows() {
  const out = [];
  let header = null;

  for (const line of ledger().split('\n')) {
    if (/^\|\s*#\s*\|/.test(line)) {
      header = line.split('|').slice(1, -1).map((cell) => cell.trim().toLowerCase());
      continue;
    }
    if (!/^\|\s*\d+\s*\|/.test(line)) continue;
    if (header === null) throw new Error('a row without a header above it');

    const cells = line.split('|').slice(1, -1).map((cell) => cell.trim().replace(/^`(.*)`$/, '$1'));
    const row = {};
    header.forEach((key, i) => {
      row[key] = cells[i];
    });
    if (typeof row.verdict === 'string' && row.verdict.startsWith('dismiss')) {
      row.dismissal = row.verdict.replace(/^dismiss\s*-\s*/, '').replace(/`/g, '');
      row.verdict = 'dismiss';
    }
    out.push(row);
  }

  return out;
}

const RULES = new Set([
  'js/regex/missing-regexp-anchor',
  'js/bad-tag-filter',
  'js/file-access-to-http',
  'js/file-system-race',
]);
const VERDICTS = new Set(['fixed', 'dismiss']);
const DISMISSALS = new Set(['false positive', 'used in tests', "won't fix"]);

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
  assert.match(text, /uses: github\/codeql-action\/init@v4$/m);
  assert.match(text, /uses: github\/codeql-action\/analyze@v4$/m);
  assert.match(text, /^ {2}analyze:\s*$/m);
});

test('the alert ledger covers all thirteen alerts, one row each, with a rule and a place', () => {
  const found = rows();
  const numbers = found.map((row) => Number(row['#'])).sort((a, b) => a - b);

  assert.deepEqual(numbers, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13], 'thirteen alerts, 1 through 13, once each');
  for (const row of found) {
    assert.ok(RULES.has(row.rule), `alert ${row['#']} names a rule this tree knows: ${row.rule}`);
    assert.match(
      row.where,
      /^[\w./-]+\.(m?js|md):\d+(-\d+)?$/,
      `alert ${row['#']} names a path:line: ${row.where}`,
    );
  }
});

test('every row carries a verdict, and a dismissal carries its code-scanning reason', () => {
  for (const row of rows()) {
    assert.ok(VERDICTS.has(row.verdict), `alert ${row['#']} has a verdict from the four: ${row.verdict}`);
    assert.ok(
      (row.verdict === 'fixed' ? row['what it was'] : row.reason)?.length > 20,
      `alert ${row['#']} says why in a sentence, not a word`,
    );
    if (row.verdict === 'dismiss') {
      assert.ok(DISMISSALS.has(row.dismissal), `alert ${row['#']} names a dismissal code: ${row.dismissal}`);
    }
  }
});

test('the four fixed alerts are the four the branch fixed, and none is claimed twice', () => {
  const fixed = rows().filter((row) => row.verdict === 'fixed').map((row) => Number(row['#']));

  assert.deepEqual(fixed.sort((a, b) => a - b), [1, 2, 12, 13], 'the doc patterns, the tag filter, the release URL');
});

test('the ledger says nothing was dismissed in GitHub, because the owner decides that', () => {
  const text = ledger();

  assert.match(text, /Nothing here dismisses an alert in GitHub\./, 'the page states its own limit');
  assert.doesNotMatch(text, /dismissed in GitHub/, 'a past-tense dismissal is the claim this page must not make');
});
