import assert from 'node:assert/strict';
import test from 'node:test';
import { ReleaseError, releaseNotes, writtenPin } from '../scripts/release.mjs';
import { PinError, SERVICES, readPin } from '../scripts/upstream.mjs';

/**
 * The notes a release publishes, built from the pin and nothing else.
 *
 * These are the body a person reads on the releases page, and the answer to the source offer the
 * GPL asks for, so the cases that matter are the ones a shorter body would pass: a version or a
 * commit that went missing for one program, a fourth section, and a pin with a service cut out of
 * it. Nothing here reaches the network or writes a file.
 */

/** The real pin, read fresh per test: a cached copy would hide an edit made mid-run. */
function pin() {
  return readPin(new URL('../upstream.json', import.meta.url));
}

test('the notes name three versions, three commits and the licence each program carries', () => {
  const current = pin();
  const notes = releaseNotes({ version: '0.0.1', pin: current });

  assert.match(notes, /^# Skipparr 0\.0\.1$/m, 'the heading is the version being released');

  for (const service of SERVICES) {
    const app = current.apps[service];
    assert.ok(notes.includes(`- Version: ${app.version}`), `${service} names the version it is pinned to`);
    assert.ok(notes.includes(`- Source commit: ${app.commit}`), `${service} names the commit the source offer answers`);
    assert.ok(notes.includes(`- Repository: https://github.com/${app.repo}`), `${service} names its repository`);
    assert.ok(notes.includes(`- Windows archive: ${app.asset}`), `${service} names the archive it ships`);
  }

  assert.equal((notes.match(/- Licence: GPL-3\.0/g) ?? []).length, SERVICES.length, 'one licence line per program');
});

test('the three programs appear in the pin\'s order and no section is a fourth', () => {
  const notes = releaseNotes({ version: '0.0.1', pin: pin() });
  const sections = ['Radarr', 'Sonarr', 'Prowlarr'].map((name) => notes.indexOf(`## ${name}`));

  assert.ok(sections.every((at) => at !== -1), 'every program has its section');
  assert.deepEqual([...sections].sort((a, b) => a - b), sections, 'radarr, then sonarr, then prowlarr');
  assert.equal((notes.match(/^## /gm) ?? []).length, 3, 'three sections, not four');
});

test('the notes answer the source offer and say what this product is not', () => {
  const notes = releaseNotes({ version: '0.0.1', pin: pin() });

  assert.match(notes, /The corresponding source of each program is the commit named above it/);
  assert.match(notes, /Skipparr is not affiliated with, endorsed by, or supported by the Radarr, Sonarr or Prowlarr\s+projects\./);
});

test('a pin missing one service fails the notes rather than publishing a hole', () => {
  const short = pin();
  delete short.apps.sonarr;

  assert.throws(
    () => releaseNotes({ version: '0.0.1', pin: short }),
    (error) => {
      assert.ok(error instanceof PinError, `refused with ${error?.name}: ${error?.message}`);
      assert.match(error.message, /apps\.sonarr is missing/);
      return true;
    },
  );
});

test('the notes are built from the pin being released, not the one it replaced', () => {
  const current = pin();
  const from = current.apps.sonarr;
  const version = '4.0.20.3015';
  const next = writtenPin(
    current,
    [{ service: 'sonarr', from, to: { ...from, version, asset: from.asset.replace(from.version, version), sha256: 'b'.repeat(64) } }],
    { generated: '2026-12-20' },
  );

  const notes = releaseNotes({ version: '0.0.1', pin: next });

  assert.ok(notes.includes(`- Version: ${version}`), 'the version this release pins');
  assert.ok(!notes.includes(`- Version: ${from.version}`), 'not the version it replaced');
});

test('the notes say the build is unsigned, so the warning on first run is predicted', () => {
  const notes = releaseNotes({ version: '0.1.0', pin: pin() });

  assert.match(
    notes,
    /This build is unsigned: neither the installer nor the portable zip carries a code-signing\s+certificate/,
    'the body states what the bytes are',
  );
  assert.match(notes, /Windows may warn on the first run/, 'and what a person will see because of it');
  assert.match(
    notes,
    /ships unsigned until the project earns a SignPath approval/,
    'and the condition the ruling of 2026-12-31 attached to it',
  );
  assert.doesNotMatch(notes, /certificate is a purchase|the certificate is a purchase/i, 'not a purchase still pending');
});

test('a version that is not three dotted numbers is refused before a body is built', () => {
  assert.throws(
    () => releaseNotes({ version: '0.0', pin: pin() }),
    (error) => {
      assert.ok(error instanceof ReleaseError, `refused with ${error?.name}: ${error?.message}`);
      assert.match(error.message, /version is not three dotted numbers \(0\.0\)/);
      return true;
    },
  );
});
