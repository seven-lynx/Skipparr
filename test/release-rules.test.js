import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

/**
 * The release docs' signing and installer rules, checked against the tracked user guide.
 *
 * The rules live in prose a person reads before changing the build or the installer path; the
 * suite names each one so a rewrite that drops a rule is red rather than a quiet omission.
 */

const DOCS = readFileSync(new URL('../docs/user-guide.md', import.meta.url), 'utf8');
const UPDATER = readFileSync(new URL('../app/updater.mjs', import.meta.url), 'utf8');

test('the release docs name every signing and installer rule', () => {
  assert.match(DOCS, /Stay on NSIS/);
  assert.match(DOCS, /only Windows target electron-updater supports/);
  assert.match(DOCS, /No code signing/);
  assert.match(DOCS, /SignPath Foundation application was rejected on\s+2026-12-22/);
  assert.match(DOCS, /Windows installers are unsigned/);
  assert.match(DOCS, /no SignPath certificate or\s+signing job is used/);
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
