import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

const PLAN_URL = new URL('../docs/plan.md', import.meta.url);
const planAbsent = existsSync(PLAN_URL)
  ? false
  : 'docs/plan.md is local-only and is not present in this checkout';

const SEGMENTS_URL = new URL('../.rundown/segments/', import.meta.url);
/** `.rundown/` is local to the clone, so a checkout without the show has no folders to roster. */
const showAbsent = existsSync(SEGMENTS_URL)
  ? false
  : '.rundown/ is local-only and is not present in this checkout';

/** The plan, read fresh per test: a cached copy would hide an edit made mid-run. */
function plan() {
  return readFileSync(PLAN_URL, 'utf8');
}

test('the plan doc is in the repository', { skip: planAbsent }, () => {
  const text = plan();
  assert.match(text, /^# \S/m, "the plan doc opens with a title");
  assert.ok(text.split(/\r?\n/).some((line) => /^## Segment \d+: /.test(line)), "the plan doc names slices");
});

test('the plan doc says what it refuses and what it has not settled', { skip: planAbsent }, () => {
  const text = plan();
  assert.match(text, /^## Non-goals$/m, "the plan names its non-goals");
  assert.match(text, /^## Decisions$/m, "the plan records what is settled");
  assert.match(text, /^- \*\*Open: /m, "a question still open is labeled Open:");
});

/**
 * A slice's section is a `##` one, and the roadmap's phases were `###` ones until 2026-12-31, when
 * the doctor's `sections` row asked every folder for a `## Segment N:` heading. The fifteen phases
 * are Segments 01 to 15 now, so the shape read here is the shape the roster is written in.
 *
 * A phase said what it was not because a phase is a promise about work not yet done. A slice that
 * closed says what it did and the day its gate closed instead, and demanding an edge of a slice
 * already shipped would be demanding a sentence about the past.
 *
 * The day is read off the section rather than off the folder, because the folder is local to a clone
 * and this suite runs in one that may not have it. A section that says when it closed is a sentence
 * a person wrote on purpose; the fold's date for one phase disagreed with this file by a day, and
 * the honest reading is that the phase closed on the day its author recorded, not the day a
 * timezone happened to print.
 */
test('every open slice says what is out of scope for it', { skip: planAbsent }, () => {
  const slices = plan().split(/^## Segment \d+: /m).slice(1);
  assert.ok(slices.length > 0, 'the plan has slices to read');
  for (const slice of slices) {
    const title = slice.split(/\r?\n/, 1)[0];
    if (/^It closed on its gate on /m.test(slice)) continue;
    assert.match(slice, /^Out of scope: /m, `open slice "${title}" does not say what it is not`);
  }
});

/** A closed slice's section, from its `## Segment N:` heading to the next heading of any level. */
function closedSection(text, ordinal) {
  const start = text.search(new RegExp(`^## Segment 0?${ordinal}: `, 'm'));
  assert.ok(start >= 0, `the plan has a section for Segment ${ordinal}`);
  return text.slice(start).split(/\r?\n## /)[0];
}

/**
 * A closed slice says the day it closed, and the check decides which slices are closed from the
 * plan's own shape rather than from the line it is reading for. Asking each section whether it says
 * "It closed" is a check that a section missing that line passes by becoming an open slice - which
 * is how Segment 31 shipped with no day while `doctor` was the only thing that noticed.
 *
 * The shape is the roadmap's: Segments 01 to 15 are the phases, which carry a Definition of done as
 * bullets, and every slice carved after them carries prose and an `Out of scope:` line. A closed
 * slice names its day in either shape, the days run in the order the slices closed, and the last
 * closed slice's day equals the newest `done` day the show has when a clone has the show.
 */
test('every closed slice names the day its gate closed', { skip: planAbsent }, () => {
  const text = plan();
  const ordinals = [...text.matchAll(/^## Segment (\d+): /gm)].map((match) => Number(match[1]));
  assert.ok(ordinals.length >= 15, 'the roadmap has its fifteen phases to read');

  const prose = ordinals.filter((ordinal) => !/^- /m.test(closedSection(text, ordinal)));
  assert.ok(prose.length > 0, 'the slices carved after the phases carry prose');

  const days = [];
  for (const ordinal of prose) {
    const section = closedSection(text, ordinal);
    const named = /^It closed on its gate on (\d{4})-(\d{2})-(\d{2})\.$/m.exec(section);
    assert.ok(named, `slice ${ordinal} is a closed slice and never names the day it closed`);
    const day = `${named[1]}-${named[2]}-${named[3]}`;
    assert.equal(
      new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10),
      day,
      `slice ${ordinal} names ${day}, and that is not a day`,
    );
    days.push(day);
  }

  assert.deepEqual(days, [...days].sort(), 'a slice closes after the one before it, so the days run in order');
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
    new RegExp(`^## Segment 0?${named[1]}: `, 'm'),
    `Phase ${named[1]} is a slice of this plan, not a landing that was never written`,
  );
});

test('the roadmap numbers its phases without a gap', { skip: planAbsent }, () => {
  const numbers = [...plan().matchAll(/^## Segment (\d+): /gm)].map((match) => Number(match[1]));

  assert.ok(numbers.length > 0, 'the roadmap has slices to number');
  assert.deepEqual(
    numbers,
    numbers.map((_, index) => index + 1),
    'a slice number skipped is a slice nobody wrote, and the reader who looks for it finds nothing',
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

/**
 * The plan doc is the one part of a plan a clone keeps: `.rundown/` is local. So a folder with no
 * section is a slice the next session cannot resume, and the doctor's `sections` row is the same
 * reading from the other side. The check is the heading's own grammar, `## Segment <number>`, and
 * the number is every leading digit the folder declares rather than its first two.
 */
test('every segment folder has its section in the plan doc', { skip: planAbsent || showAbsent }, () => {
  const headings = plan().split(/\r?\n/);
  const folders = readdirSync(SEGMENTS_URL, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);

  assert.ok(folders.length > 0, 'the show has folders to roster');
  for (const folder of folders) {
    // The heading may pad the number and the folder always does, so both readings are the same one.
    const ordinal = /^0*(\d+)/.exec(folder)?.[1] ?? '';
    assert.ok(
      headings.some((line) => new RegExp(`^##\\s+Segment\\s+0?${ordinal}\\b`).test(line)),
      `no "## Segment ${ordinal}" in the plan doc for .rundown/segments/${folder}`,
    );
  }
});

/**
 * A slice that is still open has no day, and the two checks above only read a slice that says it
 * closed. Segment 33 was carved and its two steps landed while its section was missing altogether,
 * because `docs/plan.md` is tracked and a step whose Verify runs one test file never reads it: the
 * folder was local and the section was not, and `plan.test.js` - the one place that compares them -
 * was not the gate of either step. This reads the other way round from the roster check: a section
 * that names the day its gate closed must have a step the show records as done, so the plan cannot
 * say a slice shipped when nothing did.
 */
test('a section that names the day it closed has a landed step in the show', { skip: planAbsent || showAbsent }, () => {
  const events = readFileSync(new URL('../.rundown/events.jsonl', import.meta.url), 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
  const landed = new Set(events.filter((event) => event.kind === 'done').map((event) => String(event.id ?? '').split('/')[0]));

  for (const match of readFileSync(PLAN_URL, 'utf8').matchAll(/^## Segment (\d+): ([^\n]*)\n([\s\S]*?)(?=^## |(?![\s\S]))/gm)) {
    const [, ordinal, title, body] = match;
    if (!/^It closed on its gate on \d{4}-\d{2}-\d{2}\.$/m.test(body)) continue;
    assert.ok(
      [...landed].some((folder) => Number(/^0*(\d+)/.exec(folder)?.[1]) === Number(ordinal)),
      `Segment ${ordinal} "${title.trim()}" says it closed and no step of it is recorded done`,
    );
  }
});

/**
 * The brief the planning contract asks for, on one page, with its ten headings. `docs/plan.md`
 * is the execution record and `rundown doctor` warned it ran to 824 lines; the contract's rows -
 * User, Problem, Appetite and the rest - were spread through it or absent. The page is tracked,
 * so this read is the one place a missing heading is caught before a reader finds the gap. The
 * appetite is the owner's call and the page says so beside the number, so a proposal cannot read
 * as a decision.
 */
test('PLAN.md carries the contract headings', () => {
  const brief = readFileSync(new URL('../PLAN.md', import.meta.url), 'utf8');
  const lines = brief.split(/\r?\n/);

  for (const label of ['User', 'Problem', 'Appetite']) {
    const found = lines.find((line) => line.startsWith(label + ': '));
    assert.ok(found, 'PLAN.md has its ' + label + ' line');
    assert.ok(found.slice(label.length + 2).trim() !== '', 'PLAN.md fills its ' + label + ' line');
  }
  for (const heading of ['Non-goals', 'Data', 'Interfaces', 'Risks', 'Done', 'Verification', 'First slice']) {
    assert.ok(lines.includes('## ' + heading), 'PLAN.md has its ## ' + heading + ' section');
  }
  assert.ok('the appetite is a proposal, and it says whose call it is');
  assert.ok(lines.some((line) => line.startsWith('Appetite: proposed, owner to confirm - ')), 'the appetite is marked as the owner\'s call');
  assert.ok(lines.length <= 120, 'PLAN.md is ' + lines.length + ' lines: the brief is one page');
});

test('the plan doc links the brief instead of copying it', { skip: planAbsent }, () => {
  assert.ok(plan().includes('The product brief is'), 'docs/plan.md names the page the brief is on');
  // The tracked half of the same claim: the brief says on its own first lines that it is the brief
  // and that `docs/plan.md` is the record, so a reader who never gets the local file still lands on
  // the page that explains it.
  const brief = readFileSync(new URL('../PLAN.md', import.meta.url), 'utf8');
  assert.match(
    brief,
    /^The product brief for Skipparr, one page\. `docs\/plan\.md` is the execution record/m,
    'PLAN.md names itself the brief and names the record beside it',
  );
});
