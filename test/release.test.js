import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { FetchError } from '../scripts/fetch.mjs';
import {
  ReleaseError,
  bumpVersion,
  dryRun,
  gitCommit,
  keptPin,
  movedChangelog,
  namedVersion,
  packagedGate,
  readOrNull,
  releaseNotes,
  releasedList,
  runRelease,
  writtenPin,
} from '../scripts/release.mjs';
import { PackageError, NOTICES } from '../scripts/package.mjs';
import { noticesText } from '../scripts/notices.mjs';
import { SERVICES, readPin } from '../scripts/upstream.mjs';

/**
 * The order, driven by a checkout and six fakes.
 *
 * The real run downloads 300 MB, spawns electron-builder, starts three services, commits and
 * publishes. This file does none of that: each stage is a function handed in, and what is left to
 * prove is the pipeline's own judgement - that the stages run in one order, that the version is
 * written before the tree so the artefact names carry it, and that a refusal anywhere above the
 * commit puts the pin and the shell version back exactly as they were.
 */

/** The real pin, read fresh per test: a cached copy would hide an edit made mid-run. */
function pin() {
  return readPin(new URL('../upstream.json', import.meta.url));
}

/** A checkout under the OS temp: the real pin and a shell version in a directory this test owns. */
function checkout(t) {
  const dir = mkdtempSync(join(tmpdir(), 'skipparr-release-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  writeFileSync(join(dir, 'upstream.json'), `${JSON.stringify(pin(), null, 2)}\n`, 'utf8');
  writeFileSync(
    join(dir, 'package.json'),
    `${JSON.stringify({ name: 'skipparr', version: '0.0.0', private: true }, null, 2)}\n`,
    'utf8',
  );
  // The release list a publish records itself in. A checkout without one is a refusal, not a
  // release that quietly drops the file - `test/docs.test.js` reads this list back.
  mkdirSync(join(dir, 'docs'), { recursive: true });
  writeFileSync(
    join(dir, 'docs', 'releases.json'),
    `${JSON.stringify(
      {
        note: 'the releases a person can download',
        releases: [{ tag: 'v0.0.0', published: '2026-12-01', latest: true }],
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  return dir;
}

/** One moved feed: the sonarr the pin holds, one patch ahead, as `watchFeeds` would report it. */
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

/**
 * The six stages, recorded in the order they were called, plus the two files a test can compare
 * before and after. `gateOk: false` is a gate that names one service, `refuse` is the stage
 * that throws instead of answering, and `error` is what it throws.
 */
function harness(
  t,
  {
    gateOk = true,
    gateBuiltCode = 0,
    refuse = null,
    movement = null,
    version = null,
    exists = null,
    error = null,
    digest = () => 'a'.repeat(64),
  } = {},
) {
  const root = checkout(t);
  const order = [];
  const handed = {};

  function failing(where) {
    if (refuse === where) throw error ?? new FetchError('radarr', 'sha256 disagreed with the pin');
  }

  const collaborators = {
    install: async (nextPin, options) => {
      order.push('install');
      handed.install = { pin: nextPin, options };
      failing('install');
      return [];
    },
    assembleTree: async (nextPin, options) => {
      order.push('assemble');
      const shell = JSON.parse(readFileSync(join(options.root, 'package.json'), 'utf8'));
      handed.assemble = { pin: nextPin, shell, options };
      failing('assemble');
      return { tree: join(options.build, 'Skipparr'), manifest: { version: shell.version, apps: nextPin.apps, parts: ['vendor'] } };
    },
    gate: async (options) => {
      order.push('gate');
      handed.gate = options;
      failing('gate');
      const rows = SERVICES.map((service) => {
        const pinned = pin().apps[service].version;
        const passed = gateOk || service !== 'sonarr';
        return { service, pinned, version: passed ? pinned : '4.0.19.3000', ok: passed, problem: null };
      });
      return { rows, ok: rows.every((row) => row.ok) };
    },
    build: async (manifest, options) => {
      order.push('build');
      handed.build = { manifest, options };
      failing('build');
      const base = join(options.out, `Skipparr-${manifest.version}-win-x64`);
      return {
        installer: `${base}.exe`,
        portable: `${base}.zip`,
        feed: join(options.out, 'latest.yml'),
        exe: join(options.out, 'win-unpacked', 'Skipparr.exe'),
        manifest,
      };
    },
    gateBuilt: async (options) => {
      order.push('gate-built');
      handed.gateBuilt = options;
      failing('gate-built');

      return gateBuiltCode === 0
        ? { code: 0, stdout: 'selftest ok - 3 services, versions equal the pin\n', stderr: '' }
        : { code: gateBuiltCode, stdout: 'sonarr   no answer   does not match\n', stderr: 'selftest failed: sonarr\n' };
    },
    commit: async (options) => {
      order.push('commit');
      handed.commit = options;
      return 'f'.repeat(40);
    },
    publish: async (options) => {
      order.push('publish');
      handed.publish = options;
      return 'https://example.invalid/releases/v0.0.1';
    },
  };

  async function run() {
    return runRelease({
      root,
      pin: pin(),
      moved: movement ?? moved(),
      version,
      exists,
      clock: () => new Date('2026-12-20T05:00:00Z'),
      digest,
      ...collaborators,
    });
  }

  return { root, order, handed, run };
}

test('a green run goes install, assemble, gate, build, gate the application, commit, publish', async (t) => {
  const h = harness(t);

  const result = await h.run();

  assert.deepEqual(h.order, ['install', 'assemble', 'gate', 'build', 'gate-built', 'commit', 'publish']);
  assert.equal(result.version, '0.0.1');
  assert.equal(result.sha, 'f'.repeat(40));
  assert.equal(result.pin.apps.sonarr.version, '4.0.20.3015');
});

test('the gate starts the executable the build produced, on a directory of its own', async (t) => {
  const h = harness(t);

  await h.run();

  assert.equal(
    h.handed.gateBuilt.exe,
    join(h.root, 'build', 'artifacts', 'win-unpacked', 'Skipparr.exe'),
    'the unpacked application, not the installer that wraps it',
  );
  assert.ok(h.handed.gateBuilt.data !== h.handed.build.options.out, 'and a data directory that is not the artefacts');
});

test('a packaged gate that exits non-zero is refused with its own line, and the pin is put back', async (t) => {
  const h = harness(t, { gateBuiltCode: 1 });
  const pinBefore = readFileSync(join(h.root, 'upstream.json'));
  const shellBefore = readFileSync(join(h.root, 'package.json'));

  await assert.rejects(h.run(), (error) => {
    assert.ok(error instanceof ReleaseError, `refused with ${error?.name}: ${error?.message}`);
    assert.match(error.message, /^gate .*Skipparr\.exe exited 1 \(selftest failed: sonarr\)$/);
    return true;
  });

  assert.deepEqual(readFileSync(join(h.root, 'upstream.json')), pinBefore, 'the pin is byte for byte the one it started with');
  assert.deepEqual(readFileSync(join(h.root, 'package.json')), shellBefore, 'and so is the shell version');
  assert.ok(!h.order.includes('commit'), 'an application that will not start is never published');
});

test('the version is written before the tree, so both artefact names carry it', async (t) => {
  const h = harness(t);

  await h.run();

  assert.equal(h.handed.assemble.shell.version, '0.0.1', 'the tree was assembled under the version being released');
  assert.deepEqual(h.handed.publish.files, [
    join(h.root, 'build', 'artifacts', 'Skipparr-0.0.1-win-x64.exe'),
    join(h.root, 'build', 'artifacts', 'Skipparr-0.0.1-win-x64.zip'),
    join(h.root, 'build', 'artifacts', 'latest.yml'),
  ], 'both artefacts and the feed an installed build reads');
});

test('the pin is written, the shell version bumped, and the release named at the commit it made', async (t) => {
  const h = harness(t);

  await h.run();

  const written = readPin(join(h.root, 'upstream.json'));
  assert.equal(written.generated, '2026-12-20', 'the day the feeds were read');
  assert.equal(written.apps.sonarr.version, '4.0.20.3015');
  assert.equal(written.apps.sonarr.sha256, 'b'.repeat(64));
  assert.equal(written.apps.radarr.version, pin().apps.radarr.version, 'the two that did not move are untouched');
  assert.equal(JSON.parse(readFileSync(join(h.root, 'package.json'), 'utf8')).version, '0.0.1');

  assert.deepEqual(
    h.handed.commit.files,
    ['upstream.json', 'package.json', NOTICES, 'docs/releases.json'],
    'one commit carries the pin, the version, the claim that names them and the release they record',
  );
  const named = SERVICES.map((service) => `${service} ${written.apps[service].version}`).join(', ');
  assert.equal(
    h.handed.commit.message,
    `chore(release): pin ${named} and bump to 0.0.1`,
    'the message names the pin the commit carries, so it cannot go stale the way a copied pair of numbers would',
  );

  assert.equal(h.handed.publish.tag, 'v0.0.1');
  assert.equal(h.handed.publish.title, 'Skipparr 0.0.1');
  assert.equal(h.handed.publish.target, 'f'.repeat(40), 'the tag names the commit this run made');
  assert.match(
    h.handed.publish.notes,
    /## Sonarr\n\n- Repository: https:\/\/github\.com\/Sonarr\/Sonarr\n- Version: 4\.0\.20\.3015\n/,
    'the notes carry the version being released',
  );
});

test('a failed selftest leaves the pin and the version as they were, and creates no release', async (t) => {
  const h = harness(t, { gateOk: false });
  const pinBefore = readFileSync(join(h.root, 'upstream.json'));
  const shellBefore = readFileSync(join(h.root, 'package.json'));

  await assert.rejects(h.run(), (error) => {
    assert.ok(error instanceof ReleaseError, `refused with ${error?.name}: ${error?.message}`);
    assert.equal(error.message, 'selftest failed for sonarr, so nothing is published');
    return true;
  });

  assert.deepEqual(readFileSync(join(h.root, 'upstream.json')), pinBefore, 'the pin is byte for byte the one it started with');
  assert.deepEqual(readFileSync(join(h.root, 'package.json')), shellBefore, 'and so is the shell version');
  assert.deepEqual(h.order, ['install', 'assemble', 'gate'], 'no build, no commit, no release');
});

test('every stage above the commit puts the bytes back when it refuses', async (t) => {
  for (const stage of ['install', 'assemble', 'build']) {
    const h = harness(t, { refuse: stage });
    const pinBefore = readFileSync(join(h.root, 'upstream.json'));
    const shellBefore = readFileSync(join(h.root, 'package.json'));

    await assert.rejects(h.run(), (error) => {
      assert.ok(error instanceof ReleaseError, `${stage}: refused with ${error?.name}: ${error?.message}`);
      assert.match(error.message, new RegExp(`^${stage} stopped \\(radarr: sha256 disagreed`));
      return true;
    });

    assert.deepEqual(readFileSync(join(h.root, 'upstream.json')), pinBefore, `${stage}: the pin is unchanged`);
    assert.deepEqual(readFileSync(join(h.root, 'package.json')), shellBefore, `${stage}: the version is unchanged`);
    assert.ok(!h.order.includes('commit'), `${stage}: nothing was committed`);
  }
});

test('a builder that refused names its own stage and keeps the line it printed', async (t) => {
  const h = harness(t, {
    refuse: 'build',
    error: new PackageError('electron-builder', 'exited 1 (cannot download electron  status=403)'),
  });
  const pinBefore = readFileSync(join(h.root, 'upstream.json'));
  const shellBefore = readFileSync(join(h.root, 'package.json'));

  await assert.rejects(h.run(), (error) => {
    assert.ok(error instanceof ReleaseError, `refused with ${error?.name}: ${error?.message}`);
    assert.match(
      error.message,
      /^build stopped \(electron-builder exited 1 \(cannot download electron {2}status=403\)\)$/,
      "the stage and the builder's own line, so the next red run says both",
    );
    return true;
  });

  assert.deepEqual(readFileSync(join(h.root, 'upstream.json')), pinBefore, 'the pin is unchanged');
  assert.deepEqual(readFileSync(join(h.root, 'package.json')), shellBefore, 'and so is the shell version');
  assert.ok(!h.order.includes('commit'), 'nothing was committed');
});

test('a run with no commit or no publish refuses before it writes anything', async () => {
  await assert.rejects(
    runRelease({ root: '', pin: pin(), moved: moved(), publish: async () => {} }),
    /commit was given nothing to commit with/,
  );
  await assert.rejects(
    runRelease({ root: '', pin: pin(), moved: moved(), commit: async () => 'x' }),
    /publish was given nothing to publish with/,
  );
});

test('the pin is not written when nothing moved', () => {
  assert.throws(
    () => writtenPin(pin(), [], { generated: '2026-12-20' }),
    /pin would be written with nothing moved, so a release would republish the three versions already published/,
  );
});

test('the version bump walks the patch and refuses anything that is not one', () => {
  assert.equal(bumpVersion('0.0.0'), '0.0.1');
  assert.equal(bumpVersion('0.9.9'), '0.9.10');
  assert.equal(bumpVersion('1.2.3'), '1.2.4');
  assert.throws(() => bumpVersion('1.0'), /version is not three dotted numbers \(1\.0\)/);
  assert.throws(() => bumpVersion(undefined), /version is not three dotted numbers/);
});

test('the release job runs the one verb, with a token that is not in the repository', () => {
  const text = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8');

  assert.match(text, /^ {8}run: node scripts\/release\.mjs --publish /m, 'the one verb, with the first-release flag it may carry');
  assert.match(text, /^ {10}GH_TOKEN: \$\{\{\s*secrets\.GITHUB_TOKEN\s*\}\}$/m);
});

test('a first release keeps the pin, takes the version it is handed, and publishes at it', async (t) => {
  const h = harness(t, { movement: [], version: '0.1.0' });

  const result = await h.run();

  assert.deepEqual(
    h.order,
    ['install', 'assemble', 'gate', 'build', 'gate-built', 'commit', 'publish'],
    'no stage is skipped for lack of a movement',
  );
  assert.equal(result.version, '0.1.0');
  assert.deepEqual(result.pin.apps, pin().apps, 'the pin as it stands is what ships');
  assert.equal(result.pin.generated, '2026-12-20', 're-stamped with the day it was released');
  assert.equal(JSON.parse(readFileSync(join(h.root, 'package.json'), 'utf8')).version, '0.1.0');
  assert.equal(h.handed.publish.tag, 'v0.1.0');
  assert.equal(h.handed.publish.title, 'Skipparr 0.1.0');
  assert.match(h.handed.commit.message, /^chore\(release\): pin .+ and bump to 0\.1\.0$/);
});

test('a first release refuses a version that is not newer than the shell, before any stage runs', async (t) => {
  const h = harness(t, { movement: [], version: '0.0.0' });

  await assert.rejects(h.run(), (error) => {
    assert.ok(error instanceof ReleaseError, `refused with ${error?.name}: ${error?.message}`);
    assert.equal(error.message, "version 0.0.0 is not newer than the shell's 0.0.0");
    return true;
  });

  assert.deepEqual(h.order, [], 'nothing was downloaded, assembled, built or published');
});

test('a tag the remote already carries refuses before any stage runs', async (t) => {
  const h = harness(t, { movement: [], version: '0.1.0', exists: async (tag) => tag === 'v0.1.0' });

  await assert.rejects(h.run(), (error) => {
    assert.ok(error instanceof ReleaseError, `refused with ${error?.name}: ${error?.message}`);
    assert.equal(error.message, 'tag v0.1.0 is already on the remote, so a release would republish');
    return true;
  });

  assert.deepEqual(h.order, [], 'a refusal before the first stage leaves nothing to put back');
});

test('a named version is compared as three numbers, not as the string it is written as', () => {
  assert.equal(namedVersion('0.1.0', { shell: '0.0.0' }), '0.1.0');
  assert.equal(namedVersion('1.0.0', { shell: '0.9.9' }), '1.0.0');
  assert.throws(() => namedVersion('0.9.10', { shell: '0.10.0' }), /is not newer than the shell's 0\.10\.0/);
  assert.throws(() => namedVersion('0.1', { shell: '0.0.0' }), /version is not three dotted numbers \(0\.1\)/);
});

test('a kept pin is the one it was handed, stamped with the day it was released', () => {
  const kept = keptPin(pin(), { generated: '2026-12-20' });

  assert.equal(kept.generated, '2026-12-20');
  assert.deepEqual(kept.apps, pin().apps, 'no service moves, because nothing did');
  assert.throws(() => keptPin(pin(), { generated: '20-12-2026' }), /generated is not a YYYY-MM-DD date/);
});

test("the release commit carries this repository's own identity, whatever the machine's git config says", async () => {
  const calls = [];
  const run = (program, args) => {
    calls.push([program, ...args]);
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    setImmediate(() => {
      child.stdout.emit('data', `${'f'.repeat(40)}\n`);
      child.emit('close', 0);
    });
    return child;
  };

  const sha = await gitCommit({ run })({ files: ['upstream.json'], message: 'chore(release): pin' });

  assert.equal(sha, 'f'.repeat(40), 'the sha the tag will name is the one the commit printed');
  const commit = calls.find((argv) => argv.includes('commit'));
  assert.deepEqual(
    commit.slice(0, 7),
    ['git', '-c', 'user.name=seven-lynx', '-c', 'user.email=j.s.coleman00@gmail.com', 'commit', '-m'],
    "a runner has no identity, so the commit carries this repository's own",
  );
  assert.equal(commit[7], 'chore(release): pin', 'and the message is the one the run was handed');
  assert.deepEqual(calls.at(-1), ['git', 'push'], 'pushed before the tag can name it');
});



test('the pin and the notices move together, because a release cannot name one without the other', async (t) => {
  const h = harness(t);

  const result = await h.run();

  assert.equal(
    readFileSync(join(h.root, NOTICES), 'utf8'),
    noticesText(result.pin),
    'the tracked notices are the pin rendered, which is exactly what test/notices.test.js compares',
  );
  assert.ok(h.handed.commit.files.includes(NOTICES), 'and the commit carries them, or main goes red as it did');
});

/**
 * The release script's own text, so a test can read the shape of a function rather than run it.
 *
 * The race CodeQL reports (`js/file-system-race`) is check-then-use: `existsSync(p)` and then a
 * read or a write of `p`, with a window in between that nobody can close by being careful. It is
 * not reachable through the fakes this file hands `runRelease`, so the shape is what is checked -
 * the same way `test/workflow.test.js` reads the job it cannot run.
 */
function source() {
  return readFileSync(new URL('../scripts/release.mjs', import.meta.url), 'utf8');
}

/**
 * One function's body: from the line it starts on to the first line that closes it at its own
 * indentation, searched past the parameter list so a destructured `}` is not mistaken for the end.
 */
function bodyOf(name) {
  // A file checked out on Windows carries CRLF, so every boundary here matches the line ending
  // the file actually has rather than the one the editor showed.
  const text = source().replace(/\r\n/g, '\n');
  const open = text.search(new RegExp(`^(?:export )?(?:async )?function ${name}\\(`, 'm'));
  assert.notEqual(open, -1, `${name} is still a function in scripts/release.mjs`);
  const before = text.slice(0, open);
  const lineStart = before.lastIndexOf('\n') + 1;
  const previous = Math.max(lineStart, before.lastIndexOf('};\n') + 2);
  const start = text.slice(lineStart, open).trim() === '' ? lineStart : previous;
  const indent = text.slice(start, start + 1) === ' ' ? ' ' : '';
  const end = text.indexOf(`\n${indent}}`, text.indexOf(') {', open) + 2);
  assert.notEqual(end, -1, `${name} is closed at the indentation it opened at`);

  return text.slice(start, end);
}

test('no function in the release script checks a path and then uses it', () => {
  const checked = /\b(existsSync|statSync|lstatSync|accessSync)\s*\(\s*([^)]+?)\s*\)/g;
  const uses = /\b(readFileSync|writeFileSync|rmSync|appendFileSync|openSync|renameSync)\s*\(\s*([^,)]+)/g;
  const offenders = [];

  for (const [, where] of source().matchAll(/^(?:export )?(?:async )?function ([\w$]+)\(/gm)) {
    const body = bodyOf(where);
    const checks = [...body.matchAll(checked)].map((match) => match[2]);
    if (checks.length === 0) continue;
    const touched = [...body.matchAll(uses)].map((match) => match[2]);
    for (const name of touched) {
      if (checks.some((guard) => guard === name)) offenders.push(`${where}: ${name}`);
    }
  }

  assert.deepEqual(
    offenders,
    [],
    'a check on a path followed by a use of the same path is the window CodeQL reports; read it and catch ENOENT',
  );
});

test('a file that is not there yet reads as absent, rather than stopping the release', () => {
  const directory = mkdtempSync(join(tmpdir(), 'skipparr-optional-'));
  try {
    assert.equal(readOrNull(join(directory, 'CHANGELOG.md')), null, 'the file to be created reads as nothing yet');
    writeFileSync(join(directory, 'CHANGELOG.md'), '# Changelog\n', 'utf8');
    assert.equal(
      readOrNull(join(directory, 'CHANGELOG.md')).toString('utf8'),
      '# Changelog\n',
      'and one that is there reads as its bytes',
    );
    assert.throws(
      () => readOrNull(directory),
      (error) => error.code === 'EISDIR',
      "a directory read as a file is the run's failure, not a missing file",
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('a refusal leaves the notices it found, rather than deleting or half-writing them', async (t) => {
  const h = harness(t, { refuse: 'assemble' });
  writeFileSync(join(h.root, NOTICES), 'before\n', 'utf8');

  await assert.rejects(h.run(), (error) => error instanceof ReleaseError);

  assert.equal(readFileSync(join(h.root, NOTICES), 'utf8'), 'before\n', 'the file a refusal found is the file it leaves');
});

/** A child that answers with the given streams and exit code, and records the argv it was spawned with. */
function spawned({ code = 0, out = '', err = '' } = {}) {
  const calls = [];
  const made = [];

  const run = (program, argv) => {
    calls.push([program, ...argv]);

    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.killed = false;
    child.kill = () => {
      child.killed = true;
    };
    made.push(child);

    setImmediate(() => {
      if (out !== '') child.stdout.emit('data', out);
      if (err !== '') child.stderr.emit('data', err);
      if (code !== null) child.emit('close', code);
    });

    return child;
  };

  return { calls, made, run };
}

test('the packaged gate starts the application with --selftest and no data of its own', async (t) => {
  const exe = join(mkdtempSync(join(tmpdir(), 'skipparr-gate-exe-')), 'Skipparr.exe');
  writeFileSync(exe, 'x');
  t.after(() => rmSync(join(exe, '..'), { recursive: true, force: true }));

  const { calls, run } = spawned({ out: 'selftest ok - 3 services, versions equal the pin\n' });
  const said = [];

  const proven = await packagedGate({ run, log: (line) => said.push(line) })({ exe, data: 'C:\\temp\\data' });

  assert.equal(proven.code, 0);
  assert.deepEqual(calls, [[exe, '--selftest', '--data', 'C:\\temp\\data']]);
  assert.deepEqual(said, ['selftest ok - 3 services, versions equal the pin'], 'both streams reach the run log');
});

test('a gate that exits non-zero keeps the line it printed, whichever stream carried it', async () => {
  const exe = join(mkdtempSync(join(tmpdir(), 'skipparr-gate-exe-')), 'Skipparr.exe');
  writeFileSync(exe, 'x');

  const { run } = spawned({ code: 1, out: 'sonarr   no answer\n', err: 'selftest failed: sonarr\n' });
  const proven = await packagedGate({ run })({ exe, data: 'C:\\temp\\data' });

  assert.equal(proven.code, 1);
  assert.match(proven.stderr, /selftest failed: sonarr/);
  assert.match(proven.stdout, /no answer/);
});

test('a build that produced no executable is named as that, not as a reason the spawn failed', async () => {
  const missing = Object.assign(new Error('spawn Skipparr.exe ENOENT'), { code: 'ENOENT' });

  await assert.rejects(
    packagedGate({
      run: () => {
        throw missing;
      },
    })({ exe: join(tmpdir(), 'nope', 'Skipparr.exe') }),
    /gate the build produced no .*Skipparr\.exe/,
  );
});

test("an executable that is not there is refused when the spawn says so, without a look first", async () => {
  const missing = Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' });
  let asked = 0;

  await assert.rejects(
    packagedGate({
      run: () => {
        asked += 1;
        throw missing;
      },
    })({ exe: join(tmpdir(), 'skipparr-never-built', 'Skipparr.exe') }),
    (error) => error.where === 'gate' && /there is no application to prove/.test(error.message),
  );
  assert.equal(asked, 1, 'one attempt, and the absent file answered by the attempt itself');
});

test('a gate with no executable named is refused rather than spawned', async () => {
  await assert.rejects(packagedGate({ run: () => assert.fail('nothing may be spawned') })({ exe: '' }), /no executable/);
});

test('a gate that cannot be started says so, with the spawn reason', async () => {
  const exe = join(mkdtempSync(join(tmpdir(), 'skipparr-gate-exe-')), 'Skipparr.exe');
  writeFileSync(exe, 'x');

  await assert.rejects(
    packagedGate({
      run: () => {
        throw new Error('EACCES');
      },
    })({ exe, data: 'C:\\temp\\data' }),
    /gate could not be started \(EACCES\)/,
  );
});

test('a gate that never answers is killed and named, rather than waited on forever', async () => {
  const exe = join(mkdtempSync(join(tmpdir(), 'skipparr-gate-exe-')), 'Skipparr.exe');
  writeFileSync(exe, 'x');

  const { made, run } = spawned({ code: null });

  await assert.rejects(packagedGate({ run, timeout: 20 })({ exe, data: 'C:\\temp\\data' }), /did not answer within/);
  assert.equal(made[0].killed, true, 'the child is stopped, not left holding three ports');
});

test('the notes carry each published file and its own sha256', () => {
  const digests = [
    { name: 'Skipparr-0.1.2-win-x64.exe', sha256: 'a'.repeat(64) },
    { name: 'Skipparr-0.1.2-win-x64.zip', sha256: 'b'.repeat(64) },
    { name: 'latest.yml', sha256: 'c'.repeat(64) },
  ];

  const notes = releaseNotes({ version: '0.1.2', pin: pin(), digests });

  for (const { name, sha256 } of digests) {
    assert.match(
      notes,
      new RegExp(`- \`${name}\` - sha256 \`${sha256}\``),
      `${name} is named with its digest`,
    );
  }

  assert.match(notes, /This build is unsigned/, 'and the SmartScreen paragraph is still there');
  assert.match(notes, /## Radarr\n/, 'the source offer is still there');
  assert.ok(
    !releaseNotes({ version: '0.1.2', pin: pin() }).includes('## Files'),
    'no digests, no section that would claim some',
  );
});

test('the changelog block moves under the version being released, and the old entry is untouched', () => {
  const text = [
    '# Changelog',
    '',
    '## [Unreleased]',
    '',
    '### Fixed',
    '',
    '- one thing landed.',
    '',
    '## [0.1.1] - 2026-12-29',
    '',
    '### Fixed',
    '',
    '- an older thing.',
    '',
  ].join('\n');

  const moved = movedChangelog(text, { version: '0.1.2', day: '2026-12-30' });

  assert.match(
    moved,
    /## \[Unreleased\]\n\n## \[0\.1\.2\] - 2026-12-30\n\n### Fixed\n\n- one thing landed\.\n/,
    'the block sits under the released version',
  );
  assert.match(
    moved,
    /## \[0\.1\.1\] - 2026-12-29\n\n### Fixed\n\n- an older thing\./,
    'the previous release is byte for byte what it was',
  );
  assert.ok(
    moved.indexOf('## [Unreleased]') < moved.indexOf('## [0.1.2]'),
    'and Unreleased is still the first heading',
  );
});

test('an empty Unreleased block names that, rather than publishing a heading with nothing under it', () => {
  const moved = movedChangelog('# Changelog\n\n## [Unreleased]\n\n## [0.1.1] - 2026-12-29\n', {
    version: '0.1.2',
    day: '2026-12-30',
  });

  assert.match(moved, /## \[0\.1\.2\] - 2026-12-30\n\n- No notable changes in this release\./);
});

/**
 * A tree can carry its release under a heading a person already wrote - the version the pipeline
 * walks to is dated before the run, so there is no `[Unreleased]` block to move. That is a heading
 * that already says what the tag will say, and re-stamping it is a refusal about nothing; a heading
 * for any other version is still the refusal the original throw exists to make.
 */
test('a block already dated the version being released is carried, and any other version is refused', () => {
  const dated = '# Changelog\n\n## [0.2.1] - 2026-12-31\n\n### Fixed\n\n- a thing.\n';

  assert.equal(movedChangelog(dated, { version: '0.2.1', day: '2026-12-31' }), dated, 'the page is already the one the tag names');
  // The heading's day is the local one a person wrote; the run's is UTC. A release cut on the east
  // side of that line lands on a different day and still names the same version.
  assert.equal(
    movedChangelog(dated, { version: '0.2.1', day: '2027-01-01' }),
    dated,
    'a heading dated the day before the run still names the version the tag cuts',
  );
  assert.throws(
    () => movedChangelog(dated, { version: '0.2.2', day: '2026-12-31' }),
    /has no ## \[Unreleased\] heading/,
    'a heading for another version is still a changelog with nothing to move',
  );
});

test('the release commit carries the changelog heading, and the notes carry what the build produced', async (t) => {
  const h = harness(t, { digest: () => 'a'.repeat(64) });
  writeFileSync(
    join(h.root, 'CHANGELOG.md'),
    '# Changelog\n\n## [Unreleased]\n\n### Fixed\n\n- a thing.\n\n## [0.1.1] - 2026-12-29\n\n- older.\n',
    'utf8',
  );

  await h.run();

  const moved = readFileSync(join(h.root, 'CHANGELOG.md'), 'utf8');
  assert.match(
    moved,
    /## \[0\.0\.1\] - 2026-12-20\n\n### Fixed\n\n- a thing\./,
    'the block moved under the version this run released',
  );
  assert.ok(h.handed.commit.files.includes('CHANGELOG.md'), 'and it rides in the same commit as the pin');

  for (const file of ['Skipparr-0.0.1-win-x64.exe', 'Skipparr-0.0.1-win-x64.zip', 'latest.yml']) {
    assert.match(
      h.handed.publish.notes,
      new RegExp(`- \`${file}\` - sha256 \`${'a'.repeat(64)}\``),
      `${file} is named in the published notes`,
    );
  }
});

test('a refusal before the commit puts the changelog back with the pin', async (t) => {
  const h = harness(t, { refuse: 'gate-built', digest: () => 'a'.repeat(64) });
  const before = '# Changelog\n\n## [Unreleased]\n\n- a thing.\n';
  writeFileSync(join(h.root, 'CHANGELOG.md'), before, 'utf8');

  await assert.rejects(h.run(), ReleaseError);

  assert.equal(readFileSync(join(h.root, 'CHANGELOG.md'), 'utf8'), before, 'a red gate never rewrites the changelog');
});

test('a dry run hashes the artefacts already built for the version it would release', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'skipparr-dry-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'package.json'), `${JSON.stringify({ name: 'skipparr', version: '0.1.1' }, null, 2)}\n`, 'utf8');

  const out = join(root, 'build', 'artifacts');
  mkdirSync(out, { recursive: true });
  for (const name of ['Skipparr-0.1.2-win-x64.exe', 'Skipparr-0.1.2-win-x64.zip']) {
    writeFileSync(join(out, name), `bytes of ${name}`, 'utf8');
  }

  const { lines } = dryRun({ root, pin: pin(), version: '0.1.2', clock: () => new Date('2026-12-30T05:00:00Z') });
  const printed = lines.join('\n');

  for (const name of ['Skipparr-0.1.2-win-x64.exe', 'Skipparr-0.1.2-win-x64.zip']) {
    const digest = createHash('sha256').update(`bytes of ${name}`).digest('hex');
    assert.match(printed, new RegExp(`- \`${name}\` - sha256 \`${digest}\``), `${name} is printed with its measured digest`);
  }
  assert.match(printed, /This build is unsigned/, 'and the SmartScreen paragraph still rides in the notes');
});

test('a publish records its own tag as the newest release a person can download', async (t) => {
  const h = harness(t);

  await h.run();

  const list = JSON.parse(readFileSync(join(h.root, 'docs', 'releases.json'), 'utf8'));
  assert.deepEqual(
    list.releases[0],
    { tag: 'v0.0.1', published: '2026-12-20', latest: true },
    'this run is the newest line, dated the day it published',
  );
  assert.equal(list.releases.filter((entry) => entry.latest).length, 1, 'exactly one release is latest');
  assert.equal(list.releases[1].tag, 'v0.0.0', 'the entry that was latest is still there, just not latest');
  assert.ok(h.handed.commit.files.includes('docs/releases.json'), 'and it rides in the same commit as the pin');
});

test('a release list that cannot record this tag refuses before the pin is written', async (t) => {
  const h = harness(t);
  writeFileSync(
    join(h.root, 'docs', 'releases.json'),
    JSON.stringify({ releases: [{ tag: 'v0.0.1', published: '2026-12-01', latest: true }] }),
    'utf8',
  );
  const before = readFileSync(join(h.root, 'upstream.json'), 'utf8');

  await assert.rejects(h.run(), (error) => {
    assert.ok(error instanceof ReleaseError, `refused with ${error?.name}: ${error?.message}`);
    assert.equal(error.where, 'releases.json', 'the refusal names the stage it came from');
    assert.match(error.message, /already carries v0\.0\.1/, 'and says the tag it would duplicate');
    return true;
  });
  assert.equal(readFileSync(join(h.root, 'upstream.json'), 'utf8'), before, 'a refusal leaves the pin as found');
  assert.ok(!h.order.includes('commit'), 'and commits nothing');
});

test('releasedList puts the tag first, clears the old latest, and refuses a duplicate', () => {
  const list = { note: 'x', releases: [{ tag: 'v0.1.1', published: '2026-12-30', latest: true }] };

  const written = JSON.parse(releasedList(JSON.stringify(list), { version: '0.1.2', day: '2026-12-31' }));
  assert.deepEqual(written.releases.map((entry) => [entry.tag, entry.latest]), [
    ['v0.1.2', true],
    ['v0.1.1', false],
  ]);
  assert.equal(written.note, 'x', 'the file keeps what it carried that this run does not own');

  assert.throws(
    () => releasedList(JSON.stringify(list), { version: '0.1.1', day: '2026-12-31' }),
    /already carries v0\.1\.1/,
  );
  assert.throws(() => releasedList('{}', { version: '0.1.2', day: '2026-12-31' }), /no releases array/);
  assert.throws(() => releasedList('not json', { version: '0.1.2', day: '2026-12-31' }), /is not JSON/);
  assert.throws(() => releasedList(JSON.stringify(list), { version: '0.1.2', day: '31-12' }), /is not a date/);
});

test('a publish names itself in the shell, so package.json never claims an unpublished version', async (t) => {
  const h = harness(t);

  await h.run();

  const shell = JSON.parse(readFileSync(join(h.root, 'package.json'), 'utf8'));
  assert.equal(shell.version, '0.0.1', 'the shell carries the version this run released');
  assert.equal(shell.released, '0.0.1', 'and names it as the one a person can install');
});
