import { spawn as spawnProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { installAll } from './fetch.mjs';
import { noticesText } from './notices.mjs';
import { NOTICES, UNPACKED, artifactsFor, assemble, buildArtifacts, electronBuilder, installedElectron } from './package.mjs';
import { report, runSelftest } from './selftest.mjs';
import { PinError, SERVICES, feedClient, readPin, validatePin, watchFeeds } from './upstream.mjs';

/** The repository's record of every published release, newest first, which the suite reads back. */
const RELEASES = 'docs/releases.json';

/**
 * The release pipeline's one order, and the refusals that keep a tag honest.
 *
 * A release is six stages that must not be reordered: download and verify the three pinned
 * archives, assemble the tree, gate the tree, build both artefacts, gate the application the build
 * produced, and write the pin - and then, and only then, commit the pin with the version bump and
 * publish the release at that commit. A stage that refuses puts the pin and the shell version back
 * exactly as they were, so a red gate leaves a repository that still pins what it shipped rather
 * than one that claims a version it never published.
 *
 * The one deliberate wrinkle is that the version is written before the tree instead of after the
 * gate. The tree's own `package.json` and both artefact names carry the version, so a tree
 * assembled under the old number would produce `Skipparr-0.0.0-win-x64.exe` for a `0.0.1`
 * release - a name that disagrees with the tag. It is written early and restored on every
 * refusal, which is what "untouched" has to mean.
 *
 * Every stage is a parameter. The suite hands in fakes and never downloads, builds, commits or
 * publishes; the CLI binds the real ones, and the credential a publish needs lives in the
 * workflow's environment rather than in anything this repository tracks.
 */

/** Named after the stage that refused, the way `PackageError` and `FetchError` are. */
export class ReleaseError extends Error {
  constructor(where, problem) {
    super(`${where} ${problem}`);
    this.name = 'ReleaseError';
    this.where = where;
  }
}

/** A shell version: three dotted numbers, no pre-release tag to sort wrong. */
const VERSION = /^\d+\.\d+\.\d+$/;

/** A pin's generated date, which is the day the feeds were read. */
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The next version a patch earns: the pin moved and the product did not.
 *
 * A minor is a person's call for a feature of our own, so this function only ever walks the
 * patch - an automated bump that could take a minor would be the pipeline deciding what a
 * version means.
 */
export function bumpVersion(version) {
  if (typeof version !== 'string' || !VERSION.test(version)) {
    throw new ReleaseError('version', `is not three dotted numbers (${version})`);
  }

  const [major, minor, patch] = version.split('.').map(Number);
  return `${major}.${minor}.${patch + 1}`;
}

/** The day a run generated a pin, from the clock it was handed, as `YYYY-MM-DD`. */
export function dayOf(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new ReleaseError('clock', `answered something that is not a date (${date})`);
  }

  return date.toISOString().slice(0, 10);
}

/**
 * The pin the compared feeds prove: the current pin with each moved service replaced by the
 * release the feed carried, stamped with the day the feeds were read.
 *
 * Handed to `validatePin` at the end, so a pin this run wrote cannot be one the next run refuses.
 * Nothing moved is a refusal rather than a republish: a release that names the three versions
 * already on the feed is a release nobody needed and a tag that says nothing.
 */
export function writtenPin(pin, moved, { generated }) {
  if (!Array.isArray(moved) || moved.length === 0) {
    throw new ReleaseError('pin', 'would be written with nothing moved, so a release would republish the three versions already published');
  }
  if (typeof generated !== 'string' || !DAY.test(generated)) {
    throw new ReleaseError('generated', `is not a YYYY-MM-DD date (${generated})`);
  }

  const apps = { ...pin.apps };
  for (const entry of moved) {
    if (!SERVICES.includes(entry?.service)) {
      throw new ReleaseError('pin', `was handed ${entry?.service}, which is not one of the three services`);
    }
    apps[entry.service] = entry.to;
  }

  return validatePin({ generated, apps });
}

/**
 * The pin a first release carries: the one already there, re-stamped with the day it is released.
 *
 * `writtenPin` refuses an empty movement because a republish of the three versions already
 * published says nothing, and that refusal stays. A first release is not a republish: nothing moved
 * because nothing was ever released, so the pin travels as it stands and only its date changes.
 */
export function keptPin(pin, { generated }) {
  if (typeof generated !== 'string' || !DAY.test(generated)) {
    throw new ReleaseError('generated', `is not a YYYY-MM-DD date (${generated})`);
  }

  return validatePin({ generated, apps: pin.apps });
}

/** A version as three numbers, so "newer" is a comparison rather than a string that sorts oddly. */
function parts(version) {
  return version.split('.').map(Number);
}

/**
 * The version a first release publishes at, named by a person rather than walked.
 *
 * `bumpVersion` walks one patch and nothing else, because an automated bump that could take a minor
 * would be the pipeline deciding what a version means. A first release has no movement to walk from,
 * so a person names the number and this refuses one that is not newer than the shell's - which is
 * also the cheap guard against cutting the same release twice, since a released version is already
 * the shell's. `gh release create` is the second guard, and it is the remote's answer.
 */
export function namedVersion(version, { shell }) {
  if (typeof version !== 'string' || !VERSION.test(version)) {
    throw new ReleaseError('version', `is not three dotted numbers (${version})`);
  }
  if (typeof shell !== 'string' || !VERSION.test(shell)) {
    throw new ReleaseError('shell', `is not three dotted numbers (${shell})`);
  }

  const [major, minor, patch] = parts(version);
  const [wasMajor, wasMinor, wasPatch] = parts(shell);
  const newer =
    major > wasMajor || (major === wasMajor && (minor > wasMinor || (minor === wasMinor && patch > wasPatch)));

  if (!newer) {
    throw new ReleaseError('version', `${version} is not newer than the shell's ${shell}`);
  }

  return version;
}

/**
 * The digest of one file, as hex. The release notes quote it from the bytes on disk rather than
 * from a number somebody typed after the release was already published.
 */
export function digestFile(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

/**
 * The bytes of a file this release may or may not have yet, or `null` when it has none.
 *
 * Asked as a read rather than a check-then-read: `existsSync(p) ? readFileSync(p) : null` is two
 * lookups of one path, and a file that appears or disappears between them is read as the other
 * answer - the window CodeQL reports as `js/file-system-race`. One `open` decides both questions,
 * and only "there is no such file" is answered `null`; a directory handed in as a file still stops
 * the run, because that is a tree this pipeline was pointed at wrongly and not a file to skip.
 */
export function readOrNull(file) {
  let handle;
  try {
    handle = openSync(file, 'r');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }

  try {
    return readFileSync(handle);
  } finally {
    closeSync(handle);
  }
}

/**
 * `CHANGELOG.md` with its `[Unreleased]` block moved under the version being released.
 *
 * The block is whatever sits between the `## [Unreleased]` heading and the next `## [`; the new
 * heading is stamped with the day the pin was generated. An empty block says so in one line
 * rather than publishing a heading with nothing under it, so an unattended release still lands a
 * page that reads as written.
 */
/**
 * The release list a publish writes: this run's tag at the top, marked latest, and the entry that
 * held that mark cleared.
 *
 * `docs/releases.json` is the one number a downloader reads, and `test/docs.test.js` reads it back to
 * hold the shell's version within one release of it. A list maintained by hand is the defect that
 * file exists to catch - four landed fixes sat behind a version nobody could download because the
 * second number lived in a person's memory - so the run that makes the tag real is the run that
 * records it. A tag the list already carries is refused rather than duplicated, and the day is the
 * clock this run was handed, the same day the changelog heading gets.
 */
export function releasedList(text, { version, day }) {
  if (typeof version !== 'string' || !VERSION.test(version)) {
    throw new ReleaseError('version', `is not three dotted numbers (${version})`);
  }
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    throw new ReleaseError('day', `is not a date (${day})`);
  }

  let recorded;
  try {
    recorded = JSON.parse(String(text ?? ''));
  } catch (error) {
    throw new ReleaseError('releases.json', `is not JSON (${error.message})`);
  }
  if (!Array.isArray(recorded?.releases)) {
    throw new ReleaseError('releases.json', 'has no releases array, so this run would drop the releases it carries');
  }

  const tag = `v${version}`;
  if (recorded.releases.some((entry) => entry?.tag === tag)) {
    throw new ReleaseError('releases.json', `already carries ${tag}, so a publish would record it twice`);
  }

  const releases = [
    { tag, published: day, latest: true },
    ...recorded.releases.map((entry) => ({ ...entry, latest: false })),
  ];

  return `${JSON.stringify({ ...recorded, releases }, null, 2)}\n`;
}

export function movedChangelog(text, { version, day }) {
  if (typeof version !== 'string' || !VERSION.test(version)) {
    throw new ReleaseError('version', `is not three dotted numbers (${version})`);
  }
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    throw new ReleaseError('day', `is not a date (${day})`);
  }

  const lines = String(text ?? '').split(/\r?\n/);
  const at = lines.findIndex((line) => line.trim() === '## [Unreleased]');
  if (at === -1) {
    // A release that landed under its own heading is not an empty block to move: there is nothing
    // between an `[Unreleased]` and the next section to carry, because the section a person wrote is
    // already dated. The heading is checked instead, so a run that would cut a tag no page names is
    // still a refusal rather than a quiet publish. The heading's own day is not compared: a release
    // cut on the west side of midnight lands under a heading dated the local day the person wrote,
    // and `dayOf` reads UTC - run 53073393233 refused a block dated 2026-12-31 on a run whose clock
    // answered 2027-01-01, with the four fixes this changelog already names.
    const dated = new RegExp(`^## \\[${version.replaceAll('.', '\\.')}\\] - \\d{4}-\\d{2}-\\d{2}$`, 'm');
    if (dated.test(text)) return text;

    throw new ReleaseError('CHANGELOG.md', 'has no ## [Unreleased] heading, so there is nothing to move under the release');
  }

  let end = lines.length;
  for (let i = at + 1; i < lines.length; i++) {
    if (/^## \[/.test(lines[i])) {
      end = i;
      break;
    }
  }

  const body = lines.slice(at + 1, end);
  while (body.length > 0 && body[0].trim() === '') body.shift();
  while (body.length > 0 && body[body.length - 1].trim() === '') body.pop();

  return [
    ...lines.slice(0, at + 1),
    '',
    `## [${version}] - ${day}`,
    '',
    ...(body.length === 0 ? ['- No notable changes in this release.'] : body),
    '',
    ...lines.slice(end),
  ].join('\n');
}

/**
 * The run: five stages, one commit, one release, in an order that cannot be shuffled.
 *
 * `root` is the checkout. Everything a stage needs is derived from it or handed in, and the two
 * files this run owns - `upstream.json` and the shell's `package.json` - are read first and
 * restored on any refusal before the commit, so a failed gate is a repository in exactly the
 * state it was found in. A refusal names the stage it came from, because a run that prints
 * `release stopped` for five different stages tells its reader nothing they can act on. A
 * refusal after the commit is a different thing and is not pretended otherwise: the pin is
 * written, the release is missing, and the run says so.
 */
export async function runRelease({
  root,
  pin,
  moved = [],
  version = null,
  clock = () => new Date(),
  get = fetch,
  install = installAll,
  assembleTree = assemble,
  gate = runSelftest,
  build = buildArtifacts,
  gateBuilt = packagedGate(),
  digest = digestFile,
  commit,
  publish,
  exists = null,
  log = () => {},
}) {
  if (typeof commit !== 'function') {
    throw new ReleaseError('commit', 'was given nothing to commit with, so the tag would point at a tree the remote has not got');
  }
  if (typeof publish !== 'function') {
    throw new ReleaseError('publish', 'was given nothing to publish with, so the run would stop after committing');
  }

  const pinFile = join(root, 'upstream.json');
  const shellFile = join(root, 'package.json');
  const changelogFile = join(root, 'CHANGELOG.md');
  const noticesFile = join(root, NOTICES);
  const releasesFile = join(root, RELEASES);
  const pinBefore = readFileSync(pinFile);
  const shellBefore = readFileSync(shellFile);
  // The three files a release may create rather than edit. Each is read once, by the handle that
  // decides whether it exists, so the bytes restored on a refusal are the bytes the run found.
  const changelogBefore = readOrNull(changelogFile);
  const noticesBefore = readOrNull(noticesFile);
  const releasesBefore = readOrNull(releasesFile);

  const shell = JSON.parse(shellBefore.toString('utf8'));
  const released = version === null ? bumpVersion(shell.version) : namedVersion(version, { shell: shell.version });
  const nextPin =
    version === null
      ? writtenPin(pin, moved, { generated: dayOf(clock()) })
      : keptPin(pin, { generated: dayOf(clock()) });
  const named = SERVICES.map((service) => `${service} ${nextPin.apps[service].version}`).join(', ');

  if (typeof exists === 'function' && (await exists(`v${released}`))) {
    throw new ReleaseError('tag', `v${released} is already on the remote, so a release would republish`);
  }

  if (moved.length === 0) log(`first release at ${released}: the pin as it stands (${named})`);
  else log(`${moved.length} feed(s) moved: ${named}`);
  log(`version ${shell.version} -> ${released}`);

  const vendor = join(root, 'vendor');
  const buildDir = join(root, 'build');
  const data = mkdtempSync(join(tmpdir(), 'skipparr-release-'));

  let artifacts;
  // The stage the run is in, so a refusal names the step that stopped rather than the whole run:
  // `release stopped (...)` named five stages at once, and the sentence a reader needs is the one
  // word in front of it.
  let stage = 'release';

  try {
    // Written before the tree because the tree and both artefact names carry it. A stage below
    // that refuses restores these bytes, so this is not a bump until the gate has agreed.
    writeFileSync(shellFile, `${JSON.stringify({ ...shell, version: released }, null, 2)}\n`, 'utf8');

    stage = 'install';
    log(`fetching ${SERVICES.length} pinned archives into ${vendor}`);
    await install(nextPin, { root: vendor, get, log });

    stage = 'assemble';
    const { tree, manifest } = await assembleTree(nextPin, { root, build: buildDir });
    log(`assembled ${tree}`);

    stage = 'selftest';
    const gated = await gate({ tree, data });
    for (const line of report(gated.rows)) log(line);
    if (!gated.ok) {
      const failed = gated.rows.filter((row) => !row.ok).map((row) => row.service);
      throw new ReleaseError('selftest', `failed for ${failed.join(', ')}, so nothing is published`);
    }
    log(`selftest ok - ${gated.rows.length} services, versions equal the pin`);

    stage = 'build';
    artifacts = await build(manifest, { tree, out: join(buildDir, 'artifacts') });
    log(`built ${artifacts.installer}`);
    log(`built ${artifacts.portable}`);

    // The application itself, not the folders it was packed from. Its own `--selftest` starts the
    // three services out of `resources\vendor`, so the resources tree, the asar and the preload are
    // proven here rather than on a user's machine after publication.
    stage = 'gate';
    const gateData = mkdtempSync(join(tmpdir(), 'skipparr-gate-'));
    log(`starting ${artifacts.exe} --selftest`);
    try {
      const proven = await gateBuilt({ exe: artifacts.exe, data: gateData });
      if (proven.code !== 0) {
        const said = lastLine(proven);
        throw new ReleaseError('gate', `${artifacts.exe} exited ${proven.code}${said === '' ? '' : ` (${said})`}`);
      }
    } finally {
      rmSync(gateData, { recursive: true, force: true });
    }
    log('gate ok - the packaged application started all three services');

    stage = 'pin';
    writeFileSync(pinFile, `${JSON.stringify(nextPin, null, 2)}\n`, 'utf8');
    // The repository's own notices are the pin rendered - `test/notices.test.js` compares them byte for
    // byte - so the writer that moves the pin moves the claim with it. Left behind, the first published
    // release turned the suite red on `main` for naming the versions it had just replaced.
    writeFileSync(noticesFile, noticesText(nextPin), 'utf8');
    // The changelog heading is part of the release, not a follow-up: a tag whose page says 0.1.2
    // while the tree still files those lines under Unreleased is a repository that disagrees with
    // its own release. It moves in the same commit that stages the pin.
    if (changelogBefore !== null) {
      writeFileSync(
        changelogFile,
        movedChangelog(changelogBefore.toString('utf8'), { version: released, day: dayOf(clock()) }),
        'utf8',
      );
    }
    // The list the suite reads back. It is written here, beside the changelog, because both are
    // claims about the same tag: a heading nobody can download and a download with no heading are
    // the two halves of the defect this file was added to catch.
    if (releasesBefore !== null) {
      writeFileSync(
        releasesFile,
        releasedList(releasesBefore.toString('utf8'), { version: released, day: dayOf(clock()) }),
        'utf8',
      );
      // And the shell names it, so the file that carries the version also says which version a
      // person can install. Written from the version this run releases rather than re-read from the
      // list, because the list was just written from that same number.
      writeFileSync(shellFile, `${JSON.stringify({ ...shell, version: released, released }, null, 2)}\n`, 'utf8');
    }
    log(`pinned ${named}, generated ${nextPin.generated}`);
  } catch (error) {
    writeFileSync(shellFile, shellBefore);
    writeFileSync(pinFile, pinBefore);
    if (changelogBefore !== null) writeFileSync(changelogFile, changelogBefore);
    if (noticesBefore === null) rmSync(noticesFile, { force: true });
    else writeFileSync(noticesFile, noticesBefore);
    if (releasesBefore === null) rmSync(releasesFile, { force: true });
    else writeFileSync(releasesFile, releasesBefore);
    throw error instanceof ReleaseError ? error : new ReleaseError(stage, `stopped (${error.message})`);
  } finally {
    rmSync(data, { recursive: true, force: true });
  }

  const sha = await commit({
    files: [
      'upstream.json',
      'package.json',
      NOTICES,
      ...(changelogBefore === null ? [] : ['CHANGELOG.md']),
      ...(releasesBefore === null ? [] : [RELEASES]),
    ],
    message: `chore(release): pin ${named} and bump to ${released}`,
  });
  log(`committed ${sha}`);

  const files = [artifacts.installer, artifacts.portable, artifacts.feed];
  const published = await publish({
    tag: `v${released}`,
    title: `Skipparr ${released}`,
    target: sha,
    // The digests come from the bytes this run built and gated, so the page a person checks a
    // download against cannot name a hash that was typed by hand.
    notes: releaseNotes({
      version: released,
      pin: nextPin,
      digests: files.map((file) => ({ name: basename(file), sha256: digest(file) })),
    }),
    files,
  });
  log(`published v${released} at ${sha}`);

  return { version: released, pin: nextPin, artifacts, sha, published };
}

/** `radarr` as the notes write it: the program's own name rather than a slug. */
function displayName(service) {
  return `${service.charAt(0).toUpperCase()}${service.slice(1)}`;
}

/**
 * The body a release publishes: the version being released, then each bundled program with its
 * repository, the version it is pinned to, the upstream commit behind it and the licence it
 * travels under.
 *
 * The commit is the source offer these notes answer - it is the corresponding source of that
 * program - which is why a pin short of a service is a refusal here rather than a shorter body.
 * Notes that omit a service offer nothing for the program they leave out.
 */
export function releaseNotes({ version, pin, digests = [] }) {
  if (typeof version !== 'string' || !VERSION.test(version)) {
    throw new ReleaseError('version', `is not three dotted numbers (${version})`);
  }

  const pinned = validatePin(pin);
  const lines = [
    `# Skipparr ${version}`,
    '',
    'Bundles three upstream programs, unmodified, each under its own licence:',
    '',
  ];

  for (const service of SERVICES) {
    const app = pinned.apps[service];
    lines.push(
      `## ${displayName(service)}`,
      '',
      `- Repository: https://github.com/${app.repo}`,
      `- Version: ${app.version}`,
      `- Source commit: ${app.commit}`,
      `- Windows archive: ${app.asset}`,
      '- Licence: GPL-3.0',
      '',
    );
  }

  if (Array.isArray(digests) && digests.length > 0) {
    lines.push('## Files', '');
    for (const entry of digests) {
      const wellFormed =
        typeof entry?.name === 'string' && typeof entry?.sha256 === 'string' && /^[0-9a-f]{64}$/.test(entry.sha256);
      if (!wellFormed) {
        throw new ReleaseError('digests', `named ${JSON.stringify(entry)} instead of a file name and a sha256`);
      }
      lines.push(`- \`${entry.name}\` - sha256 \`${entry.sha256}\``);
    }
    lines.push('');
  }

  lines.push(
    'The corresponding source of each program is the commit named above it, which is the source',
    'offer these notes answer.',
    '',
    // `docs/plan.md` settled signing on 2026-12-31: the build ships unsigned until the repository
    // has enough GitHub stars for a SignPath approval. This paragraph is what changes if that
    // approval ever lands, so it states what the bytes are rather than promising what they are
    // not: Windows says it anyway, and this says it first.
    'This build is unsigned: neither the installer nor the portable zip carries a code-signing',
    'certificate, so Windows may warn on the first run. Every signing option priced was exorbitantly',
    'expensive, so Skipparr ships unsigned until the project earns a SignPath approval; a',
    'certificate becomes worth buying on that day and not before.',
    '',
    'Skipparr is not affiliated with, endorsed by, or supported by the Radarr, Sonarr or Prowlarr',
    'projects.',
  );

  return `${lines.join('\n')}\n`;
}

/**
 * What a release would do, as lines, with nothing written.
 *
 * The same six stages walked without them: the movement the feeds reported, the three archives
 * it would download, the two artefact names it would build from the bumped version, the executable
 * it would start with `--selftest`, and the notes it would publish. It is how a person checks the
 * pipeline on a machine that must not publish, so the pin and the shell version are read and
 * neither is written - the only thing this function produces is text.
 *
 * The digests in those notes are measured from the artefacts already under `build/artifacts` when
 * they carry the version being released, and named as pending when they do not: a dry run has not
 * built anything, and a hash of a file that is not there is a number somebody would have to type.
 */
export function dryRun({
  root,
  pin,
  moved = [],
  version = null,
  clock = () => new Date(),
  digest = digestFile,
  out = join(root, 'build', 'artifacts'),
}) {
  const shell = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const released = version === null ? bumpVersion(shell.version) : namedVersion(version, { shell: shell.version });
  const nextPin =
    version === null
      ? writtenPin(pin, moved, { generated: dayOf(clock()) })
      : keptPin(pin, { generated: dayOf(clock()) });
  const built = artifactsFor({ version: released });
  const changed = new Set(moved.map((entry) => entry.service));
  const shipped = [join(out, built.installer), join(out, built.portable)];
  const present = shipped.map((file) => ({ file, bytes: readOrNull(file) })).filter((entry) => entry.bytes !== null);
  const digests = present.map((entry) => ({ name: basename(entry.file), sha256: digest(entry.file) }));

  const lines = [
    `would release ${released} (the shell says ${shell.version}), pin generated ${nextPin.generated}`,
    `would download ${SERVICES.length} pinned archives:`,
  ];

  for (const service of SERVICES) {
    const app = nextPin.apps[service];
    lines.push(`  ${service.padEnd(9)}${app.asset}${changed.has(service) ? '  (moved)' : ''}`);
  }

  lines.push(
    'would build:',
    `  ${built.installer}`,
    `  ${built.portable}`,
    'would start, before anything is published:',
    `  ${join(UNPACKED, 'Skipparr.exe')} --selftest`,
    ...(digests.length === 0
      ? [`sha256 is computed from the built bytes: no ${released} artefact is in ${out} yet`]
      : []),
    'would publish these notes:',
    '',
  );
  lines.push(releaseNotes({ version: released, pin: nextPin, digests }).trimEnd());

  return { version: released, pin: nextPin, artifacts: { installer: built.installer, portable: built.portable }, lines };
}

/** A child's exit code and its output, kept for the refusal when the code is not zero. */
function runChild(run, argv) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = run(argv[0], argv.slice(1), { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (error) {
      reject(new ReleaseError(argv[0], `could not be started (${error.message})`));
      return;
    }

    let stdout = '';
    let stderr = '';
    child.on('error', (error) => reject(new ReleaseError(argv[0], `could not be started (${error.message})`)));
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

/** Run one command, or refuse with the tool's name and its last few lines of stderr. */
async function runOrRefuse(run, argv) {
  const { code, stdout, stderr } = await runChild(run, argv);
  if (code !== 0) {
    const tail = stderr.trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' | ');
    throw new ReleaseError(argv[0], `exited ${code} on \`${argv.slice(1, 4).join(' ')}\`${tail === '' ? '' : ` (${tail})`}`);
  }

  return stdout;
}

/** The last line a child printed that says anything, stderr first because that is where a refusal lands. */
function lastLine({ stdout = '', stderr = '' } = {}) {
  const lines = (text) => text.trim().split(/\r?\n/).map((line) => line.trim()).filter(Boolean);

  return lines(stderr).at(-1) ?? lines(stdout).at(-1) ?? '';
}

/** How long the packaged gate may take before the run stops waiting for it. */
export const GATE_TIMEOUT_MS = 15 * 60 * 1000;

/**
 * The refusal a gate that never started earns: a build that produced no executable is named as
 * that, and anything else that refused the spawn keeps its own reason.
 */
function missingExecutable(exe, error) {
  if (error.code === 'ENOENT') {
    return new ReleaseError('gate', `the build produced no ${exe}, so there is no application to prove`);
  }

  return new ReleaseError('gate', `could not be started (${error.message})`);
}

/**
 * The application's own gate: `Skipparr.exe --selftest`, spawned and read.
 *
 * The tree stage proves the binaries; this one proves the thing a person downloads, whose
 * `resources\` carry the vendor tree, the manifest and the asar the tree stage never touched. It is
 * a child rather than an import because the application is an Electron executable and this file is
 * Node: the only thing the parent can read is what it prints and the code it exits with.
 *
 * Both streams are streamed into `log` as they arrive, so a gate that hangs or dies leaves the
 * run's console holding the reason rather than a silent ten minutes. The wait is bounded - three
 * services on a cold runner is minutes, not hours - and a child that outlives the bound is killed and
 * named, because a gate nobody can stop is worse than a red one. The executable that cannot be
 * started is a refusal in place of the spawn - `ENOENT` from `run` itself, read as the one failure
 * it is rather than asked for beforehand - because the build that produced no application is the
 * failure, not the shell that says so.
 */
export function packagedGate({ run = spawnProcess, timeout = GATE_TIMEOUT_MS, log = () => {} } = {}) {
  return ({ exe, data }) =>
    new Promise((resolve, reject) => {
      if (typeof exe !== 'string' || exe === '') {
        reject(new ReleaseError('gate', 'was given no executable to start, so the build was never proven'));
        return;
      }

      let child;
      try {
        child = run(exe, ['--selftest', '--data', data], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      } catch (error) {
        reject(missingExecutable(exe, error));
        return;
      }

      let stdout = '';
      let stderr = '';
      let settled = false;

      // Not unref'd: the bound is what keeps a run waiting for an answer instead of letting the event
      // loop drain underneath it, which is what the suite caught as "promise still pending".
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.kill();
        reject(new ReleaseError('gate', `did not answer within ${Math.round(timeout / 1000)}s, so nothing is published`));
      }, timeout);

      const keep = (into) => (chunk) => {
        const text = String(chunk);
        if (into === 'out') stdout += text;
        else stderr += text;
        log(text.trimEnd());
      };

      child.stdout.on('data', keep('out'));
      child.stderr.on('data', keep('err'));
      child.on('error', (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(missingExecutable(exe, error));
      });
      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      });
    });
}

/**
 * Whether the remote already carries a tag, asked before anything is downloaded.
 *
 * `gh release create` refuses a tag that exists too, but by then the pin is committed and pushed,
 * and a refusal after the commit is the state this pipeline exists to avoid. One `git ls-remote` is
 * cheaper than that state, so the question is asked first.
 */
export function remoteTag({ run = spawnProcess } = {}) {
  return async (tag) => {
    const out = await runOrRefuse(run, ['git', 'ls-remote', '--tags', 'origin', tag]);
    return out.trim() !== '';
  };
}

/**
 * The identity a release commit carries: this repository's own, passed rather than configured.
 *
 * A GitHub runner has no git identity at all, so `git commit` there fails with "unable to auto-detect
 * email address" - which is where run 50709497637 stopped, one stage after both artefacts were built.
 * The release commit is the record of what this repository published, so it carries the name and the
 * address every other commit here carries.
 */
export const COMMITTER = { name: 'seven-lynx', email: 'j.s.coleman00@gmail.com' };

/**
 * The commit the pin and the version land as: one commit, staged by path, pushed to the branch
 * the run is on, and read back as a sha so the tag can name it rather than whatever the remote
 * happens to head at tag time.
 */
export function gitCommit({ run = spawnProcess, who = COMMITTER } = {}) {
  return async ({ files, message }) => {
    await runOrRefuse(run, ['git', 'add', '--', ...files]);
    await runOrRefuse(run, [
      'git',
      '-c',
      `user.name=${who.name}`,
      '-c',
      `user.email=${who.email}`,
      'commit',
      '-m',
      message,
    ]);
    const sha = (await runOrRefuse(run, ['git', 'rev-parse', 'HEAD'])).trim();
    await runOrRefuse(run, ['git', 'push']);

    return sha;
  };
}

/**
 * The one call that makes a release public: `gh release create` at the commit this run made,
 * with the notes and both artefacts.
 *
 * Spawned rather than imported, the way the builder is, because it is a tool with its own
 * process and its own credential: `GH_TOKEN` arrives in the workflow's environment and this
 * repository never holds one. `--target` is the sha and not the default branch, so a merge that
 * lands between the commit and the tag cannot be the thing a release names.
 */
export function ghRelease({ run = spawnProcess } = {}) {
  return async ({ tag, title, target, notes, files }) => {
    const scratch = mkdtempSync(join(tmpdir(), 'skipparr-notes-'));
    try {
      const body = join(scratch, 'notes.md');
      writeFileSync(body, notes, 'utf8');

      const out = await runOrRefuse(run, [
        'gh',
        'release',
        'create',
        tag,
        '--title',
        title,
        '--target',
        target,
        '--notes-file',
        body,
        ...files,
      ]);

      return out.trim();
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  };
}

/**
 * The CLI: `node scripts/release.mjs --publish` is the release job, `--dry-run` prints what it
 * would do, and `--first <version>` is the one release a pin nobody has moved can still take.
 */
async function main(argv) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const dry = argv.includes('--dry-run');
  const at = argv.indexOf('--first');
  const first = at === -1 ? null : argv[at + 1];

  if (!dry && !argv.includes('--publish')) {
    console.error('usage: node scripts/release.mjs --publish | --dry-run [--first <version>]');
    process.exitCode = 2;
    return;
  }
  if (at !== -1 && (typeof first !== 'string' || first === '' || first.startsWith('--'))) {
    console.error('usage: node scripts/release.mjs --publish | --dry-run [--first <version>]');
    process.exitCode = 2;
    return;
  }

  try {
    const pin = readPin(join(root, 'upstream.json'));
    // A first release is not a comparison. The pin is current because nothing was ever released,
    // so the feeds are not read at all and the gate is the only thing that decides.
    const { moved } =
      first === null ? await watchFeeds(pin, { get: feedClient(), log: (line) => console.log(line) }) : { moved: [] };

    if (first === null && moved.length === 0) {
      console.log('nothing moved, so nothing is published');
      return;
    }

    if (dry) {
      for (const line of dryRun({ root, pin, moved, version: first }).lines) console.log(line);
      return;
    }

    await runRelease({
      root,
      pin,
      moved,
      version: first,
      build: (manifest, options) =>
        buildArtifacts(manifest, {
          ...options,
          electronDist: installedElectron(root),
          builder: electronBuilder({ root, log: (text) => process.stderr.write(text) }),
        }),
      commit: gitCommit(),
      publish: ghRelease(),
      exists: remoteTag(),
      log: (line) => console.log(line),
    });
  } catch (error) {
    if (!(error instanceof ReleaseError) && !(error instanceof PinError)) throw error;
    console.error(`refused: ${error.message}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2));
}
