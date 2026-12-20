import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { noticesText } from '../scripts/notices.mjs';
import { TREE } from '../scripts/package.mjs';
import { SERVICES, readPin, validatePin } from '../scripts/upstream.mjs';

/**
 * `docs/hand-pin.md`, compiled by the code it describes.
 *
 * The procedure is a page of prose and commands, and prose is true only until a flag is renamed
 * or a rule tightens. So the doc is not read for its sentences: every command it names has to be
 * a script this tree has and a flag that script parses, every field it tells a person to fill has
 * to be a field the pin validates, and the worked example has to be an entry `validatePin`
 * accepts - spliced into the real pin, with the two apps it leaves alone asserted untouched.
 *
 * The one claim a case file cannot prove is that the selftest passes against a real build: that
 * is the packaged gate's job. What is proven here is that the doc's proof runs in the order the
 * doc gives, on the tree `package` assembles, ending in the line the selftest prints.
 *
 * Nothing here reaches the network, starts a service or writes this checkout: the example is
 * spliced in memory.
 */

/** The repository root, so a path here is the path a person would open. */
const ROOT = fileURLToPath(new URL('../', import.meta.url));

/** The pipeline the doc may name, and the only place a command it prints can resolve. */
const SCRIPTS = join(ROOT, 'scripts');

/** The procedure, read fresh per case: a cached copy would hide an edit made mid-run. */
function doc() {
  return readFileSync(join(ROOT, 'docs', 'hand-pin.md'), 'utf8');
}

/** The real pin, read fresh per case. */
function pin() {
  return readPin(join(ROOT, 'upstream.json'));
}

/** A deep copy, so a case can move one field without touching the object it read. */
function copy(value) {
  return JSON.parse(JSON.stringify(value));
}

/**
 * The doc's worked example: the one fenced `json` block that is a single app's entry. The block
 * is the edit a person makes, so the service it names is the service it moves.
 */
function example() {
  const blocks = [...doc().matchAll(/```json\r?\n([\s\S]*?)```/g)].map((match) => match[1]);

  for (const block of blocks) {
    let parsed;
    try {
      parsed = JSON.parse(block);
    } catch {
      continue;
    }

    const keys = Object.keys(parsed);
    if (keys.length === 1 && SERVICES.includes(keys[0])) return { service: keys[0], entry: parsed[keys[0]] };
  }

  assert.fail('the doc carries no json block holding one app entry, so there is no edit to follow');
}

/** The real pin with the doc's example spliced in, which is what following the doc produces. */
function spliced() {
  const { service, entry } = example();
  const next = copy(pin());
  next.apps[service] = entry;
  return { service, entry, next };
}

test('the procedure is a doc, and it moves one app in two named files', () => {
  const text = doc();

  assert.match(text, /^# \S/m, 'the doc opens with a title');
  assert.ok(text.includes('upstream.json'), 'it names the file a version lives in');
  assert.ok(text.includes('THIRD-PARTY-NOTICES.md'), 'and the second file the edit makes stale');
  assert.match(text, /not a release/i, 'it says plainly that a hand pin is not a release');
});

test('the five fields it tells a person to fill are the five the pin validates', () => {
  const text = doc();
  const fields = ['repo', 'version', 'asset', 'sha256', 'commit'];

  assert.deepEqual(fields.slice().sort(), Object.keys(pin().apps.radarr).sort(), 'the doc lists the pin fields, and only them');
  for (const field of fields) assert.ok(text.includes(`\`${field}\``), `${field} is named as a field to fill`);
});

test("the worked example is a pin the reader would accept, and the two apps it does not name stay put", () => {
  const { service, entry, next } = spliced();
  const before = pin();

  assert.equal(entry.repo, before.apps[service].repo, 'the repository does not move with a version');
  assert.doesNotThrow(() => validatePin(next), 'following the doc produces a pin the reader accepts');

  for (const other of SERVICES) {
    if (other === service) continue;
    assert.deepEqual(next.apps[other], before.apps[other], `${other} is untouched, which is what the doc promises`);
  }
});

test("the asset rule the doc states is the pin's own: an archive of another version is refused", () => {
  const { service, entry, next } = spliced();
  const stale = copy(next);

  stale.apps[service].asset = entry.asset.replace(entry.version, '0.0.0.1');
  assert.throws(() => validatePin(stale), /asset does not name version/, 'the refusal the doc warns about is the one the pin raises');
});

test("the case rule the doc states is the pin's own: Get-FileHash prints uppercase and the pin refuses it", () => {
  const text = doc();

  assert.ok(text.includes('Get-FileHash'), 'the doc names the digest command a person on Windows has');
  assert.match(text, /lowercase/i, 'and says its output is lowercased before it is written down');

  const { next } = spliced();
  next.apps.radarr.sha256 = 'A'.repeat(64);
  assert.throws(() => validatePin(next), /is not 64 lowercase hex characters/, 'an uppercased digest is a refusal, not a fold');
});

test('a moved pin makes the committed notices stale, which is why the doc re-renders them', () => {
  const moved = copy(pin());
  moved.apps.radarr.version = '9.9.9.9999';

  assert.notEqual(noticesText(moved), noticesText(pin()), 'a pin that moved renders different notices');
  assert.ok(noticesText(moved).includes('Version: 9.9.9.9999'), 'and the new version is the one they name');
  assert.ok(doc().includes('node scripts/notices.mjs'), 'so the doc re-renders the file rather than editing it');
});

test('every command it names is one this tree has, with a flag that script parses', () => {
  const text = doc();
  const named = new Set();
  const mentions = [...text.matchAll(/node scripts\/([a-z0-9-]+)\.mjs([^\n`]*)/g)];

  assert.ok(mentions.length > 0, 'the doc prints at least one command');

  for (const [, name, tail] of mentions) {
    const file = join(SCRIPTS, `${name}.mjs`);
    assert.ok(existsSync(file), `the doc names scripts/${name}.mjs, which is not in this tree`);
    named.add(name);

    const source = readFileSync(file, 'utf8');
    const flags = [...tail.split(/\bnode\b/)[0].matchAll(/--[a-z0-9-]+/g)].map((match) => match[0]);

    for (const flag of flags) {
      assert.ok(source.includes(flag), `the doc gives ${name} ${flag}, and scripts/${name}.mjs does not parse it`);
    }
  }

  for (const name of ['upstream', 'fetch', 'package', 'selftest', 'notices']) {
    assert.ok(named.has(name), `${name} is part of the procedure and the doc does not print it`);
  }

  assert.ok(text.includes('npm test'), 'the suite is one of the two commands that prove the build');
});

test('the proof is the suite, then the tree, then the selftest - on the tree package assembles', () => {
  const text = doc();
  const at = (needle) => {
    const index = text.indexOf(needle);
    assert.notEqual(index, -1, `the doc does not print ${needle}`);
    return index;
  };

  assert.equal(TREE, 'Skipparr', 'the tree the selftest reads is the one the package step assembles');
  assert.ok(text.includes(`build\\${TREE}`) || text.includes(`build/${TREE}`), 'the doc names the directory the selftest reads by default');

  const suite = at('npm test');
  const fetch = at('node scripts/fetch.mjs');
  const pack = at('node scripts/package.mjs');
  const selftest = at('node scripts/selftest.mjs');

  assert.ok(suite < fetch, 'the suite proves the pin before 300 MB is downloaded for a build');
  assert.ok(fetch < pack && pack < selftest, 'the tree is downloaded, assembled, then started');

  const closing = 'selftest ok - 3 services, versions equal the pin';
  assert.ok(text.includes(closing), 'the doc names the line a proven build ends in');
  assert.ok(readFileSync(join(SCRIPTS, 'selftest.mjs'), 'utf8').includes('selftest ok - '), 'and that is the line the selftest prints');
});

test('the README points at the procedure, so it is reachable from the tour', () => {
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');

  assert.ok(readme.includes('docs/hand-pin.md'), 'the tour names the doc a person follows when the watcher cannot run');
});

