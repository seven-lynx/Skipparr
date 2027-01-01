import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

/**
 * The release docs' signing and installer rules, checked against the tracked user guide.
 *
 * The rules live in prose a person reads before changing the build or the installer path; the
 * suite names each one so a rewrite that drops a rule is red rather than a quiet omission.
 *
 * Every file here is tracked, because CI runs in a fresh checkout and a test that reads a file the
 * repository does not carry is red for everyone. `docs/plan.md` is local-only, so the one claim that
 * lives there alone - the open-items block - is read only when the file is present.
 */

const DOCS = readFileSync(new URL('../docs/user-guide.md', import.meta.url), 'utf8');
const UPDATER = readFileSync(new URL('../app/updater.mjs', import.meta.url), 'utf8');
const README = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
const BRIEF = readFileSync(new URL('../PLAN.md', import.meta.url), 'utf8');

const PLAN_URL = new URL('../docs/plan.md', import.meta.url);
const planAbsent = existsSync(PLAN_URL)
  ? false
  : 'docs/plan.md is local-only and is not present in this checkout';

test('the release docs name every signing and installer rule', () => {
  assert.match(DOCS, /Stay on NSIS/);
  assert.match(DOCS, /only Windows target electron-updater supports/);
  assert.match(DOCS, /No code signing/);
  assert.match(DOCS, /until the repository has enough\s+GitHub stars for a SignPath approval/);
  assert.match(DOCS, /Windows installers are unsigned/);
  assert.match(DOCS, /no certificate or\s+signing job is used/);
  assert.match(DOCS, /sign before `latest\.yml`/);
  assert.match(DOCS, /Set `publisherName` explicitly/);
  assert.match(DOCS, /win\.signtoolOptions\.publisherName/);
  assert.match(DOCS, /refuses an NSIS update whose Authenticode\s+signer does not match/);
  assert.match(DOCS, /SHA-256 with an RFC 3161 timestamp/);
  assert.match(DOCS, /rfc3161TimeStampServer/);
  assert.match(DOCS, /beta` users\s+also receive stable/);
  assert.match(DOCS, /allowDowngrade/);
  assert.match(DOCS, /Stop the servants before `quitAndInstall`/);
  assert.match(DOCS, /stops all three services first and refuses\s+to call `updater\.quitAndInstall\(\)`/);
});

test('the installer path lives in the updater module and waits for every stop', () => {
  assert.match(UPDATER, /export async function installUpdate/);
  assert.match(UPDATER, /Promise\.allSettled/);
  assert.match(UPDATER, /updater\.quitAndInstall\(\)/);
});

/**
 * Signing is settled, not pending: the owner ruled on 2026-12-31 that the build ships unsigned
 * until the repository earns a SignPath approval. A page that lists the certificate as an open
 * question again is a decision silently un-made, so this test reads the tracked pages - the brief
 * and the README - rather than trusting prose, and the local plan when a clone has it.
 */
test('the plan settles the certificate instead of holding it open', () => {
  assert.match(
    BRIEF,
    /until the repository has enough GitHub stars for a SignPath approval - reason: the\s+owner's ruling of 2026-12-31/,
    'the brief carries the condition and the day the owner ruled',
  );
  assert.doesNotMatch(
    BRIEF,
    /\*\*Open: code signing|code signing.*owner to settle/iu,
    'the brief does not list signing as an open question again',
  );
  assert.match(
    README,
    /until the repository has enough GitHub stars for a SignPath approval \(owner ruling, 2026-12-31\)/,
    'and the README names the same ruling a downloader reads',
  );
});

/**
 * The plan's own open-items queue is the part of the ruling that lives in one file, and that file is
 * local to a clone. The queue holding no live certificate item is still worth proving where the plan
 * exists; where it does not, the case says so rather than failing a checkout that never had it.
 */
test('the plan\'s open-items queue holds no live certificate item', { skip: planAbsent }, () => {
  const PLAN = readFileSync(PLAN_URL, 'utf8');

  assert.match(
    PLAN,
    /Settled 2026-12-31: every signing option priced was exorbitantly expensive/,
    'the ruling carries its date and its reason',
  );
  assert.doesNotMatch(
    PLAN,
    /the register's one open question and the owner's to settle/,
    'and the certificate is no longer the register\'s open question',
  );
  assert.doesNotMatch(PLAN, /\*\*Open: code signing for the first release\.\*\*/, 'nor a risk row still open');
  const block = /<!-- open-items -->([\s\S]*?)<!-- \/open-items -->/.exec(PLAN);
  assert.ok(block, 'the open-items block is still in the plan');
  assert.doesNotMatch(block[1], /^- (?!wontfix:).*code-signing/imu, 'and the queue holds no live certificate item');
});

/**
 * The build is unsigned for one reason, and three pages said three things about it: the README
 * and the guide reported a SignPath application "rejected on 2026-12-22" while the plan and the
 * owner's ruling of 2026-12-31 name the condition that ends it - enough GitHub stars for a
 * SignPath approval. A rejection reads as a verdict, and a reader who takes it as one has no
 * reason to expect the build ever to be signed. So the two pages a person opens say the
 * condition, and say the same sentence the plan does.
 */
test('the README and the guide give the signing condition the plan gives', () => {
  const condition = /until the repository has enough GitHub stars for a\s+SignPath approval/;

  assert.match(BRIEF, condition, 'the brief names the condition');
  assert.match(README, condition, 'the README names the same condition a reader can act on');
  assert.match(DOCS, condition, 'the guide names it too');
  for (const [name, text] of [
    ['README.md', README],
    ['docs/user-guide.md', DOCS],
  ]) {
    assert.doesNotMatch(text, /was rejected on 2026-12-22/, `${name} still calls the application a rejection`);
    assert.match(text, /More info/, `${name} still tells the person at the SmartScreen warning what to click`);
  }
});
