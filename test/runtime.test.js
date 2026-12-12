import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { RuntimeError, bandOf, readBand, runtimeConfigIn } from '../scripts/runtime.mjs';

/**
 * A directory standing in for an extracted asset. The three services' real configs are not
 * 130 MB of archive, they are one small JSON file each, so the suite writes the file and
 * never downloads anything. Each case gives its own band, which is what proves no band is
 * written down in the module: a hardcoded one would fail on the second case.
 */

/** A directory a test owns, holding the named files; an object is written as JSON. */
function extracted(t, files) {
  const dir = mkdtempSync(join(tmpdir(), 'skipparr-runtime-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  for (const [name, body] of Object.entries(files)) {
    writeFileSync(join(dir, name), typeof body === 'string' ? body : JSON.stringify(body, null, 2), 'utf8');
  }

  return dir;
}

/** A framework-dependent config, the shape a .NET 5+ asset writes. */
function asksFor(...bands) {
  return { runtimeOptions: { tfm: 'net8.0', frameworks: bands, configProperties: {} } };
}

/** A band as the config names it. */
function band(name, version) {
  return { name, version };
}

test('the band is read from the config the asset carries', (t) => {
  const dir = extracted(t, {
    'Radarr.runtimeconfig.json': asksFor(band('Microsoft.NETCore.App', '8.0.0')),
  });

  assert.deepEqual(readBand(dir), { name: 'Microsoft.NETCore.App', version: '8.0.0' });
});

test('all three services are read, and the band is not written down in the source', (t) => {
  const bands = {
    radarr: band('Microsoft.NETCore.App', '8.0.0'),
    sonarr: band('Microsoft.NETCore.App', '8.0.11'),
    prowlarr: band('Microsoft.WindowsDesktop.App', '9.0.0'),
  };

  for (const [service, wanted] of Object.entries(bands)) {
    const dir = extracted(t, {
      [`${service}.runtimeconfig.json`]: asksFor(wanted),
    });

    assert.deepEqual(readBand(dir), wanted, `${service} reports the band its own config names`);
  }
});

test('a self-contained asset asks for no band, because it carries one', (t) => {
  const dir = extracted(t, {
    'Sonarr.runtimeconfig.json': {
      runtimeOptions: {
        tfm: 'net8.0',
        includedFrameworks: [band('Microsoft.NETCore.App', '8.0.11')],
        configProperties: {},
      },
    },
  });

  assert.equal(readBand(dir), null);
  assert.equal(runtimeConfigIn(dir), join(dir, 'Sonarr.runtimeconfig.json'));
});

test('an asset with no config at all asks for no band', (t) => {
  const dir = extracted(t, { 'Prowlarr.exe': 'not really an executable' });

  assert.equal(runtimeConfigIn(dir), null);
  assert.equal(readBand(dir), null);
});

test('the older single-framework shape is read too', (t) => {
  const dir = extracted(t, {
    'Radarr.runtimeconfig.json': {
      runtimeOptions: { framework: band('Microsoft.NETCore.App', '3.1.0') },
    },
  });

  assert.deepEqual(readBand(dir), { name: 'Microsoft.NETCore.App', version: '3.1.0' });
});

test('two configs in one directory are refused, because the band would be a guess', (t) => {
  const dir = extracted(t, {
    'Radarr.runtimeconfig.json': asksFor(band('Microsoft.NETCore.App', '8.0.0')),
    'Host.runtimeconfig.json': asksFor(band('Microsoft.WindowsDesktop.App', '9.0.0')),
  });

  assert.throws(
    () => readBand(dir),
    (error) => {
      assert.ok(error instanceof RuntimeError);
      assert.match(error.message, /^runtimeconfig holds 2 configs \(Host\.runtimeconfig\.json, Radarr\.runtimeconfig\.json\)/);
      return true;
    },
  );
});

test('a config that is not JSON is refused, named by its file', (t) => {
  const dir = extracted(t, { 'Radarr.runtimeconfig.json': '{ "runtimeOptions": ' });

  assert.throws(
    () => readBand(dir),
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

test('a directory that is not there is a refusal, not a crash', () => {
  assert.throws(
    () => readBand(join(tmpdir(), 'skipparr-runtime-not-here')),
    (error) => {
      assert.ok(error instanceof RuntimeError);
      assert.match(error.message, /cannot be read \(ENOENT\)/);
      return true;
    },
  );
});
