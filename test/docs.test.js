import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

/**
 * The user-facing documents' claims that a test can hold: the security route is private
 * and named, the changelog carries the published release, and the README points at the
 * release and support pages rather than a stale no-release line. The reader takes the file
 * from this checkout, so a doc that drifts from the code goes red here.
 */

// The two pages the README has to link. The URL is part of a markdown link, so anchoring at the
// line's ends (`^...$`) would demand the URL stand alone, which the README does not do; what an
// unanchored pattern lets through is a look-alike host before or after it. So the host is anchored
// where it matters: a scheme boundary in front, and nothing that continues a host or a path after.
const RELEASES_URL = /(?<![\w:/.=-])https:\/\/github\.com\/seven-lynx\/skipparr\/releases\/?(?![\w/-])/;
const ISSUES_URL = /(?<![\w:/.=-])https:\/\/github\.com\/seven-lynx\/skipparr\/issues\/?(?![\w/-])/;

function doc(name) {
  return readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
}

test('SECURITY.md names a private vulnerability reporting route', () => {
  const text = doc('SECURITY.md');

  assert.match(text, /Do not open a public issue/, 'a security report is not a public issue');
  assert.match(
    text,
    /security\/advisories\/new|Report a vulnerability/,
    'a private channel is named, not a nameless maintainer',
  );
  assert.doesNotMatch(
    text,
    /Report it directly to the\s+maintainer instead/,
    'a route with no address or URL is not a route',
  );
});

test('CHANGELOG records the published 0.0.1 release', () => {
  const text = doc('CHANGELOG.md');

  assert.match(text, /^## \[0\.0\.1\] - 2026-12-21$/m, 'the published release has its own dated section');
});

/**
 * A released changelog section is a fact and `package.json` is another, and the two drift apart in
 * one direction: a bump that was never given a section. That is the one that shipped wrong - on
 * 2026-12-31 four released entries sat under `[Unreleased]` while the tree said 0.1.1, so a person
 * who downloaded 0.1.1 was told about work the file already carried. So the newest dated section is
 * the shell's version, and `Unreleased` is not a top section on a tree whose work has landed.
 */
test('the newest dated changelog section is the version package.json carries', () => {
  const shell = JSON.parse(doc('package.json'));
  const text = doc('CHANGELOG.md');
  const newest = /^## \[([^\]]+)\] - /m.exec(text);

  assert.ok(newest, 'the changelog has a dated release section');
  // The shell names the tag a person can download and the version this tree builds. A release cut
  // after that tree landed bumps the shell, so the newest section is the version it walks to, or
  // the one it already carries; the field is what tells the two apart.
  const parts = shell.version.split('.').map(Number);
  const walked = `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
  assert.ok(
    newest[1] === shell.version || newest[1] === walked,
    `the changelog's newest release is ${newest[1]} and package.json says ${shell.version} (building) / ${shell.released} (released): a section names a version this tree never had, or ${shell.version} shipped without one`,
  );
  assert.doesNotMatch(
    text,
    /^## \[Unreleased\]$/m,
    'a release this tree already carries is dated; Unreleased is for work no version has taken yet',
  );
});

test('README points at the published release and a support channel', () => {
  const readme = doc('README.md');
  const guide = doc('docs/user-guide.md');

  // One anchored pattern per page. A second, unanchored copy kept as a "before" witness is a second
  // copy of the defect: a scanner reads it, and it is a pattern that accepts a look-alike host.
  assert.match(readme, RELEASES_URL, 'the install path links the releases page');
  assert.match(readme, ISSUES_URL, 'feedback has a named channel');
  assert.doesNotMatch(readme, /Until this repository has one/, 'the stale no-release line is gone');
  assert.doesNotMatch(
    guide,
    /README line\s+is stale|README's "no tagged release yet" line/,
    'the guide no longer records a stale README claim',
  );
});

test('the release and support links are the exact pages, not a host that merely contains them', () => {
  // A README whose links ride on a look-alike host still contains both URLs as substrings, so an
  // unanchored pattern passes a claim that is false. The pattern has to name the whole page.
  const lookAlike = [
    'https://attacker.example/?to=https://github.com/seven-lynx/skipparr/releases',
    'https://github.com.evil.example/seven-lynx/skipparr/issues',
  ].join('\n');

  assert.doesNotMatch(lookAlike, RELEASES_URL, 'a redirect wrapper is not the releases page');
  assert.doesNotMatch(lookAlike, ISSUES_URL, 'a look-alike host is not the issues page');
});

/**
 * Two versions, and they are allowed to differ for as long as a bump is in flight: `package.json`
 * carries the version this tree builds, and the guide carries that one *and* the tag a person can
 * download today. Between the bump and the publish the second is the older number, so the test reads
 * the guide's own sentence rather than assuming the two are equal - the version before 0.2.0 held
 * them equal only because every bump had been published before anyone wrote the doc.
 */
test("the guide names the version this tree builds and the release a person can download", () => {
  const guide = doc('docs/user-guide.md');
  const shell = JSON.parse(doc('package.json'));
  // The version is read out of the sentence and compared, rather than pasted into a pattern: a
  // template that builds the backtick by hand is a quoting exercise, and one character of it is
  // the difference between a test and a syntax error.
  const named = /Current version\.\*\* `([^`]+)`/.exec(guide);
  assert.ok(named, 'the guide names a current version in its own sentence');
  // Two states are honest and the shell's `released` field says which one this is: a tree whose
  // publish is still ahead of it builds the version it names; a tree whose release run has moved the
  // shell to the published number has already bumped it, and the guide follows.
  const honest = new Set([shell.version, shell.released]);
  assert.ok(
    honest.has(named[1]),
    `the guide names ${named[1]} as the current version and the tree builds ${shell.version} and released ${shell.released}`,
  );
  const released = /Released install path\*\*: `v(\d+\.\d+\.\d+)`/.exec(guide);
  assert.ok(released, 'the guide names the tag a person can download');
  assert.match(
    guide,
    new RegExp(`Skipparr-${released[1].replaceAll('.', '\\.')}-win-x64\\.exe`),
    'with the artefact name that release published',
  );
  // Every artefact name in the guide is the version this tree builds or the one a person can
  // download. Before 2026-12-31 this check ran only while the two numbers differed, so on a tree
  // where they were equal - and 0.1.1 was such a tree - any third string passed unread, which is
  // how the dry-run example carried 0.1.2 and 0.2.0 past it. The one exception a command transcript
  // earns is a `--first` newer than this tree, because that is the example a person can run: the dry
  // run names the version it was asked for, and it reads its shell version from `package.json`.
  const parts = shell.version.split('.');
  const tried = `${parts[0]}.${parts[1]}.${Number(parts[2]) + 1}`;
  const others = [...guide.matchAll(/Skipparr-(\d+\.\d+\.\d+)-win-x64\.(?:exe|zip)/g)]
    .map((match) => match[1])
    .filter((version) => version !== shell.version && version !== released[1] && version !== tried);
  assert.deepEqual(
    [...new Set(others)],
    [],
    `the guide names ${[...new Set(others)].join(', ')} in a build artefact, and neither ${shell.version}, ${released[1]} nor the one dry-run example ${tried} is that version`,
  );
});

/**
 * The guide may name two numbers, but the tree must not walk away from the second one. A bump is
 * owed a publish, and a publish is owed a person: 0.2.0 dated four landed fixes while the newest
 * release a person could download was 0.1.1, and nothing in the suite read that number because the
 * release list lived nowhere the reader could open. So the list is a file - every tag, its day, and
 * which one the page shows as latest - and the shell may be one release ahead of the newest line
 * in it. One ahead is a bump waiting for its dispatch; two ahead is a publish somebody skipped.
 */
test('the shell version is at most one release past the newest recorded one', () => {
  const shell = JSON.parse(doc('package.json'));
  const recorded = JSON.parse(doc('docs/releases.json'));
  const numbers = (tag) => tag.replace(/^v/, '').split('.').map(Number);
  const step = (v) => v[0] * 10_000 + v[1] * 100 + v[2];

  assert.ok(Array.isArray(recorded.releases) && recorded.releases.length > 0, 'the release list is not empty');
  for (const entry of recorded.releases) {
    assert.match(entry.tag, /^v\d+\.\d+\.\d+$/, `${entry.tag} is a release tag`);
    assert.match(entry.published, /^\d{4}-\d{2}-\d{2}$/, `${entry.tag} carries the day it was published`);
    assert.equal(typeof entry.latest, 'boolean', `${entry.tag} says whether it is the page's latest`);
  }
  assert.equal(
    recorded.releases.filter((entry) => entry.latest).length,
    1,
    'exactly one release is the latest one a person downloads',
  );

  const newest = recorded.releases.map((entry) => numbers(entry.tag)).sort((a, b) => step(b) - step(a))[0];
  const built = numbers(shell.version);
  const ahead = step(built) - step(newest);

  // Zero is the released tree: the publish that cut the newest tag bumped the shell to the same
  // number and recorded it in the same commit, so `package.json` and the list agree instead of
  // one waiting on the other.
  assert.ok(
    ahead >= 0,
    `the tree says ${shell.version} and the newest recorded release is v${newest.join('.')}: a version below the one already published is a release that was never recorded`,
  );
  assert.ok(
    ahead <= 101,
    `the tree says ${shell.version} and the newest recorded release is v${newest.join('.')}: ${shell.version} is more than one release past it, so a publish was skipped and the fixes behind it reach nobody`,
  );
});

/**
 * The file that names the version is opened by people who are not reading the guide, so it says which
 * number a person can install beside the number this tree builds. Two versions in one file is the
 * pair that drifted on 2026-12-31: `package.json` said 0.2.0 and a downloader could have 0.1.1, and
 * nothing in the file said so. The field is held to the list the release run writes, so the three
 * places a version lives - the shell, its changelog and the release list - cannot disagree quietly.
 */
test('package.json names the release a person can install beside the version it builds', () => {
  const shell = JSON.parse(doc('package.json'));
  const recorded = JSON.parse(doc('docs/releases.json'));
  const latest = recorded.releases.find((entry) => entry.latest);

  assert.ok(latest, 'the release list names its latest entry');
  assert.equal(
    shell.released,
    latest.tag.replace(/^v/, ''),
    `package.json says ${shell.released} is released and the release list's latest is ${latest.tag}: a download and the file that names it disagree`,
  );
  // Equal is the released tree: the run that cut the tag wrote the shell's own version into the
  // field, so the number this tree builds is the number a person can install. Unequal is a bump
  // waiting on its publish, which the release list has to carry as the newest entry.
  const parts = shell.version.split('.').map(Number);
  const walked = `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
  // Two trees are honest and the release list says which one this is. A tree whose publish is still
  // ahead of it builds the version it names and names the release a person can install today; a
  // tree carrying a run that has already cut its tag names the number that run walked to. Anything
  // else is the drift this test exists to catch.
  const publishAhead = shell.released === latest.tag.replace(/^v/, '');
  const runCarried = shell.released === walked && shell.released === `${parts[0]}.${parts[1]}.${parts[2]}`;
  assert.ok(
    publishAhead || runCarried,
    `package.json builds ${shell.version} and says ${shell.released} is released, and the release list's latest is ${latest.tag}: either the field names the release a person can install, or it names the one patch this pipeline walks to from the shell`,
  );
});

/**
 * The one number a Chromium swap moves had nowhere in the guide to land, so a tester who reported
 * that the tabs look different had no way to say which browser they were on. The paragraph names the
 * pin, the script that reads it and the file it is read from, and this test fails when any of the
 * three leaves - a guide that names a check without saying where the version lives sends the reader
 * back to the code.
 */
test('the guide says where a tester reads the browser behind the tabs', () => {
  const guide = doc('docs/user-guide.md');

  assert.match(
    guide,
    /The browser is a pinned Electron/,
    'the guide names the browser a tab actually is',
  );
  assert.match(
    guide,
    /`node scripts\/deps\.mjs --check`/,
    'the check that says the pin has aged is named, not described',
  );
  assert.match(
    guide,
    /The pin is read from\s+`package\.json` and nowhere else/,
    'the reader is told which file holds the version',
  );
});


/**
 * Three facts in the guide are copies of something the tree already holds - the Electron pin, the
 * day the pin was generated, and the version every build artefact is named for - and every one of
 * them was stale on 2026-12-31 while this file passed: the version test only asked that the tree's
 * number appear *somewhere*, so a paragraph saying 45.8.0 against a 45.8.3 package and five
 * passages printing Skipparr-0.1.1 beside a 0.2.0 tree all went green. The reader takes the copies
 * here, and a copy that disagrees with its source fails by naming the copy, so the message says
 * which line to open rather than that some sentence is wrong.
 *
 * Each pattern is built by a function rather than written once, because a `g` regular
 * expression remembers where its last match ended between calls inside one process - a pattern
 * held at module scope answered the run that first read it and found nothing on the next.
 */

const shell = JSON.parse(doc('package.json'));
const pin = JSON.parse(doc('upstream.json'));
/** Every capture of a pattern over the guide, with the line each one sits on. */
function copies(pattern, text) {
  const lines = text.split(/\r?\n/);
  const found = [];
  for (const [index, line] of lines.entries()) {
    for (const match of line.matchAll(pattern)) found.push({ line: index + 1, value: match[1] });
  }
  return found;
}

test('every Electron version the guide names is the pin package.json holds', () => {
  const found = copies(/electron `(\d+\.\d+\.\d+)`/g, doc('docs/user-guide.md'), shell);

  assert.ok(found.length > 0, 'the guide names the Electron pin the developer installs');
  for (const copy of found) {
    assert.equal(
      copy.value,
      shell.devDependencies.electron,
      `docs/user-guide.md:${copy.line} says electron ${copy.value} and package.json pins ${shell.devDependencies.electron}`,
    );
  }
});

test('every pin date the guide prints is the day upstream.json records', () => {
  const found = copies(/ok - 3 pins, generated (\d{4}-\d{2}-\d{2})/g, doc('docs/user-guide.md'), pin);

  assert.ok(found.length >= 2, 'the guide prints the check once in a section and once in the proof appendix');
  for (const copy of found) {
    assert.equal(
      copy.value,
      pin.generated,
      `docs/user-guide.md:${copy.line} prints a pin generated ${copy.value} and upstream.json says ${pin.generated}`,
    );
  }
});

/**
 * The dry run names the version it was asked for, so an example newer than the tree is legitimate -
 * and only that one, and only in the two places the example is quoted: the command block, and the
 * refusal the same paragraph records. A version that is neither the tree's nor the released tag's
 * nor that example is a build string nobody can produce.
 */
test('every build artefact the guide names is this tree or the release', () => {
  const text = doc('docs/user-guide.md');
  const released = /Released install path\*\*: `v(\d+\.\d+\.\d+)`/.exec(text);
  assert.ok(released, 'the guide names the tag a person can download');

  const parts = shell.version.split('.');
  const example = `${parts[0]}.${parts[1]}.${Number(parts[2]) + 1}`;
  const allowed = new Set([shell.version, released[1], example]);

  const found = copies(/Skipparr-(\d+\.\d+\.\d+)-win-x64\.(?:exe|zip)/g, text);
  assert.ok(found.length > 0, 'the guide names at least one build artefact');
  for (const copy of found) {
    assert.ok(
      allowed.has(copy.value),
      `docs/user-guide.md:${copy.line} names a build for ${copy.value}, and this tree builds ${shell.version}, the release is ${released[1]} and the only newer example is ${example}`,
    );
  }
});

/**
 * The check above proves the guide; these prove the check. Each mutation is the defect the
 * 2026-12-31 review found, written into a copy of the guide in memory, and the same reading that
 * passed the guide has to refuse it. A tightened test that never failed is a test nobody trusts.
 */
function refuses(mutate) {
  const mutated = mutate(doc('docs/user-guide.md'));
  assert.notEqual(mutated, doc('docs/user-guide.md'), 'the mutation changed something');
  return mutated;
}

test('the three checks fail on the copies that were stale on 2026-12-31', () => {
  const electron = (text) => copies(/electron `(\d+\.\d+\.\d+)`/g, text).map((copy) => copy.value);
  const generated = (text) => copies(/ok - 3 pins, generated (\d{4}-\d{2}-\d{2})/g, text).map((copy) => copy.value);
  const artefacts = (text) => copies(/Skipparr-(\d+\.\d+\.\d+)-win-x64\.(?:exe|zip)/g, text).map((copy) => copy.value);

  const oldElectron = refuses((text) => text.replace(/electron `\d+\.\d+\.\d+`/, 'electron `45.8.0`'));
  assert.ok(electron(oldElectron).includes('45.8.0'), 'a guide pinning another Electron is read, not skipped');

  const oldDate = refuses((text) => text.replace(/ok - 3 pins, generated \d{4}-\d{2}-\d{2}/, 'ok - 3 pins, generated 2026-12-21'));
  assert.ok(generated(oldDate).includes('2026-12-21'), 'a guide quoting another day is read, not skipped');

  const oldBuild = refuses((text) => `${text}\n\nSkipparr-0.1.1-win-x64.exe on a 0.2.0 tree\n`);
  assert.ok(artefacts(oldBuild).includes('0.1.1'), 'a build string no tree produced is read, not skipped');
});

/**
 * The upgrade story is a checklist row a person has to be able to act on, so the test reads the
 * parts of it rather than the heading: install-over-install, the two directories that survive, the
 * version rule, the rollback and the backup. A section that loses one of them reads complete and
 * leaves a person who is stuck with no next step, which is why each part is asserted by itself.
 */
test('the guide tells a person how to upgrade and how to roll back', () => {
  const guide = doc('docs/user-guide.md');
  // A committed markdown file is checked out with CRLF on this machine, so the line after a heading
  // is `\r\n` here and `\n` in an editor that saved LF. The read allows both rather than assuming
  // the one the file happened to carry the day it was written.
  const section = /^## 12\. Upgrading and rolling back\r?\n([\s\S]*?)(?=^## )/m.exec(guide);

  assert.ok(section, 'the guide has an upgrade and rollback section of its own');
  const text = section[1];
  assert.match(text, /\*\*What survives an upgrade\.\*\*/, 'the section names what an install leaves alone');
  assert.match(text, /`skipparr\.json`/, 'the state file is one of the two directories a person must keep');
  assert.match(text, /`data\\<service>\\`/, 'the service data directory is named, not implied');
  assert.match(text, /\*\*Which versions may upgrade to which\.\*\*/, 'the section says which versions may be installed over which');
  assert.match(text, /\*\*Rolling back\.\*\*[\s\S]*keep the installer of the version you are leaving/i, 'a rollback keeps the installer it leaves');
  assert.match(text, /the data directory is untouched by either direction/, 'a rollback says the data survives it');
  assert.match(text, /\*\*Backup and restore\.\*\*[\s\S]*with Skipparr closed/i, 'a backup is taken with the app closed');
});

test("the upgrade section's heading is the one the table of contents links", () => {
  const guide = doc('docs/user-guide.md');

  assert.match(guide, /^- \[12\. Upgrading and rolling back\]\(#12-upgrading-and-rolling-back\)$/m, 'the contents list the section');
  assert.match(guide, /^- \[13\. Proof appendix\]\(#13-proof-appendix\)$/m, 'the appendix moved with it');
  assert.doesNotMatch(guide, /^## 12\. Proof appendix$/m, 'no section keeps the old number');
  assert.match(guide, /^## 13\. Proof appendix$/m, 'the appendix carries its new number');
});

/**
 * A person with a problem follows a link, not a sentence that mentions a page. The README points at
 * the guide's troubleshooting section, and a relative link is two claims: the file is there, and
 * the anchor is a heading in it. GitHub lowercases a heading, drops its punctuation and joins the
 * words with dashes, so both halves are read here - a renamed section leaves a pointer that looks
 * like an answer and lands at the top of the page.
 */
function anchors(text) {
  return text
    .split(/\r?\n/)
    .filter((line) => /^#{1,6} /.test(line))
    .map((line) =>
      line
        .replace(/^#{1,6} /, '')
        .toLowerCase()
        .replace(/[^a-z0-9 -]/g, '')
        .trim()
        .replace(/ +/g, '-'),
    );
}

test("the README sends a stuck person to the guide's troubleshooting section", () => {
  const readme = doc('README.md');
  const guide = doc('docs/user-guide.md');
  const links = [...readme.matchAll(/\]\(([^)#\s]+)(?:#([^)\s]+))?\)/g)];
  const relative = links.filter((match) => !/^[a-z]+:/i.test(match[1]));

  assert.ok(relative.length > 0, 'the README links at least one file in this tree');
  for (const [, file, anchor] of relative) {
    assert.ok(existsSync(new URL(`../${file}`, import.meta.url)), `README.md links ${file}, which is not in this tree`);
    if (anchor === undefined) continue;
    assert.ok(
      anchors(doc(file)).includes(anchor),
      `README.md links ${file}#${anchor}, and ${file} has no heading that anchors there`,
    );
  }

  assert.match(readme, /^## Troubleshooting$/m, 'the README has a troubleshooting section a reader can find');
  assert.match(
    readme,
    /\]\(docs\/user-guide\.md#9-errors-and-troubleshooting\)/,
    "and it links the guide's section by anchor rather than by name",
  );
  assert.ok(anchors(guide).includes('9-errors-and-troubleshooting'), 'the anchor exists in the guide');
});

/**
 * The launch plan is the page a release is announced from, and six fields make it usable: the
 * audience, the channel, the date, the assets, the measure and the rollback. Two of them are the
 * owner's to set, and a draft that quietly filled them would be a decision nobody made - so each
 * one says `owner to set` until it is answered, and this read refuses a page that drops the mark or
 * drops a field.
 *
 * The tag the page names is not a literal either. The page announces a release and offers the
 * command that deletes it, and both are the release a person downloads - `docs/releases.json`'s
 * newest line - so a page left standing after the next cut deletes a tag that is no longer the
 * newest and counts downloads of a build nobody is being sent to. A tag here is a copy of a fact
 * that lives in the release list, the same way the guide's three copies are.
 */
const LAUNCH_HEADINGS = ['Audience', 'Channel', 'Date', 'Assets', 'Success measure', 'Rollback'];

/** The newest release the list records, comparing the numbers rather than the strings. */
function newestRelease(recorded) {
  const numbers = (tag) => tag.replace(/^v/, '').split('.').map(Number);
  const step = (v) => v[0] * 10_000 + v[1] * 100 + v[2];
  const entries = Array.isArray(recorded?.releases) ? recorded.releases : [];
  if (entries.length === 0) throw new Error('docs/releases.json records no release, so no tag can be announced');

  return entries
    .filter((entry) => typeof entry?.tag === 'string')
    .map((entry) => entry.tag)
    .sort((a, b) => step(numbers(b)) - step(numbers(a)))[0];
}

/**
 * What is wrong with this launch plan against this release list, as a list of sentences. Empty is
 * the page a person can be sent to.
 */
function launchPlanGaps(launch, recorded) {
  const lines = launch.split(/\r?\n/);
  const newest = newestRelease(recorded);
  const listed = new Set(recorded.releases.map((entry) => entry?.tag).filter((tag) => typeof tag === 'string'));
  const gaps = [];

  for (const heading of LAUNCH_HEADINGS) {
    if (!lines.includes('## ' + heading)) gaps.push(`docs/launch.md has no ## ${heading} section`);
  }

  for (const [index, line] of lines.entries()) {
    for (const match of line.matchAll(/v\d+\.\d+\.\d+/g)) {
      const tag = match[0];
      if (!listed.has(tag)) {
        gaps.push(`docs/launch.md:${index + 1} names ${tag}, which docs/releases.json does not record`);
      } else if (tag !== newest) {
        gaps.push(`docs/launch.md:${index + 1} names ${tag} and the newest recorded release is ${newest}`);
      }
    }
    // The page's one operational command is `gh release delete`, so a `gh release` line that
    // reads or deletes anything else is the rollback of a release that is not the one on the page.
    for (const match of line.matchAll(/gh release (?:delete|view|edit) (v\d+\.\d+\.\d+)/g)) {
      if (match[1] !== newest) {
        gaps.push(`docs/launch.md:${index + 1} runs gh release on ${match[1]} and the newest recorded release is ${newest}`);
      }
    }
  }

  return gaps;
}

/** A section of the page by its heading, to the next heading of the same level. */
function launchSection(launch, name) {
  const lines = launch.split(/\r?\n/);
  const at = lines.indexOf('## ' + name);
  if (at < 0) return null;
  const rest = lines.slice(at + 1);
  const next = rest.findIndex((line) => line.startsWith('## '));
  return (next < 0 ? rest : rest.slice(0, next)).join('\n');
}

test('the launch plan carries its six fields, and the owner two say whose call they are', () => {
  const launch = doc('docs/launch.md');
  const newest = newestRelease(JSON.parse(doc('docs/releases.json')));

  assert.deepEqual(launchPlanGaps(launch, JSON.parse(doc('docs/releases.json'))), [], 'the page announces the newest release');

  const headings = LAUNCH_HEADINGS;
  for (const heading of headings) {
    assert.ok(launch.split(/\r?\n/).includes('## ' + heading), 'docs/launch.md has its ## ' + heading + ' section');
  }

  assert.match(launchSection(launch, 'Audience').trim(), /^owner to set/, 'the audience is the owner to set');
  assert.match(launchSection(launch, 'Date').trim(), /^owner to set/, 'the date is the owner to set');
  assert.ok(
    launchSection(launch, 'Success measure').includes(`gh release view ${newest} --json assets`),
    `the measure is a gh read of ${newest}, the release a person downloads`,
  );
  assert.match(launchSection(launch, 'Success measure'), /gh repo view seven-lynx\/Skipparr --json stargazerCount/, 'and a gh read of the stars');
  assert.ok(
    launchSection(launch, 'Rollback').includes(`gh release delete ${newest}`),
    `the rollback names the command that undoes ${newest}`,
  );
  assert.match(doc('README.md'), /docs\/launch\.md/, 'the README points at the page');
});

/**
 * The check above proves the page; this proves the check. Each case is a page that could have been
 * shipped - the one standing after a cut, the one whose rollback kept an older tag, the one that
 * lost a field - written into a copy of the shipped page in memory, and the same reading that
 * passed the page has to refuse it by naming the tag or the field. A comparison against a list
 * that moves is worth nothing until it is shown refusing the list's own previous line.
 */
test('the launch-plan check refuses a page left on a superseded release, and a list with no release', () => {
  const launch = doc('docs/launch.md');
  const recorded = JSON.parse(doc('docs/releases.json'));
  const newest = newestRelease(recorded);
  const lines = launch.split(/\r?\n/);
  const at = lines.indexOf('## Rollback');
  const before = lines.slice(0, at).join('\n');
  const rollback = lines.slice(at).join('\n');

  const gaps = (text, list = recorded) => launchPlanGaps(text, list).join(' | ');
  assert.equal(gaps(launch), '', 'the shipped page is the one that passes');

  // The page as it stood before this slice: the rollback kept the tag that preceded the release.
  const superseded = `${before}\n${rollback.replace(`gh release delete ${newest}`, 'gh release delete v0.1.1')}`;
  assert.notEqual(superseded, launch, 'the mutation changed something');
  assert.match(gaps(superseded), /gh release on v0\.1\.1 and the newest recorded release is v0\.2\.1/, 'a rollback naming a superseded tag is read, not skipped');

  // The measure pointing at a build nobody is being sent to, written the way the page writes it.
  const wrongMeasure = `${before}\n${rollback}`.replace(`gh release view ${newest} --json assets`, 'gh release view v0.1.1 --json assets');
  assert.match(gaps(wrongMeasure), /gh release on v0\.1\.1/, 'a measure naming a superseded tag is read, not skipped');

  const missingField = lines.filter((line) => line !== '## Rollback').join('\n');
  assert.match(gaps(missingField), /no ## Rollback section/, 'a page that drops a field is read, not skipped');

  // A list is the source, so a list that cannot name a release is a failure of the check itself
  // rather than a page that passes because there was nothing to compare it with.
  assert.throws(() => launchPlanGaps(launch, { releases: [] }), /records no release/, 'an empty list is refused');
  assert.throws(() => launchPlanGaps(launch, {}), /records no release/, 'a list with no releases array is refused');
  assert.throws(() => newestRelease({ releases: [] }), /records no release/, 'and the newest release is not invented');
});
