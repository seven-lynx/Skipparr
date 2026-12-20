import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { dryRun } from '../scripts/release.mjs';
import { SERVICES, readPin } from '../scripts/upstream.mjs';

/**
 * The dry run: what a release would fetch, build and publish, printed rather than done.
 *
 * The stage functions are not handed in because a dry run has none - it reads the pin and the
 * shell version and produces text. So the proof that it publishes nothing is the filesystem: a
 * checkout this test owns, read before and compared after, and no `build/` directory appearing
 * beside it.
 */

/** The real pin, read fresh per test: a cached copy would hide an edit made mid-run. */
function pin() {
  return readPin(new URL('../upstream.json', import.meta.url));
}

/** A checkout under the OS temp: the real pin and the shell's version, and nothing else. */
function checkout(t) {
  const dir = mkdtempSync(join(tmpdir(), 'skipparr-dry-run-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  writeFileSync(join(dir, 'upstream.json'), `${JSON.stringify(pin(), null, 2)}\n`, 'utf8');
  writeFileSync(
    join(dir, 'package.json'),
    `${JSON.stringify({ name: 'skipparr', version: '0.0.0', private: true }, null, 2)}\n`,
    'utf8',
  );

  return dir;
}

/** Everything the run could have written: the file names at the root and every byte in them. */
function snapshot(root) {
  const names = readdirSync(root).sort();
  const bytes = Object.fromEntries(names.map((name) => [name, readFileSync(join(root, name), 'utf8')]));

  return { names, bytes };
}

/** One moved feed: the sonarr the pin holds, one patch ahead. */
function moved() {
  const from = pin().apps.sonarr;
  const version = '4.0.20.3015';

  return [
    {
      service: 'sonarr',
      from,
      to: { ...from, version, asset: from.asset.replace(from.version, version), sha256: 'b'.repeat(64) },
      fields: ['version', 'asset', 'sha256'],
    },
  ];
}

/** The run, with a fixed clock, so the pin's date is a claim and not today. */
function dry(root) {
  return dryRun({ root, pin: pin(), moved: moved(), clock: () => new Date('2026-12-20T05:00:00Z') });
}

test('a dry run prints the three archives, both artefacts and the notes it would publish', (t) => {
  const root = checkout(t);

  const { version, pin: next, lines } = dry(root);
  const text = lines.join('\n');

  assert.equal(version, '0.0.1', 'the version the release would carry, not the one in the shell');
  for (const service of SERVICES) {
    assert.ok(text.includes(next.apps[service].asset), `${service}'s archive is named`);
  }
  assert.ok(text.includes('Skipparr-0.0.1-win-x64.exe'));
  assert.ok(text.includes('Skipparr-0.0.1-win-x64.zip'));
  assert.match(text, /## Sonarr\n\n- Repository: https:\/\/github\.com\/Sonarr\/Sonarr\n- Version: 4\.0\.20\.3015\n/);
});

test('the feed that moved is marked and the two that did not are not', (t) => {
  const root = checkout(t);
  const { lines } = dry(root);
  const downloads = SERVICES.map((service) => lines.find((line) => line.startsWith(`  ${service.padEnd(9)}`)));

  assert.deepEqual(
    downloads.map((line) => line.endsWith('(moved)')),
    SERVICES.map((service) => service === 'sonarr'),
  );
});

test('a dry run leaves the pin and the shell version byte for byte where it found them', (t) => {
  const root = checkout(t);
  const before = snapshot(root);

  dry(root);

  assert.deepEqual(snapshot(root), before, 'no file was written and no file appeared');
  assert.ok(!before.names.includes('build'), 'the run did not even create the directory a build would land in');
});

test('a dry run with nothing moved refuses instead of printing a release of the same three versions', (t) => {
  const root = checkout(t);

  assert.throws(
    () => dryRun({ root, pin: pin(), moved: [], clock: () => new Date('2026-12-20T05:00:00Z') }),
    /pin would be written with nothing moved/,
  );
});
