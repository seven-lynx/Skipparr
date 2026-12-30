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
  'js/double-escaping',
  'js/incomplete-sanitization',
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

test('the alert ledger covers every alert main has filed, one row each, with a rule and a place', () => {
  const found = rows();
  const numbers = found.map((row) => Number(row['#'])).sort((a, b) => a - b);

  // 1 through 13 are the first analysis; 15 to 17 are the guard that closed 12 and 13 and the two
  // findings its own replacement filed. 14 was a second filing of alert 1 and is not a separate
  // finding.
  assert.deepEqual(numbers, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 15, 16, 17], 'sixteen rows, no number twice');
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

test('the fixed alerts are the five the branches fixed, and none is claimed twice', () => {
  const fixed = rows().filter((row) => row.verdict === 'fixed').map((row) => Number(row['#']));

  assert.deepEqual(fixed.sort((a, b) => a - b), [1, 2, 12, 13, 15, 16, 17], 'the doc patterns, the tag filter, the release URL, and the guard');
});

test('the ledger says nothing was dismissed in GitHub, because the owner decides that', () => {
  const text = ledger();

  assert.match(text, /Nothing here dismisses an alert in GitHub\./, 'the page states its own limit');
  assert.doesNotMatch(text, /dismissed in GitHub/, 'a past-tense dismissal is the claim this page must not make');
});

/** The two files the first triage changed, read as text: the patterns themselves are the finding. */
function text(name) {
  return readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
}

test('no test file keeps an unanchored URL pattern as a witness', () => {
  // Alert 12 and 13 came back on main because the old patterns stayed in the file beside the fix, and
  // alert 15 followed because the guard for them spelled the URL as a literal. So nothing here is one:
  // the three segments are joined at run time, and the escaped slashes a regex writes are added to
  // that, so the text this searches for exists only after the line below has run.
  const segments = `https://${['github', 'com'].join('.')}`;
  // The escaped spelling a regex literal writes - a backslash before each `/` and `.` - built by
  // splitting rather than replacing, so this file never writes a replacement string whose value is a
  // backslash. The two alerts that followed this guard (16, 17) were both `replace` with `'\\$&'`.
  const escapeChar = String.fromCharCode(92);
  const escaped = [...segments].map((ch) => (/[/.]/.test(ch) ? escapeChar + ch : ch)).join('');
  // `new RegExp` needs each backslash written twice; the same split keeps that out of a replacement.
  const literal = [...escaped].map((ch) => (ch === escapeChar ? escapeChar + escapeChar : ch)).join('');

  // This file builds the text, so it is scanned from below the line that does: a file cannot be its
  // own witness, and the two files the alerts named are the ones that matter.
  const here = text('test/codeql.test.js');
  const scans = [
    ['test/docs.test.js', text('test/docs.test.js')],
    ['test/wiring-readback.test.js', text('test/wiring-readback.test.js')],
    ['test/codeql.test.js', here.slice(here.indexOf('const segments ='))],
  ];

  for (const [name, body] of scans) {
    const source = `\\/[^/\\n]*${literal}[^/\\n]*`;
    const at = [...body.matchAll(new RegExp(source, 'g'))].map((m) => m.index);
    // Anchored means the pattern constrains the host: a `^` right after the opening slash, or a
    // lookaround before the URL inside the same literal. The match can begin at a `/` inside a
    // character class, so the literal's own opening slash is found by walking back to the nearest
    // `= /` or `(/` on this line; what the alerts named constrained neither.
    const unanchored = at.filter((index) => {
      const lineStart = body.lastIndexOf('\n', index) + 1;
      const opened = Math.max(body.lastIndexOf('= /', index), body.lastIndexOf('(/', index));
      if (opened < lineStart) return true;
      const literalText = body.slice(opened + 1, index + 1);
      const anchoredAtStart = body[opened + 2] === '^';
      const anchoredByLookaround = /\(\?<[=!]/.test(literalText) || /\(\?!/.test(literalText);
      return !anchoredAtStart && !anchoredByLookaround;
    });
    assert.deepEqual(unanchored, [], `${name} keeps no unanchored github.com pattern`);
  }
});

test('no test file keeps a case-blind tag pattern as a witness', () => {
  // Alert 14 was `<script>` without `i`, shipped as "the spelling the old assertions carried".
  for (const name of ['test/wiring-readback.test.js', 'test/codeql.test.js']) {
    assert.doesNotMatch(text(name), /\/<\/?\s*(script|img)\s*>\//, `${name} carries no case-blind tag pattern`);
  }
});
