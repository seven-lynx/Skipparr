import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

/** The plan, read fresh per test: a cached copy would hide an edit made mid-run. */
function plan() {
  return readFileSync(new URL('../docs/plan.md', import.meta.url), 'utf8');
}

test('the plan doc is in the repository', () => {
  const text = plan();
  assert.match(text, /^# \S/m, "the plan doc opens with a title");
  assert.ok(text.split(/\r?\n/).some((line) => /^### /.test(line)), "the plan doc names phases");
});

test('the plan doc says what it refuses and what it has not settled', () => {
  const text = plan();
  assert.match(text, /^## Non-goals$/m, "the plan names its non-goals");
  assert.match(text, /^## Decisions$/m, "the plan records what is settled");
  assert.match(text, /^- \*\*Open: /m, "a question still open is labelled Open:");
});

test('every phase says what is out of scope for it', () => {
  const phases = plan().split(/^### /m).slice(1);
  assert.ok(phases.length > 0, "the plan has phases to read");
  for (const phase of phases) {
    const title = phase.split(/\r?\n/, 1)[0];
    assert.match(phase, /^Out of scope: /m, `phase "${title}" does not say what it is not`);
  }
});