import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { STATE_FILE, writeState } from '../app/lifecycle.mjs';
import { SettingsError, readUpdateSettings, writeUpdateSettings } from '../app/settings.mjs';

/**
 * The two facts that decide whether Skipparr fetches an executable without being asked.
 *
 * They live in `skipparr.json` beside the wizard's answers and the login fact, so the refusal that
 * matters is the file's: a value that is not `true` or `false` must not become an interpreter's
 * truthiness deciding to download 434 MB. Nothing here writes outside a temp folder.
 */

/** A state root with an optional file already in it. */
function state(t, facts = null) {
  const root = mkdtempSync(join(tmpdir(), 'skipparr-settings-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  if (facts !== null) writeFileSync(join(root, STATE_FILE), JSON.stringify(facts));

  return root;
}

test('a file that never mentioned updates has both settings off', (t) => {
  const root = state(t, { radarrApiKey: '0123456789abcdef0123456789abcdef' });

  assert.deepEqual(readUpdateSettings({ root }), { automatic: false, installOnQuit: false });
});

test('a file that turned the setting on says so, and remembers it across a read', (t) => {
  const root = state(t);

  assert.deepEqual(writeUpdateSettings({ root, automatic: true }), { automatic: true, installOnQuit: false });
  assert.deepEqual(readUpdateSettings({ root }), { automatic: true, installOnQuit: false });

  writeUpdateSettings({ root, installOnQuit: true });
  assert.deepEqual(readUpdateSettings({ root }), { automatic: true, installOnQuit: true });
});

test('the write merges, so the wizard answers and the login fact survive it', (t) => {
  const root = state(t);
  writeState(root, { startAtLogin: true, wizardAnswers: { dataDir: 'C:\\data' } });

  writeUpdateSettings({ root, automatic: true });

  const facts = JSON.parse(readFileSync(join(root, STATE_FILE), 'utf8'));
  assert.equal(facts.startAtLogin, true);
  assert.deepEqual(facts.wizardAnswers, { dataDir: 'C:\\data' });
  assert.equal(facts.updateAutomatic, true);
});

test('a value that is not true or false is a refusal, not a truthy string', (t) => {
  for (const value of ['yes', 1, {}, []]) {
    const root = state(t, { updateAutomatic: value });

    assert.throws(
      () => readUpdateSettings({ root }),
      (error) => {
        assert.ok(error instanceof SettingsError);
        assert.match(error.message, /update setting/);
        assert.match(error.message, /is not true or false/);
        return true;
      },
    );
  }
});

test('writing something that is not a boolean is refused and leaves the file alone', (t) => {
  const root = state(t);
  writeUpdateSettings({ root, automatic: true });
  const before = readFileSync(join(root, STATE_FILE), 'utf8');

  assert.throws(() => writeUpdateSettings({ root, automatic: 'yes' }), SettingsError);
  assert.throws(() => writeUpdateSettings({ root, installOnQuit: 1 }), SettingsError);
  assert.equal(readFileSync(join(root, STATE_FILE), 'utf8'), before);
});

test('install on quit is off whenever automatic is off, because there is nothing to install', (t) => {
  const root = state(t, { updateAutomatic: false, updateInstallOnQuit: true });

  assert.deepEqual(readUpdateSettings({ root }), { automatic: false, installOnQuit: false });
});
