import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

const PLAN_URL = new URL('../docs/plan.md', import.meta.url);
const planAbsent = existsSync(PLAN_URL)
  ? false
  : 'docs/plan.md is local-only and is not present in this checkout';

/** The plan, read fresh per test: a cached copy would hide an edit made mid-run. */
function plan() {
  return readFileSync(PLAN_URL, 'utf8');
}

test('the plan doc is in the repository', { skip: planAbsent }, () => {
  const text = plan();
  assert.match(text, /^# \S/m, "the plan doc opens with a title");
  assert.ok(text.split(/\r?\n/).some((line) => /^### /.test(line)), "the plan doc names phases");
});

test('the plan doc says what it refuses and what it has not settled', { skip: planAbsent }, () => {
  const text = plan();
  assert.match(text, /^## Non-goals$/m, "the plan names its non-goals");
  assert.match(text, /^## Decisions$/m, "the plan records what is settled");
  assert.match(text, /^- \*\*Open: /m, "a question still open is labeled Open:");
});

test('every phase says what is out of scope for it', { skip: planAbsent }, () => {
  const phases = plan().split(/^### /m).slice(1);
  assert.ok(phases.length > 0, "the plan has phases to read");
  for (const phase of phases) {
    const title = phase.split(/\r?\n/, 1)[0];
    assert.match(phase, /^Out of scope: /m, `phase "${title}" does not say what it is not`);
  }
});

/** One risk bullet of the register, from its `**opening**` to the next bullet or heading. */
function registerRow(text, opening) {
  const start = text.indexOf(`- **${opening}`);
  assert.ok(start >= 0, `the register still carries the row that opens "${opening}"`);

  const rest = text.slice(start + 1);
  const end = rest.search(/^- |^## /m);
  return end === -1 ? rest : rest.slice(0, end);
}

test('the Electron row lands in a phase this document has', { skip: planAbsent }, () => {
  const text = plan();
  const named = /Phase (\d+)/.exec(registerRow(text, 'Electron is a Chromium with CVEs.'));

  assert.ok(named, 'the row names the phase its rule lands in, or nothing owns the cadence');
  assert.match(
    text,
    new RegExp(`^### Phase ${named[1]}: `, 'm'),
    `Phase ${named[1]} is a phase of this plan, not a landing that was never written`,
  );
});

test('the roadmap numbers its phases without a gap', { skip: planAbsent }, () => {
  const numbers = [...plan().matchAll(/^### Phase (\d+): /gm)].map((match) => Number(match[1]));

  assert.ok(numbers.length > 0, 'the roadmap has phases to number');
  assert.deepEqual(
    numbers,
    numbers.map((_, index) => index + 1),
    'a phase number skipped is a slice nobody wrote, and the reader who looks for it finds nothing',
  );
});

test('the renderer list promises no pane the non-goals refuse', { skip: planAbsent }, () => {
  const list = /`app\/renderer\/`:[^\n]*\n[^\n]*/.exec(plan());

  assert.ok(list, 'the plan still enumerates what our chrome is made of');
  assert.doesNotMatch(
    list[0],
    /\bsettings\b/i,
    'a settings screen of our own is a non-goal, so the list above cannot advertise one',
  );
});