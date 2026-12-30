import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';
import { NOTICES, PackageError, assemble, renameIntoPlace, runtimeTree } from '../scripts/package.mjs';
import { EXECUTABLES, PinError, SERVICES, readPin } from '../scripts/upstream.mjs';

/**
 * The packaged tree, assembled from a root this file builds.
 *
 * A tree assembled from this checkout's `vendor/` would copy three hundred megabytes and would
 * read whatever happened to be extracted there, so every case below builds its own root under
 * the OS temp - a shell, three vendor trees with an exe, a config and a licence, and a shell
 * `package.json` - and deletes it when the test ends. The pin is the real one, because the
 * manifest's facts have to be the pin's, not a fixture's.
 */

/** A directory under the OS temp that the test deletes when it ends. */
function scratch(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), `skipparr-package-${prefix}-`));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** The real pin, read fresh per test: a cached copy would hide an edit made mid-run. */
function pin() {
  return readPin(new URL('../upstream.json', import.meta.url));
}

/** The licence file each upstream actually ships: two spell it `LICENSE`, Sonarr `LICENSE.md`. */
const LICENCES = { radarr: 'LICENSE', sonarr: 'LICENSE.md', prowlarr: 'LICENSE' };

/** A self-contained config, the shape all three pinned assets carry today. */
const SELF_CONTAINED = {
  runtimeOptions: { includedFrameworks: [{ name: 'Microsoft.NETCore.App', version: '8.0.0' }] },
};

/** The config beside an exe: self-contained unless this test says the asset asks for a band. */
function configFor(asks) {
  return asks === undefined ? SELF_CONTAINED : { runtimeOptions: { frameworks: [asks] } };
}

/** One band, as an asset's config names it. */
function band(name, version) {
  return { name, version };
}

/** A repository root to assemble from: the shell, the shell's manifest, and three vendor trees. */
function source(t, { bands = {} } = {}) {
  const root = scratch(t, 'root');

  mkdirSync(join(root, 'app', 'renderer'), { recursive: true });
  writeFileSync(join(root, 'app', 'main.mjs'), "export const shell = 'skipparr';\n");
  writeFileSync(join(root, 'app', 'renderer', 'index.html'), '<!doctype html>\n');
  writeFileSync(
    join(root, 'package.json'),
    `${JSON.stringify({ name: 'skipparr', version: '0.0.0', main: 'app/main.mjs' }, null, 2)}\n`,
  );

  for (const service of SERVICES) {
    const dir = join(root, 'vendor', service);
    const exe = EXECUTABLES[service];
    mkdirSync(dir, { recursive: true });

    writeFileSync(join(dir, exe), `${service} binary\n`);
    writeFileSync(join(dir, `${basename(exe, '.exe')}.runtimeconfig.json`), `${JSON.stringify(configFor(bands[service]), null, 2)}\n`);
    writeFileSync(join(dir, LICENCES[service]), `${service} licence, unedited\n`);
  }

  return root;
}

test('the assembled tree holds exactly the five parts the manifest names', (t) => {
  const build = scratch(t, 'build');

  const { tree, manifest } = assemble(pin(), { root: source(t), build });

  assert.equal(tree, join(build, 'Skipparr'), 'the tree lands where the build directory expects it');
  assert.deepEqual(
    readdirSync(tree).sort(),
    ['THIRD-PARTY-NOTICES.md', 'app', 'licenses', 'manifest.json', 'package.json', 'vendor'],
    'five parts and their manifest, and nothing else',
  );
  assert.deepEqual(manifest.parts, ['app', 'package.json', 'vendor', 'licenses', NOTICES]);
  assert.equal(
    readFileSync(join(tree, 'app', 'main.mjs'), 'utf8'),
    "export const shell = 'skipparr';\n",
    'the shell is the shell, copied whole',
  );
  assert.ok(existsSync(join(tree, 'vendor', 'radarr', 'Radarr.exe')), 'each service arrives with its exe');
});

test('the manifest on disk is the pin, so a later step reads one record', (t) => {
  const { tree, manifest } = assemble(pin(), { root: source(t), build: scratch(t, 'build') });
  const written = JSON.parse(readFileSync(join(tree, 'manifest.json'), 'utf8'));
  const pinned = pin();

  assert.deepEqual(written, manifest, 'the file and the return value cannot disagree');
  assert.equal(written.pin, pinned.generated);

  for (const service of SERVICES) {
    assert.equal(written.apps[service].version, pinned.apps[service].version);
    assert.equal(written.apps[service].asset, pinned.apps[service].asset);
    assert.equal(written.apps[service].sha256, pinned.apps[service].sha256);
    assert.equal(written.apps[service].commit, pinned.apps[service].commit);
    assert.equal(written.apps[service].exe, `vendor/${service}/${EXECUTABLES[service]}`);
  }
});

test("each licence is upstream's own bytes, not a copy this build wrote", (t) => {
  const root = source(t);
  const { tree, manifest } = assemble(pin(), { root, build: scratch(t, 'build') });

  for (const service of SERVICES) {
    const from = join(root, 'vendor', service, LICENCES[service]);
    const shipped = join(tree, manifest.apps[service].licence);
    const digest = createHash('sha256').update(readFileSync(from)).digest('hex');

    assert.equal(readFileSync(shipped, 'utf8'), readFileSync(from, 'utf8'), `${service}'s licence travels byte for byte`);
    assert.equal(manifest.apps[service].licenceSha256, digest, 'the manifest proves the bytes');
    assert.equal(manifest.apps[service].licence, `licenses/${service}/${LICENCES[service]}`);
  }
});

test('the notices name every repository, version, commit and licence, and claim no affiliation', (t) => {
  const { tree } = assemble(pin(), { root: source(t), build: scratch(t, 'build') });
  const text = readFileSync(join(tree, NOTICES), 'utf8');
  const pinned = pin();

  for (const service of SERVICES) {
    const name = EXECUTABLES[service].replace(/\.exe$/, '');

    assert.match(text, new RegExp(`^## ${name}$`, 'm'), `${name} has its own section`);
    assert.ok(text.includes(`https://github.com/${pinned.apps[service].repo}`), `${service}'s repository is named`);
    assert.ok(text.includes(pinned.apps[service].version), `${service}'s version is named`);
    assert.ok(text.includes(pinned.apps[service].commit), `${service}'s source commit is named`);
    assert.ok(text.includes(`licenses/${service}/${LICENCES[service]}`), `${service}'s licence file is pointed at`);
  }

  assert.match(text, /GPL-3\.0/);
  assert.match(text, /not affiliated with, endorsed by, or supported by/);
});

test('a self-contained pin bundles no runtime at all', (t) => {
  const { tree, manifest } = assemble(pin(), { root: source(t), build: scratch(t, 'build') });

  assert.ok(!existsSync(join(tree, 'runtime')), 'no runtime directory when no asset asked for one');
  assert.ok(!manifest.parts.includes('runtime'));
  for (const service of SERVICES) {
    assert.equal(manifest.apps[service].band, null, `${service} carries the runtime it needs`);
  }
});

test('a band an asset names is bundled, and refused without a directory to take it from', (t) => {
  const asks = band('Microsoft.NETCore.App', '8.0.0');
  const root = source(t, { bands: { radarr: asks } });
  const build = scratch(t, 'build');

  assert.throws(
    () => assemble(pin(), { root, build }),
    (error) => {
      assert.ok(error instanceof PackageError);
      assert.match(error.message, /^runtime Microsoft\.NETCore\.App\/8\.0\.0 is named by an asset and no directory/);
      return true;
    },
  );
  assert.ok(!existsSync(join(build, 'Skipparr')), 'a refusal leaves no tree behind');

  const runtime = scratch(t, 'runtime');
  mkdirSync(join(runtime, 'Microsoft.NETCore.App', '8.0.0'), { recursive: true });
  writeFileSync(join(runtime, 'Microsoft.NETCore.App', '8.0.0', 'coreclr.dll'), 'runtime bytes\n');

  const { tree, manifest } = assemble(pin(), { root, build, runtime: runtimeTree(runtime) });

  assert.ok(manifest.parts.includes('runtime'), 'the tree says it carries a runtime');
  assert.deepEqual(manifest.apps.radarr.band, asks);
  assert.equal(
    readFileSync(join(tree, 'runtime', 'Microsoft.NETCore.App', '8.0.0', 'coreclr.dll'), 'utf8'),
    'runtime bytes\n',
    'the named band lands where the manifest points at it',
  );
});

test('a runtime the assets did not name is refused, not packed beside them', (t) => {
  const runtime = scratch(t, 'runtime');
  mkdirSync(join(runtime, 'Microsoft.WindowsDesktop.App', '9.0.0'), { recursive: true });
  writeFileSync(join(runtime, 'Microsoft.WindowsDesktop.App', '9.0.0', 'Framework.dll'), 'x');

  assert.throws(
    () => assemble(pin(), { root: source(t), build: scratch(t, 'build'), runtime: runtimeTree(runtime) }),
    /runtime Microsoft\.WindowsDesktop\.App\/9\.0\.0 is a runtime the assets did not name/,
  );
});

test('a loose file where a band directory belongs is refused', (t) => {
  const runtime = scratch(t, 'runtime');
  writeFileSync(join(runtime, 'not-a-band.txt'), 'x');

  assert.throws(() => runtimeTree(runtime), /runtime not-a-band\.txt is a file where a band directory was expected/);
});

test('a licence, an executable or the shell missing is a refusal naming the part', (t) => {
  const noLicence = source(t);
  rmSync(join(noLicence, 'vendor', 'sonarr', 'LICENSE.md'));
  assert.throws(
    () => assemble(pin(), { root: noLicence, build: scratch(t, 'build') }),
    /vendor[\\/]sonarr carries no LICENSE file/,
  );

  const noExe = source(t);
  rmSync(join(noExe, 'vendor', 'prowlarr', 'Prowlarr.exe'));
  assert.throws(
    () => assemble(pin(), { root: noExe, build: scratch(t, 'build') }),
    /vendor\/prowlarr\/Prowlarr\.exe is missing/,
  );

  const noShell = source(t);
  rmSync(join(noShell, 'package.json'));
  assert.throws(
    () => assemble(pin(), { root: noShell, build: scratch(t, 'build') }),
    /package\.json is not there/,
  );

  const noApp = source(t);
  rmSync(join(noApp, 'app'), { recursive: true, force: true });
  assert.throws(
    () => assemble(pin(), { root: noApp, build: scratch(t, 'build') }),
    /app is not there/,
  );
});

test('two licence files in one service tree are refused rather than chosen between', (t) => {
  const root = source(t);
  writeFileSync(join(root, 'vendor', 'radarr', 'LICENSE.txt'), 'a second one\n');

  assert.throws(
    () => assemble(pin(), { root, build: scratch(t, 'build') }),
    /vendor[\\/]radarr carries 2 licence files \(LICENSE, LICENSE\.txt\), so which one ships would be a guess/,
  );
});

test('a pin that is short is refused before anything is copied', (t) => {
  const build = scratch(t, 'build');

  assert.throws(
    () => assemble({ generated: '2026-12-11', apps: { radarr: {} } }, { root: source(t), build }),
    (error) => {
      assert.ok(error instanceof PinError);
      assert.match(error.message, /^apps\.sonarr is missing/);
      return true;
    },
  );
  assert.deepEqual(readdirSync(build), [], 'the build directory was never written');
});

test('a rebuild replaces the tree instead of layering onto it', (t) => {
  const root = source(t);
  const build = scratch(t, 'build');
  assemble(pin(), { root, build });
  writeFileSync(join(build, 'Skipparr', 'stale.txt'), 'from an older build\n');

  assemble(pin(), { root, build });

  assert.ok(!existsSync(join(build, 'Skipparr', 'stale.txt')), 'a file from the previous tree is gone');
  assert.ok(!existsSync(join(build, 'Skipparr.staging')), 'no staging directory is left behind');
  assert.deepEqual(readdirSync(build), ['Skipparr']);
});

test('a rename Windows locks for a moment is retried and still lands', () => {
  const waits = [];
  let calls = 0;
  const rename = (from, to) => {
    calls += 1;
    if (calls <= 2) {
      const error = new Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'`);
      error.code = 'EPERM';
      throw error;
    }
  };

  renameIntoPlace('a.staging', 'a', { rename, wait: (ms) => waits.push(ms) });

  assert.equal(calls, 3, 'the third attempt is the one that renamed');
  assert.equal(waits.length, 2, 'and it waited once before each retry');
  assert.ok(waits.every((ms) => ms > 0), 'the wait is a wait, not a spin with no pause');
});

test('a lock that never clears is refused after a bounded number of attempts', () => {
  let calls = 0;
  const rename = () => {
    calls += 1;
    const error = new Error('EPERM: operation not permitted');
    error.code = 'EPERM';
    throw error;
  };

  assert.throws(
    () => renameIntoPlace('a.staging', 'a', { rename, wait: () => {}, attempts: 4 }),
    /EPERM/,
    'the reason Windows gave is the one the caller reads',
  );
  assert.equal(calls, 4, 'and it stops instead of retrying forever');
});

test('a rename that fails for a reason other than a lock is not retried', () => {
  let calls = 0;
  const rename = () => {
    calls += 1;
    const error = new Error('ENOENT: no such file or directory');
    error.code = 'ENOENT';
    throw error;
  };

  assert.throws(() => renameIntoPlace('missing.staging', 'missing', { rename, wait: () => {} }), /ENOENT/);
  assert.equal(calls, 1, 'a path that is not there will not be there on the second look either');
});

test('an assemble whose staging rename is locked twice still produces the tree', (t) => {
  const build = scratch(t, 'build');
  const target = join(build, 'Skipparr');
  let locks = 2;
  const rename = (from, to) => {
    if (locks > 0) {
      locks -= 1;
      const error = new Error('EPERM: operation not permitted');
      error.code = 'EPERM';
      throw error;
    }
    renameSync(from, to);
  };

  const { tree } = assemble(pin(), { root: source(t), build, rename, wait: () => {} });

  assert.equal(tree, target);
  assert.ok(existsSync(join(tree, 'manifest.json')), 'the tree is complete, not a staging directory that never moved');
});
