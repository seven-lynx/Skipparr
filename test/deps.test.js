import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  DepsError,
  REPO,
  checkElectron,
  compareVersions,
  latestElectron,
  latestUrl,
  pinnedElectron,
} from '../scripts/deps.mjs';

/**
 * Electron's own feed, answered by this file.
 *
 * Nothing here reaches GitHub. The recording in `test/fixtures/` is what `releases/latest` returned on
 * 2026-12-30, and every other payload is that recording with one field moved, so "current" is a feed
 * that agrees with `package.json` rather than a string chosen to match an expectation. What is left to
 * prove is the judgement: which of the three states the pin is in, what the run prints, and the exit
 * code a schedule reads.
 *
 * A test that needs a newer release than the pin derives it rather than spelling it, because a spelled
 * version stops being newer the day the pin catches up - which is how this file broke on the step that
 * took `45.8.3`.
 */

/** The pin, read fresh per test: a cached copy would hide an edit made mid-run. */
function pkg() {
  return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
}

/** A `package.json` pinning `version`, and nothing else about it changed. */
function pinning(version) {
  const current = pkg();
  return { ...current, devDependencies: { ...current.devDependencies, electron: version } };
}

/** Electron's `releases/latest`, as GitHub returned it on 2026-12-30. */
function recording() {
  return JSON.parse(readFileSync(new URL('fixtures/electron-release.json', import.meta.url), 'utf8'));
}

/** A payload whose tag is `version`: the recording with its one moving field replaced. */
function release(version, published = '2026-12-18T04:10:59Z') {
  return { ...recording(), tag_name: `v${version}`, published_at: published };
}

/** One patch above a version, so a payload is newer than the pin without spelling a number. */
function newer(version) {
  const [major, minor, patch] = version.split('.').map(Number);
  return `${major}.${minor}.${patch + 1}`;
}

/** A client that answers one payload, and records the URLs it was asked for. */
function feed(answer, { status = 200 } = {}) {
  const urls = [];

  async function get(url) {
    urls.push(url);
    return new Response(JSON.stringify(answer), { status });
  }

  return { get, urls };
}

test("the URL is Electron's latest release, derived from the one constant", () => {
  assert.equal(REPO, 'electron/electron');
  assert.equal(latestUrl(), 'https://api.github.com/repos/electron/electron/releases/latest');
});

test('the pin is a version, and a range is refused rather than resolved', () => {
  assert.equal(pinnedElectron(pkg()), pkg().devDependencies.electron);

  for (const refused of ['^45.8.0', '~45.8.0', 'latest', 45.8, undefined]) {
    assert.throws(
      () => pinnedElectron({ devDependencies: { electron: refused } }),
      (error) => error instanceof DepsError && /is not a version/.test(error.message),
      `${JSON.stringify(refused)} must be refused`,
    );
  }
});

test('three dotted numbers compare as numbers, not as strings', () => {
  assert.equal(compareVersions('45.8.10', '45.8.9'), 1, 'a string comparison would order these the other way');
  assert.equal(compareVersions('45.8.0', '45.8.2'), -1);
  assert.equal(compareVersions('46.0.0', '45.9.9'), 1);
  assert.equal(compareVersions('45.8.2', '45.8.2'), 0);
});

test('the recorded payload reads as the release GitHub published', async () => {
  assert.deepEqual(await latestElectron({ get: feed(recording()).get }), {
    version: pinnedElectron(pkg()),
    published: '2026-12-30',
  });
});

test('a feed at the pin is current, says so, and exits 0', async () => {
  const pinned = pinnedElectron(pkg());
  const answer = await checkElectron(pkg(), { get: feed(release(pinned)).get });

  assert.equal(answer.state, 'current');
  assert.equal(answer.code, 0);
  assert.match(answer.line, new RegExp(`electron\\s+${pinned.replaceAll('.', '\\.')}\\s+is the latest release`));
});

test('a newer patch is behind, names both versions, and exits 1', async () => {
  const pinned = pinnedElectron(pkg());
  const latest = newer(pinned);
  const answer = await checkElectron(pkg(), { get: feed(release(latest)).get });

  assert.equal(answer.state, 'behind');
  assert.equal(answer.code, 1, 'a pin older than the browser it ships is a red run');
  assert.match(answer.line, new RegExp(`${pinned.replaceAll('.', '\\.')} -> ${latest}`));
  assert.match(answer.line, /so the pin is older than the feed$/);
});

test('a minor bump outranks a patch, so the month is not called green', async () => {
  const [major] = pinnedElectron(pkg()).split('.');
  const answer = await checkElectron(pkg(), { get: feed(release(`${Number(major) + 1}.0.0`)).get });

  assert.equal(answer.state, 'behind');
  assert.equal(answer.code, 1);
});

test('a hand bump the feed has not published is ahead, and is not a failure', async () => {
  const pinned = pinnedElectron(pkg());
  const taken = newer(pinned);
  const answer = await checkElectron(pinning(taken), { get: feed(release(pinned)).get });

  assert.equal(answer.state, 'ahead');
  assert.equal(answer.code, 0, 'the bump is already taken, so nothing is owed');
  assert.match(answer.line, new RegExp(`is ahead of the feed's ${pinned.replaceAll('.', '\\.')}`));
});

test('a feed that refuses is a DepsError naming the URL, not an unhandled rejection', async () => {
  await assert.rejects(
    latestElectron({ get: feed({ message: 'Not Found' }, { status: 404 }).get }),
    (error) => {
      assert.ok(error instanceof DepsError, `refused with ${error?.name}: ${error?.message}`);
      assert.match(
        error.message,
        /^https:\/\/api\.github\.com\/repos\/electron\/electron\/releases\/latest answered HTTP 404$/,
      );
      return true;
    },
  );
});

test('a client that cannot reach the feed is a DepsError', async () => {
  await assert.rejects(
    latestElectron({
      get: async () => {
        throw new Error('getaddrinfo ENOTFOUND api.github.com');
      },
    }),
    /^DepsError: https:\/\/api\.github\.com\/repos\/electron\/electron\/releases\/latest could not be reached \(getaddrinfo ENOTFOUND/,
  );
});

test('bytes that are not JSON are a DepsError, and so is a tag that is not a version', async () => {
  await assert.rejects(
    latestElectron({ get: async () => new Response('<html>rate limited</html>', { status: 200 }) }),
    /answered bytes that are not JSON/,
  );

  await assert.rejects(
    latestElectron({ get: feed({ ...recording(), tag_name: 'nightly' }).get }),
    /answered a tag this module cannot read \("nightly"\)/,
  );
});

test('a release that is not published yet is refused rather than read', async () => {
  for (const field of ['draft', 'prerelease']) {
    await assert.rejects(
      latestElectron({ get: feed({ ...release('46.0.0'), [field]: true }).get }),
      /answered a release that is not published yet/,
      `${field} is not a release a cadence check can answer with`,
    );
  }
});

test('the read asks one URL, once', async () => {
  const client = feed(release(pinnedElectron(pkg())));

  await checkElectron(pkg(), { get: client.get });
  assert.deepEqual(client.urls, [latestUrl()]);
});
