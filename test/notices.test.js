import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { NOTICES } from '../scripts/package.mjs';
import { firstDifference, main, noticesText } from '../scripts/notices.mjs';
import { SERVICES, readPin } from '../scripts/upstream.mjs';

/**
 * The notices this repository publishes, against the pin they are rendered from.
 *
 * `THIRD-PARTY-NOTICES.md` is a licensing claim - three programs redistributed, each with its
 * repository, the exact commit the source offer answers, and its licence - and a claim typed by
 * hand is true only until the next republish moves a version. So the file is not compared to a
 * list of facts; it is compared to the bytes `upstream.json` renders, which is a file that cannot
 * agree with a stale notices and cannot disagree with a fresh one.
 *
 * The suite reads the real pin because that is the file a drift would move, and it builds its
 * scratch trees under the OS temp so no case edits this checkout. Nothing here reaches the
 * network or the gitignored `vendor/`.
 */

/** The repository root, so a path here is the path a person would open. */
const ROOT = fileURLToPath(new URL('../', import.meta.url));

/** A tracked file at the root, read fresh per case. */
function read(name) {
  return readFileSync(join(ROOT, name), 'utf8');
}

/** The real pin, read fresh per case: a cached copy would hide an edit made mid-run. */
function pin() {
  return readPin(join(ROOT, 'upstream.json'));
}

/** A directory under the OS temp that the case deletes when it ends. */
function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'skipparr-notices-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A root the command can be pointed at: the pin, and a notices file whose text is `text`. */
function rootWith(t, text) {
  const dir = scratch(t);
  copyFileSync(join(ROOT, 'upstream.json'), join(dir, 'upstream.json'));
  if (text !== null) writeFileSync(join(dir, NOTICES), text, 'utf8');
  return dir;
}

/** What a person would see: the two writers the command takes as arguments. */
function capture() {
  const out = [];
  const err = [];
  return { out, err, stdout: (line) => out.push(line), stderr: (line) => err.push(line) };
}

test("the file at the root is the pin's own rendering, byte for byte", () => {
  const text = read(NOTICES);

  assert.equal(text, noticesText(pin()), 'the committed file is rendered from upstream.json, not typed beside it');
  assert.ok(!text.includes('licenses/'), 'the root file names no packaged path, because no vendor tree has been extracted yet');
});

test("each program's section names its repository, version, source commit, archive and licence", () => {
  const text = read(NOTICES);
  const current = pin();

  for (const service of SERVICES) {
    const app = current.apps[service];
    const name = `${service[0].toUpperCase()}${service.slice(1)}`;

    assert.match(text, new RegExp(`^## ${name}$`, 'm'), `${name} has its own section`);
    assert.ok(text.includes(`- Repository: https://github.com/${app.repo}`), `${name}'s repository is named`);
    assert.ok(text.includes(`- Version: ${app.version}`), `${name}'s version is the pin's`);
    assert.ok(text.includes(`- Source commit: ${app.commit}`), `${name}'s source commit answers the source offer`);
    assert.ok(text.includes(`- Windows archive: ${app.asset}`), `${name}'s archive is the one the pin downloads`);
    assert.ok(text.includes('- Licence: GPL-3.0'), `${name}'s licence is named`);
    assert.ok(text.includes(`The corresponding source of ${name} is the commit above.`));
  }

  assert.equal((text.match(/^## /gm) ?? []).length, SERVICES.length, 'three sections, and no fourth');
  assert.match(text, /not affiliated with, endorsed by, or supported by/);
});

test('the sections follow the pin, so a reshuffled pin is a red suite', () => {
  const text = read(NOTICES);
  const places = SERVICES.map((service) => text.indexOf(`## ${service[0].toUpperCase()}${service.slice(1)}`));

  for (const place of places) assert.notEqual(place, -1, 'every service has a heading to order');
  assert.deepEqual([...places].sort((a, b) => a - b), places, 'the order is the pin order, not an alphabetic one');
});

test('a pin that moved in one field renders different bytes, so the comparison can fail', () => {
  const before = read(NOTICES);

  const version = JSON.parse(JSON.stringify(pin()));
  version.apps.radarr.version = '9.9.9.9999';
  assert.notEqual(noticesText(version), before, 'a moved version is a different file');
  assert.ok(noticesText(version).includes('- Version: 9.9.9.9999'), 'and the new version is the one it names');

  const commit = JSON.parse(JSON.stringify(pin()));
  commit.apps.sonarr.commit = 'f'.repeat(40);
  assert.notEqual(noticesText(commit), before, 'a moved commit is a different file');
});

test('--check agrees with this tree and refuses a copy that drifted or went missing', (t) => {
  const here = capture();
  assert.equal(main(['--check'], here), 0, 'the committed file is the pin rendering');
  assert.deepEqual(here.err, [], 'a green check says nothing on stderr');
  assert.match(here.out.join('\n'), /is the pin's own rendering/);

  const drifted = rootWith(t, read(NOTICES).replace(pin().apps.radarr.version, '9.9.9.9999'));
  const moved = capture();
  assert.equal(main(['--check'], moved, drifted), 1, 'a file that disagrees is a refusal');
  assert.match(moved.err.join('\n'), /disagrees with the pin from line \d+; run node scripts\/notices\.mjs/);

  const absent = capture();
  assert.equal(main(['--check'], absent, rootWith(t, null)), 1, 'a missing file is a refusal too');
  assert.match(absent.err.join('\n'), /is missing/);
});

test('writing the notices repairs a drifted tree and says when nothing moved', (t) => {
  const tree = rootWith(t, '# stale\n');

  const wrote = capture();
  assert.equal(main([], wrote, tree), 0);
  assert.match(wrote.out.join('\n'), /^wrote /);
  assert.equal(readFileSync(join(tree, NOTICES), 'utf8'), noticesText(pin()), 'the file is now the pin rendering');

  const again = capture();
  assert.equal(main([], again, tree), 0);
  assert.match(again.out.join('\n'), /^unchanged /, 'a second run rewrites nothing, so a run is never a diff that says nothing');
});

test('a flag it does not know and a pin it cannot read are both non-zero', (t) => {
  const unknown = capture();
  assert.equal(main(['--repair'], unknown), 2);
  assert.match(unknown.err.join('\n'), /not a flag: --repair/);

  const help = capture();
  assert.equal(main(['--help'], help), 0);
  assert.match(help.out.join('\n'), /node scripts\/notices\.mjs --check/);

  const bare = capture();
  assert.equal(main(['--check'], bare, scratch(t)), 2, 'a pin that cannot be read is a failure, never a pass');
  assert.match(bare.err.join('\n'), /refused: /);
});

test('the first line two renderings disagree on is the line a refusal names', () => {
  assert.equal(firstDifference('a\nb\n', 'a\nb\n'), 0, 'the same text has no difference');
  assert.equal(firstDifference('a\nb\n', 'a\nc\n'), 2, 'one line changed is that line');
  assert.equal(firstDifference('a\n', 'a\nb\n'), 2, 'a line added is the line it arrived on');
});

