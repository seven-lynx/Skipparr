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

test("the guide's current version is the version package.json carries, and the release it names", () => {
  const guide = doc('docs/user-guide.md');
  const shell = JSON.parse(doc('package.json'));
  const version = shell.version;

  assert.match(
    guide,
    new RegExp(`Current version\\.\\*\\* \`${version.replaceAll('.', '\\.')}\``),
    `the guide names ${version} as the current version rather than an older one`,
  );
  assert.match(
    guide,
    new RegExp(`Released install path\\*\\*: \`v${version.replaceAll('.', '\\.')}\``),
    'and the install path it points at is that version tag',
  );
  assert.match(
    guide,
    new RegExp(`Skipparr-${version.replaceAll('.', '\\.')}-win-x64\\.exe`),
    'with the artefact name that release published',
  );
});
