import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  RuntimeError,
  bandOf,
  readBand,
  readBandFor,
  runtimeConfigIn,
} from '../scripts/runtime.mjs';

/**
 * The pinned assets' real `runtimeconfig.json` files are the fixtures, recorded from
 * `vendor/<service>/<Service>.runtimeconfig.json` on 2026-12-12. They are small enough to
 * commit and they carry the fact this step exists to read: all three are self-contained, so
 * there is no band to bundle. A framework-dependent config still has to be read, so the cases
 * below build one - and build it beside a service's own config, because the real tree holds
 * four and only one of them belongs to the executable the supervisor starts.
 */

/** A recorded upstream file, read fresh per test: a cached copy would hide an edit mid-run. */
function recorded(name) {
  return readFileSync(new URL(`fixtures/${name}`, import.meta.url), 'utf8');
}

/** A directory a test owns, holding the named files; a string is written verbatim. */
function extracted(t, files) {
  const dir = mkdtempSync(join(tmpdir(), 'skipparr-runtime-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  for (const [name, body] of Object.entries(files)) {
    writeFileSync(join(dir, name), typeof body === 'string' ? body : JSON.stringify(body, null, 2), 'utf8');
  }

  return dir;
}

/** A framework-dependent config, the shape a .NET 5+ asset that needs a band writes. */
function asksFor(...bands) {
  return { runtimeOptions: { tfm: 'net8.0', frameworks: bands, configProperties: {} } };
}

/** A band as a config names it. */
function band(name, version) {
  return { name, version };
}

/** The four configs a pinned archive carries, with the three hosts asking for a real band. */
function hostsBeside(service, own) {
  const hosts = asksFor(band('Microsoft.NETCore.App', '8.0.0'));

  return {
    [`${service}.runtimeconfig.json`]: own,
    [`${service}.Console.runtimeconfig.json`]: hosts,
    'ServiceInstall.runtimeconfig.json': hosts,
    'ServiceUninstall.runtimeconfig.json': hosts,
  };
}

test('the pinned assets are self-contained, so no band is bundled for any of them', (t) => {
  const exes = { radarr: 'Radarr.exe', sonarr: 'Sonarr.exe', prowlarr: 'Prowlarr.exe' };

  for (const [service, exe] of Object.entries(exes)) {
    const dir = extracted(t, hostsBeside(service.replace(/^./, (letter) => letter.toUpperCase()), recorded(`${service}.runtimeconfig.json`)));

    assert.equal(readBand(dir, exe), null, `${service} carries the runtime it needs`);
    assert.equal(runtimeConfigIn(dir, exe), join(dir, `${exe.replace('.exe', '')}.runtimeconfig.json`));
  }
});

test('the band read is the service\'s own config, not its console or installer host\'s', (t) => {
  const dir = extracted(t, hostsBeside('Radarr', recorded('radarr.runtimeconfig.json')));

  assert.equal(readBand(dir, 'Radarr.exe'), null, "the service's own config wins");
  assert.deepEqual(readBand(dir, 'Radarr.Console.exe'), { name: 'Microsoft.NETCore.App', version: '8.0.0' }, 'a host still reads its own');
});

test('a framework-dependent asset asks for a band, and all three read their own answer', (t) => {
  const wanted = {
    radarr: band('Microsoft.NETCore.App', '8.0.0'),
    sonarr: band('Microsoft.NETCore.App', '8.0.11'),
    prowlarr: band('Microsoft.WindowsDesktop.App', '9.0.0'),
  };

  for (const [service, asks] of Object.entries(wanted)) {
    const exe = `${service.replace(/^./, (letter) => letter.toUpperCase())}.exe`;
    const dir = extracted(t, { [`${exe.replace('.exe', '')}.runtimeconfig.json`]: asksFor(asks) });

    assert.deepEqual(readBand(dir, exe), asks, `${service} reports the band its own config names`);
  }
});

test('an asset with no config at all asks for no band', (t) => {
  const dir = extracted(t, { 'Prowlarr.exe': 'not really an executable' });

  assert.equal(runtimeConfigIn(dir, 'Prowlarr.exe'), null);
  assert.equal(readBand(dir, 'Prowlarr.exe'), null);
});

test('an executable with no config beside configs that exist is refused', (t) => {
  const dir = extracted(t, { 'Radarr.runtimeconfig.json': asksFor(band('Microsoft.NETCore.App', '8.0.0')) });

  assert.throws(
    () => readBand(dir, 'Sonarr.exe'),
    (error) => {
      assert.ok(error instanceof RuntimeError);
      assert.match(error.message, /^runtimeconfig holds 1 configs \(Radarr\.runtimeconfig\.json\) and none is Sonarr\.runtimeconfig\.json/);
      return true;
    },
  );
});

test('the older single-framework shape is read too', (t) => {
  const dir = extracted(t, {
    'Radarr.runtimeconfig.json': { runtimeOptions: { framework: band('Microsoft.NETCore.App', '3.1.0') } },
  });

  assert.deepEqual(readBand(dir, 'Radarr.exe'), { name: 'Microsoft.NETCore.App', version: '3.1.0' });
});

test('a config that is not JSON is refused, named by its file', (t) => {
  const dir = extracted(t, { 'Radarr.runtimeconfig.json': '{ "runtimeOptions": ' });

  assert.throws(
    () => readBand(dir, 'Radarr.exe'),
    (error) => {
      assert.ok(error instanceof RuntimeError);
      assert.match(error.message, /^Radarr\.runtimeconfig\.json is not JSON \(/);
      return true;
    },
  );
});

test('a config with no runtimeOptions, or an unnamed framework, is refused', () => {
  assert.throws(() => bandOf({}), /runtimeconfig\.json has no runtimeOptions object/);
  assert.throws(
    () => bandOf({ runtimeOptions: { frameworks: [{ version: '8.0.0' }] } }),
    /runtimeconfig\.json: frameworks\.name is missing/,
  );
  assert.throws(
    () => bandOf({ runtimeOptions: { frameworks: [{ name: 'Microsoft.NETCore.App' }] } }),
    /runtimeconfig\.json: frameworks\.version is not a dotted version/,
  );
});

test('the band is read by the exe path the extractor hands over', (t) => {
  const dir = extracted(t, { 'Sonarr.runtimeconfig.json': asksFor(band('Microsoft.NETCore.App', '8.0.11')) });

  assert.deepEqual(readBandFor(join(dir, 'Sonarr.exe')), { name: 'Microsoft.NETCore.App', version: '8.0.11' });
});

test('a directory that is not there is a refusal, not a crash', () => {
  assert.throws(
    () => readBand(join(tmpdir(), 'skipparr-runtime-not-here'), 'Radarr.exe'),
    (error) => {
      assert.ok(error instanceof RuntimeError);
      assert.match(error.message, /cannot be read \(ENOENT\)/);
      return true;
    },
  );
});
