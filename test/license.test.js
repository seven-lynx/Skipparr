import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

/**
 * The license, as three files that have to agree with each other.
 *
 * Skipparr redistributes three GPL-3.0 programs unmodified, so the repository itself is
 * GPL-3.0: `LICENSE` carries the text, `package.json` names it, and CI runs the suite on every
 * push. The risk this file covers is drift - a field quietly restored to MIT leaves a
 * repository that says two things about the terms its binaries ship under - so the two are
 * read together, and the workflow is read with them because a license with no gate behind it
 * is a sentence rather than a claim.
 */

/** A file at the repository root, read fresh per test. */
function read(name) {
  return readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
}

test('LICENSE carries the GPL-3.0 text, and the whole of it', () => {
  const text = read('LICENSE');

  assert.match(text, /^ +GNU GENERAL PUBLIC LICENSE$/m, 'the title is the license, unedited');
  assert.match(text, /Version 3, 29 June 2007/);
  assert.match(text, /END OF TERMS AND CONDITIONS/);
  assert.match(text, /How to Apply These Terms to Your New Programs/);
  assert.match(text, /why-not-lgpl\.html/, 'the closing note is there, so the text was not cut short');
  assert.ok(text.length > 30000, `the full text is present (${text.length} characters)`);
});

test('the package says GPL-3.0-only, so the field and LICENSE agree', () => {
  const pkg = JSON.parse(read('package.json'));

  assert.equal(pkg.license, 'GPL-3.0-only', 'the field reads the license LICENSE carries, not MIT');
  assert.equal(pkg.private, true, 'the package is never published to a registry');
});

test('CI runs the suite on every push and pull request', () => {
  const workflow = read('.github/workflows/test.yml');

  assert.match(workflow, /^on:\s*$/m);
  assert.match(workflow, /^ {2}push:\s*$/m);
  assert.match(workflow, /^ {2}pull_request:\s*$/m);
  assert.match(workflow, /runs-on: windows-latest/, 'the product is the Windows x64 build, so the suite runs there');
  assert.match(workflow, /run: npm test/);
});
