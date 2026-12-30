import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  FEED,
  NOTICES,
  PUBLISHER_NAME,
  PackageError,
  TIMESTAMP_SERVER,
  artifactsFor,
  buildArtifacts,
  builderConfig,
  electronBuilder,
  installedElectron,
} from '../scripts/package.mjs';
import { FEED as APP_FEED } from '../app/updater.mjs';
import { SERVICES } from '../scripts/upstream.mjs';

/**
 * The two artefacts, from a tree this file wrote rather than assembled.
 *
 * `assemble` has its own suite; this one is about what happens after it, so the tree here is
 * the shape `assemble` leaves behind - a shell, a vendor tree, the notices, the shell's
 * `package.json` and `manifest.json`. The builder is always injected, so no case downloads an
 * NSIS, opens a window or reaches the network; the one case that touches the real CLI path only
 * proves the refusal a checkout without the dependency gets.
 */

/** A directory under the OS temp that the test deletes when it ends. */
function scratch(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), `skipparr-artefacts-${prefix}-`));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** The record an assembled tree carries, in the shape `assemble` writes it. */
function record(version = '0.0.0') {
  const apps = {};
  for (const service of SERVICES) apps[service] = { version: '1.0.0.0', band: null };

  return {
    name: 'skipparr',
    version,
    pin: '2026-12-11',
    parts: ['app', 'package.json', 'vendor', 'licenses', NOTICES],
    apps,
  };
}

/** A tree on disk, as the assembler would have left it. */
function tree(t, { manifest = record(), packageVersion = manifest.version } = {}) {
  const dir = scratch(t, 'tree');

  mkdirSync(join(dir, 'app'), { recursive: true });
  writeFileSync(join(dir, 'app', 'main.mjs'), 'export {};\n');
  mkdirSync(join(dir, 'vendor', 'radarr'), { recursive: true });
  writeFileSync(join(dir, 'vendor', 'radarr', 'Radarr.exe'), 'x');
  writeFileSync(join(dir, NOTICES), '# notices\n');
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify({ name: 'skipparr', version: packageVersion, main: 'app/main.mjs' })}\n`);
  writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  return { dir, manifest };
}

/** A builder that records what it was handed and writes every file the config's names promise. */
function recorder() {
  const calls = [];

  return {
    calls,
    builder: async ({ appDir, config }) => {
      calls.push({ appDir, config });
      mkdirSync(config.directories.output, { recursive: true });
      for (const ext of ['exe', 'zip']) {
        writeFileSync(join(config.directories.output, config.win.artifactName.replace('${ext}', ext)), 'artefact');
      }
      writeFileSync(join(config.directories.output, FEED), 'version: 0.0.0\n');
      mkdirSync(join(config.directories.output, 'win-unpacked'), { recursive: true });
      writeFileSync(join(config.directories.output, 'win-unpacked', 'Skipparr.exe'), 'application');
    },
  };
}

test('both artefact names carry the one version the manifest holds', () => {
  const names = artifactsFor(record('1.2.3'));

  assert.equal(names.installer, 'Skipparr-1.2.3-win-x64.exe');
  assert.equal(names.portable, 'Skipparr-1.2.3-win-x64.zip');
  assert.equal(names.artifactName, 'Skipparr-1.2.3-win-x64.${ext}', 'one pattern, two extensions');
  assert.throws(() => artifactsFor({}), /manifest\.json names no usable version/);
});

test('the artefact build hands the builder the electron this checkout installed', async (t) => {
  const { dir, manifest } = tree(t);
  const { calls, builder } = recorder();
  const electronDist = join(scratch(t, 'checkout'), 'node_modules', 'electron', 'dist');

  await buildArtifacts(manifest, { tree: dir, out: scratch(t, 'out'), electronDist, builder });

  assert.equal(calls[0].config.electronDist, electronDist, 'the browser npm ci put on disk, not a download');
  assert.equal(calls[0].config.npmRebuild, false, 'a tree with no dependency is not a tree to install into');
});

test('a checkout with no electron installed hands the builder no path to one', (t) => {
  const empty = scratch(t, 'checkout');

  assert.equal(installedElectron(empty), null, 'no dist is a complete answer, not a path that points nowhere');
  assert.equal(
    Object.hasOwn(builderConfig(record(), { tree: 'the-tree', out: 'the-out' }).config, 'electronDist'),
    false,
    'so the builder is left to its own resolution rather than handed a directory that is not there',
  );

  const dist = join(empty, 'node_modules', 'electron', 'dist');
  mkdirSync(dist, { recursive: true });
  assert.equal(installedElectron(empty), dist);
});

test("one builder call produces the installer and the zip from the tree's own manifest", async (t) => {
  const { dir, manifest } = tree(t);
  const out = scratch(t, 'out');
  const { calls, builder } = recorder();

  const built = await buildArtifacts(manifest, { tree: dir, out, builder });

  assert.equal(calls.length, 1, 'one command, one builder call, two formats');
  assert.equal(calls[0].appDir, dir, 'the tree that was assembled, not the checkout');
  assert.deepEqual(calls[0].config.win.target, [
    { target: 'nsis', arch: ['x64'] },
    { target: 'zip', arch: ['x64'] },
  ]);
  assert.equal(calls[0].config.directories.output, out);
  assert.equal(calls[0].config.win.artifactName, `Skipparr-${manifest.version}-win-x64.\${ext}`);
  assert.equal(built.installer, join(out, `Skipparr-${manifest.version}-win-x64.exe`));
  assert.equal(built.portable, join(out, `Skipparr-${manifest.version}-win-x64.zip`));
  assert.equal(built.exe, join(out, 'win-unpacked', 'Skipparr.exe'), 'the executable the release gate starts');
  assert.ok(existsSync(built.installer) && existsSync(built.portable) && existsSync(built.exe));
});

test('the parts travel beside the shell, so a service binary is never packed into the app', (t) => {
  const { dir, manifest } = tree(t);
  const config = builderConfig(manifest, { tree: dir, out: scratch(t, 'out') }).config;

  assert.deepEqual(config.files, ['app/**/*', 'package.json']);
  assert.deepEqual(config.extraResources, [
    { from: 'vendor', to: 'vendor' },
    { from: 'licenses', to: 'licenses' },
    { from: NOTICES, to: NOTICES },
    { from: 'manifest.json', to: 'manifest.json' },
  ]);
  assert.equal(config.productName, 'Skipparr');
  assert.equal(config.nsis.perMachine, false, 'per-user, which is the plan\'s default until decided');
});

test('the build stays on NSIS and pins publisher, SHA-256 and an RFC 3161 timestamp', () => {
  const config = builderConfig(record(), { tree: 'the-tree', out: 'the-out' }).config;

  assert.deepEqual(config.win.target, [
    { target: 'nsis', arch: ['x64'] },
    { target: 'zip', arch: ['x64'] },
  ], 'NSIS is the only auto-updatable Windows target; the zip stays the manual artefact');
  assert.equal(config.win.signtoolOptions.publisherName, PUBLISHER_NAME, 'publisherName is explicit');
  assert.equal(config.publish[0].publisherName, undefined, 'and never in publish, where electron-builder 26 types it array|null');
  assert.deepEqual(config.win.signtoolOptions.signingHashAlgorithms, ['sha256'], 'SHA-256, not SHA-1');
  assert.equal(config.win.signtoolOptions.rfc3161TimeStampServer, TIMESTAMP_SERVER);
  assert.equal(config.win.verifyUpdateCodeSignature, true, 'electron-updater checks the pinned signer');
});

test('a tree that carries a runtime carries it into the installed build', (t) => {
  const manifest = { ...record(), parts: [...record().parts, 'runtime'] };
  const { dir } = tree(t, { manifest });
  const config = builderConfig(manifest, { tree: dir, out: scratch(t, 'out') }).config;

  assert.deepEqual(config.extraResources.at(-1), { from: 'runtime', to: 'runtime' });
});

test('a tree whose manifest is not the one handed over is refused before anything is built', async (t) => {
  const { dir } = tree(t, { manifest: record('9.9.9') });
  const { calls, builder } = recorder();

  await assert.rejects(
    buildArtifacts(record('0.0.0'), { tree: dir, out: scratch(t, 'out'), builder }),
    /manifest\.json is not the manifest this call was given/,
  );
  assert.equal(calls.length, 0, 'the builder never ran');
});

test('a shell whose package.json names another version is refused', async (t) => {
  const manifest = record('0.0.0');
  const { dir } = tree(t, { manifest, packageVersion: '9.9.9' });
  const { calls, builder } = recorder();

  await assert.rejects(
    buildArtifacts(manifest, { tree: dir, out: scratch(t, 'out'), builder }),
    /package\.json names 9\.9\.9, not the manifest's 0\.0\.0/,
  );
  assert.equal(calls.length, 0);
});

test('a tree that was never assembled is refused, so there is no second assembly path', async (t) => {
  const dir = scratch(t, 'tree');
  mkdirSync(join(dir, 'app'), { recursive: true });
  const { calls, builder } = recorder();

  await assert.rejects(
    buildArtifacts(record(), { tree: dir, out: scratch(t, 'out'), builder }),
    /manifest\.json is not there/,
  );
  assert.equal(calls.length, 0);
});

test('artefacts without the feed are a build nobody could update from', async (t) => {
  const { dir, manifest } = tree(t);
  const out = scratch(t, 'out');
  const builder = async ({ config }) => {
    mkdirSync(config.directories.output, { recursive: true });
    for (const ext of ['exe', 'zip']) {
      writeFileSync(join(config.directories.output, config.win.artifactName.replace('${ext}', ext)), 'artefact');
    }
  };

  await assert.rejects(
    buildArtifacts(manifest, { tree: dir, out, builder }),
    /artefact latest\.yml was not produced, so the build made half a release/,
  );
});

test('the feed the builder writes is the feed the app reads', () => {
  const config = builderConfig(record(), { tree: 'the-tree', out: 'the-out' }).config;
  const [provider] = config.publish;

  assert.equal(provider.provider, 'github', 'named rather than inferred, so a token is not what decides it');
  assert.equal(
    `https://github.com/${provider.owner}/${provider.repo}/releases/latest/download/${FEED}`,
    APP_FEED,
    'the builder and app/updater.mjs name one feed, or an installed build reads a release nobody wrote',
  );
});

test('a builder that produced only the installer is half a release, and refused', async (t) => {
  const { dir, manifest } = tree(t);
  const out = scratch(t, 'out');
  const builder = async ({ config }) => {
    mkdirSync(config.directories.output, { recursive: true });
    writeFileSync(join(config.directories.output, config.win.artifactName.replace('${ext}', 'exe')), 'artefact');
  };

  await assert.rejects(
    buildArtifacts(manifest, { tree: dir, out, builder }),
    /artefact Skipparr-0\.0\.0-win-x64\.zip was not produced, so the build made half a release/,
  );
});

test('a build with no unpacked application is refused, because nothing could start it', async (t) => {
  const { dir, manifest } = tree(t);
  const out = scratch(t, 'out');
  const builder = async ({ config }) => {
    mkdirSync(config.directories.output, { recursive: true });
    for (const ext of ['exe', 'zip']) {
      writeFileSync(join(config.directories.output, config.win.artifactName.replace('${ext}', ext)), 'artefact');
    }
    writeFileSync(join(config.directories.output, FEED), 'version: 0.0.0\n');
  };

  await assert.rejects(
    buildArtifacts(manifest, { tree: dir, out, builder }),
    /artefact win-unpacked.Skipparr\.exe was not produced, so the build made half a release \(exe\)/,
  );
});

test('a builder that is not installed says so instead of running', async (t) => {
  const build = electronBuilder({ root: scratch(t, 'checkout') });

  await assert.rejects(build({ appDir: scratch(t, 'tree'), config: {} }), (error) => {
    assert.ok(error instanceof PackageError);
    assert.match(error.message, /^electron-builder is not at .*run npm install$/);
    return true;
  });
});

test('a builder that exits non-zero is refused with the tail it printed', async (t) => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const wanted = { productName: 'Skipparr', directories: { output: 'out' } };

  const run = (program, args) => {
    assert.equal(program, process.execPath, 'the CLI runs on the Node that started the build');
    assert.deepEqual(args.slice(1, 5), ['--win', '--x64', '--publish', 'never'], 'the builder is told not to publish');
    assert.deepEqual(JSON.parse(readFileSync(args[6], 'utf8')), wanted, 'the config travels as a file');

    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    setImmediate(() => {
      child.stderr.emit('data', 'error: cannot make an installer\n');
      child.emit('close', 1);
    });
    return child;
  };

  const build = electronBuilder({ root, run });

  await assert.rejects(
    build({ appDir: 'the-tree', config: wanted }),
    /electron-builder exited 1 \(error: cannot make an installer\)/,
  );
});

test('a builder that refused hands the whole log to the run, not only the tail', async () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const wanted = { productName: 'Skipparr', directories: { output: 'out' } };
  const said = [];
  const onStdout = '  packaging  platform=win32 arch=x64\n  at executeFinally (promise.ts:12:14)\n';
  const onStderr = 'Error: cannot download electron\n    at Packager.build (packager.ts:459:31)\n';

  const run = (program, args) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    setImmediate(() => {
      child.stdout.emit('data', onStdout);
      child.stderr.emit('data', onStderr);
      child.emit('close', 1);
    });
    return child;
  };

  let caught;
  await assert.rejects(
    electronBuilder({ root, run, log: (text) => said.push(text) })({ appDir: 'the-tree', config: wanted }),
    (error) => {
      caught = error;
      return error instanceof PackageError;
    },
  );

  assert.deepEqual(said, [onStdout, onStderr], 'both streams, in full, where the run can read them');
  assert.match(caught.message, /^electron-builder exited 1 \(/, 'and the refusal still carries its tail');
});

test('a stack trace on stderr cannot push the message out of the refusal', async () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const wanted = { productName: 'Skipparr', directories: { output: 'out' } };

  const run = (program, args) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    setImmediate(() => {
      // Run 50704705178's shape: the message on stdout, four frames on stderr, and a refusal that
      // read the frames instead of the sentence.
      child.stdout.emit('data', '  packaging  platform=win32 arch=x64\n  failed  status=403 cannot download electron\n');
      child.stderr.emit(
        'data',
        'Error: cannot download electron\n    at executeFinally (promise.ts:12:14)\n    at Packager.build (packager.ts:459:31)\n    at executeFinally (promise.ts:12:14)\n',
      );
      child.emit('close', 1);
    });
    return child;
  };

  await assert.rejects(electronBuilder({ root, run })({ appDir: 'the-tree', config: wanted }), (error) => {
    assert.ok(error instanceof PackageError);
    assert.match(error.message, /failed {2}status=403 cannot download electron/, 'the line the builder wrote on stdout');
    assert.match(error.message, /Error: cannot download electron/, 'and the headline of the trace');
    assert.doesNotMatch(error.message, /promise\.ts/, 'a frame is not a reason');
    return true;
  });
});

test('a builder that says why on stdout is refused with that line, not with nothing', async (t) => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const wanted = { productName: 'Skipparr', directories: { output: 'out' } };

  const run = (program, args) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    setImmediate(() => {
      // electron-builder's logger is a `Logger` over `process.stdout`, so this is the stream the
      // reason arrives on - and the one the first red run of the release pipeline had thrown away.
      child.stdout.emit('data', '  packaging  platform=win32 arch=x64\n');
      child.stdout.emit('data', '  cannot download electron  status=403\n');
      child.emit('close', 1);
    });
    return child;
  };

  const build = electronBuilder({ root, run });

  await assert.rejects(build({ appDir: 'the-tree', config: wanted }), (error) => {
    assert.ok(error instanceof PackageError);
    assert.match(error.message, /electron-builder exited 1 \(.*cannot download electron {2}status=403\)$/);
    return true;
  });
});
