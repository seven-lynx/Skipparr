import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  SERVICES,
  UNMOVED,
  WatchError,
  latestRelease,
  latestUrl,
  pinFromRelease,
  readPin,
  watchFeeds,
} from '../scripts/upstream.mjs';

/**
 * The watcher, driven by a client this file answers for.
 *
 * Nothing here reaches GitHub. Radarr's real `releases/latest` is the recording in
 * `test/fixtures/`, and the other two feeds are built from the pin itself, so "unmoved" is a
 * payload that parses back to the entry the pin already carries rather than a payload chosen to
 * agree with a hand-written expectation. What is left to prove is the judgement: which feeds
 * moved, what the run prints, and the exit code a schedule reads.
 */

/** The real pin, read fresh per test: a cached copy would hide an edit made mid-run. */
function pin() {
  return readPin(new URL('../upstream.json', import.meta.url));
}

/** Radarr's `releases/latest`, as GitHub returned it on 2026-12-11. */
function recording() {
  return JSON.parse(readFileSync(new URL('fixtures/release.json', import.meta.url), 'utf8'));
}

/** A latest-release payload that parses to the entry the pin already carries, optionally edited. */
function payloadFor(app, edit = () => {}) {
  const payload = {
    tag_name: `v${app.version}`,
    target_commitish: app.commit,
    assets: [
      {
        name: app.asset,
        size: 512,
        digest: `sha256:${app.sha256}`,
        browser_download_url: `https://example.invalid/${app.asset}`,
      },
    ],
  };
  edit(payload);
  return payload;
}

/** A payload one patch ahead of the pin: tag, archive name and digest move together. */
function nextRelease(app) {
  const numbers = app.version.split('.').map(Number);
  const version = [...numbers.slice(0, -1), numbers.at(-1) + 1].join('.');
  const asset = app.asset.replace(app.version, version);

  return payloadFor(app, (payload) => {
    payload.tag_name = `v${version}`;
    payload.assets[0] = { ...payload.assets[0], name: asset, digest: `sha256:${'b'.repeat(64)}` };
  });
}

/** A client that answers each repository from a map and records the URLs it was asked for. */
function feeds(answers) {
  const urls = [];

  async function get(url) {
    urls.push(url);
    const repo = url.replace('https://api.github.com/repos/', '').replace('/releases/latest', '');
    const answer = answers[repo];

    return answer === undefined
      ? new Response('{"message":"Not Found"}', { status: 404 })
      : new Response(JSON.stringify(answer), { status: 200 });
  }

  return { get, urls };
}

/** Every feed answering with the pin's own entry, keyed by repository. */
function unmoved() {
  const current = pin();
  const answers = {};

  for (const service of SERVICES) {
    const app = current.apps[service];
    answers[app.repo] = payloadFor(app);
  }

  return answers;
}

test("the URL is the repository's latest release, derived from the pin", () => {
  assert.equal(latestUrl({ repo: 'Radarr/Radarr' }), 'https://api.github.com/repos/Radarr/Radarr/releases/latest');
});

test('an unmoved pin exits 3, prints nothing and names nothing', async () => {
  const lines = [];
  const { moved, code } = await watchFeeds(pin(), { get: feeds(unmoved()).get, log: (line) => lines.push(line) });

  assert.deepEqual(moved, [], 'nothing moved, so nothing is named');
  assert.equal(code, UNMOVED);
  assert.equal(UNMOVED, 3, "the schedule compares the watcher's exit code to 3");
  assert.deepEqual(lines, [], 'a quiet run says nothing, so a run that speaks means something');
});

test('one moved tag exits 0 and is named with the fields that moved', async () => {
  const current = pin();
  const answers = unmoved();
  answers[current.apps.sonarr.repo] = nextRelease(current.apps.sonarr);
  const lines = [];

  const { moved, code } = await watchFeeds(current, { get: feeds(answers).get, log: (line) => lines.push(line) });

  assert.equal(code, 0);
  assert.deepEqual(moved.map((entry) => entry.service), ['sonarr'], 'only the feed that moved');
  assert.equal(moved[0].from.version, current.apps.sonarr.version);
  assert.notEqual(moved[0].to.version, current.apps.sonarr.version);
  assert.deepEqual(moved[0].fields, ['version', 'asset', 'sha256']);
  assert.match(lines.join('\n'), /sonarr\s+4\.0\.20\.3014 -> 4\.0\.20\.3015/);
});

test('a movement across a known /api boundary is warned before the pin is written', async () => {
  const current = pin();
  const answers = unmoved();
  const app = current.apps.sonarr;
  const version = '5.0.0.3190';
  answers[app.repo] = payloadFor(app, (payload) => {
    payload.tag_name = `v${version}`;
    payload.assets[0] = {
      ...payload.assets[0],
      name: `Sonarr.develop.${version}.win-x64.zip`,
      digest: `sha256:${'d'.repeat(64)}`,
    };
  });
  const lines = [];

  const { moved, code } = await watchFeeds(current, { get: feeds(answers).get, log: (line) => lines.push(line) });

  assert.equal(code, 0);
  assert.equal(moved[0].service, 'sonarr');
  assert.match(lines.join('\n'), /warn\s+sonarr\s+4\.0\.20\.3014 -> 5\.0\.0\.3190 crosses \/api v3 -> v5/);
});

test('a latest-release payload marked prerelease is refused rather than read as a pin', async () => {
  const app = pin().apps.sonarr;
  const payload = payloadFor(app, (release) => {
    release.prerelease = true;
  });

  await assert.rejects(
    latestRelease('sonarr', app, { get: async () => new Response(JSON.stringify(payload), { status: 200 }) }),
    (error) => {
      assert.ok(error instanceof WatchError);
      assert.match(error.message, /prerelease/);
      return true;
    },
  );
});

test('a re-published archive under an unchanged tag is a movement too', async () => {
  const current = pin();
  const answers = unmoved();
  answers[current.apps.radarr.repo] = payloadFor(current.apps.radarr, (payload) => {
    payload.assets[0].digest = `sha256:${'c'.repeat(64)}`;
  });

  const { moved, code } = await watchFeeds(current, { get: feeds(answers).get });

  assert.equal(code, 0);
  assert.deepEqual(moved[0].fields, ['sha256'], 'the bytes moved, so the pin has to');
  assert.equal(moved[0].to.asset, current.apps.radarr.asset);
});

test('the recorded payload reads as the entry it records', async () => {
  const app = pin().apps.radarr;
  const payload = recording();

  const recorded = await latestRelease('radarr', app, {
    get: async () => new Response(JSON.stringify(payload), { status: 200 }),
  });

  // The recording is a real payload, not this pin's version: what the case proves is that the watcher
  // reads one through the one parser, which is what makes a movement a movement.
  assert.deepEqual(recorded, pinFromRelease(app.repo, payload));
});

test("the three repositories are asked once each, in the pin's order", async () => {
  const client = feeds(unmoved());
  const current = pin();

  await watchFeeds(current, { get: client.get });

  assert.deepEqual(
    client.urls,
    SERVICES.map((service) => latestUrl(current.apps[service])),
  );
});

test('a feed that refuses is a WatchError naming the service, and stops the run', async () => {
  const current = pin();
  const answers = unmoved();
  delete answers[current.apps.prowlarr.repo];

  await assert.rejects(
    watchFeeds(current, { get: feeds(answers).get }),
    (error) => {
      assert.ok(error instanceof WatchError, `refused with ${error?.name}: ${error?.message}`);
      assert.match(
        error.message,
        /^prowlarr: https:\/\/api\.github\.com\/repos\/Prowlarr\/Prowlarr\/releases\/latest answered HTTP 404$/,
      );
      return true;
    },
  );
});

test('a client that cannot reach the feed is a WatchError, not an unhandled rejection', async () => {
  await assert.rejects(
    watchFeeds(pin(), {
      get: async () => {
        throw new Error('getaddrinfo ENOTFOUND api.github.com');
      },
    }),
    /^WatchError: radarr: https:\/\/api\.github\.com\/repos\/Radarr\/Radarr\/releases\/latest could not be reached \(getaddrinfo ENOTFOUND/,
  );
});

test('a payload this pin cannot read is a WatchError, not a raw parse failure', async () => {
  const app = pin().apps.radarr;
  const payload = payloadFor(app, (release) => {
    release.assets[0].digest = 'md5:d41d8cd98f00b204e9800998ecf8427e';
  });

  await assert.rejects(
    latestRelease('radarr', app, { get: async () => new Response(JSON.stringify(payload), { status: 200 }) }),
    (error) => {
      assert.ok(error instanceof WatchError, `refused with ${error?.name}: ${error?.message}`);
      assert.match(error.message, /published a release this pin cannot read \(digest is md5, not sha256\)/);
      return true;
    },
  );
});
