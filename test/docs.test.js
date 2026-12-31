import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
  assert.equal(
    newest[1],
    shell.version,
    `the changelog's newest release is ${newest[1]} and package.json says ${shell.version}: ${shell.version} shipped without a section, or the section names a version this tree never had`,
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
  const escape = (value) => value.replaceAll('.', '\\.');

  assert.match(
    guide,
    new RegExp(`Current version\\.\\*\\* \`${escape(shell.version)}\``),
    `the guide names ${shell.version} as the current version rather than an older one`,
  );
  const released = /Released install path\*\*: `v(\d+\.\d+\.\d+)`/.exec(guide);
  assert.ok(released, 'the guide names the tag a person can download');
  assert.match(
    guide,
    new RegExp(`Skipparr-${escape(released[1])}-win-x64\\.exe`),
    'with the artefact name that release published',
  );
  assert.ok(
    !/Skipparr-\d+\.\d+\.\d+-win-x64\.exe/.test(guide.replaceAll(`Skipparr-${released[1]}-win-x64`, '').replaceAll(`Skipparr-${shell.version}-win-x64`, '')) ||
      released[1] === shell.version,
    'a third version in an artefact name is neither the one this tree builds nor the one published',
  );
});
