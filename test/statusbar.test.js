import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  OFF,
  SERVICES,
  UNKNOWN,
  barMarkup,
  dotFor,
  statusEntries,
  versionFor,
} from '../app/renderer/status.js';

/**
 * The reports below are the shapes `app/services/status.mjs` returns: `systemStatus` answers
 * `{ version, health }` with the issues the service names itself, FlareSolverr's toggle-off
 * slot is `{ enabled: false }`, and a service that never answered is `null` - the same split
 * the polling makes. Nothing here imports the HTTP module; the strip only ever sees its
 * finished shapes, which is why its formatting is testable at all.
 */

/** The four services, each healthy, with the versions their own answer carried. */
const ALL_GOOD = {
  radarr: { version: '7.0.3.10918', health: [] },
  sonarr: { version: '4.8.8.29101', health: [] },
  prowlarr: { version: '1.35.4.2490', health: [] },
  flaresolverr: { version: '3.5.2', health: [] },
};

test('four reports yield four dots and four versions, in strip order', () => {
  const entries = statusEntries(ALL_GOOD);

  assert.deepEqual(
    entries.map((entry) => entry.id),
    ['radarr', 'sonarr', 'prowlarr', 'flaresolverr'],
  );
  assert.deepEqual(
    SERVICES.map((service) => service.id),
    ['radarr', 'sonarr', 'prowlarr', 'flaresolverr'],
  );
  assert.deepEqual(
    entries.map((entry) => entry.dot),
    ['ok', 'ok', 'ok', 'ok'],
  );
  assert.deepEqual(
    entries.map((entry) => entry.version),
    ['7.0.3.10918', '4.8.8.29101', '1.35.4.2490', '3.5.2'],
    'the versions the services reported, not the pin',
  );
});

test('the strip order is the bar\'s, not the order the reports were keyed in', () => {
  const scrambled = {
    flaresolverr: ALL_GOOD.flaresolverr,
    prowlarr: ALL_GOOD.prowlarr,
    sonarr: ALL_GOOD.sonarr,
    radarr: ALL_GOOD.radarr,
  };

  assert.deepEqual(
    statusEntries(scrambled).map((entry) => entry.id),
    SERVICES.map((service) => service.id),
  );
});

test('a service that has not answered reads down, not a green dot', () => {
  const entries = statusEntries({ radarr: ALL_GOOD.radarr, sonarr: null });
  const silent = entries.find((entry) => entry.id === 'sonarr');

  assert.equal(silent.dot, 'error', 'no answer counts as down');
  assert.equal(silent.version, UNKNOWN);
  assert.equal(silent.label, 'Sonarr', 'the slot is named, never dropped from the strip');

  // No reports at all - before the first poll - is four down slots, not three.
  assert.equal(statusEntries({}).filter((entry) => entry.dot === 'error').length, 4);
  assert.equal(statusEntries().length, 4, 'called with nothing at all is still the full strip');
});

test('FlareSolverr is dim off while its toggle is disabled, and down when it should be up', () => {
  const off = statusEntries({ ...ALL_GOOD, flaresolverr: { enabled: false } });
  const slot = off.find((entry) => entry.id === 'flaresolverr');

  assert.equal(slot.dot, OFF);
  assert.equal(slot.version, UNKNOWN);
  assert.equal(slot.label, 'FlareSolverr');

  const html = barMarkup(off);
  assert.equal(html.split('class="service"').length - 1, 4, 'four slots, one of them dim');
  assert.match(html, /data-service="flaresolverr"[^>]*>.*dot-off/s);

  const down = statusEntries({ ...ALL_GOOD, flaresolverr: null });
  assert.equal(down.find((entry) => entry.id === 'flaresolverr').dot, 'error', 'enabled but silent is down');
});

test('the service\'s own issues decide the dot, and only its named severities escalate', () => {
  assert.equal(dotFor({ version: '1', health: [{ source: 'x', type: 'error', message: '' }] }), 'error');
  assert.equal(dotFor({ version: '1', health: [{ source: 'x', type: 'warning', message: '' }] }), 'warn');
  assert.equal(dotFor({ version: '1', health: [{ source: 'x', type: 'info', message: '' }] }), 'ok');
  assert.equal(dotFor({ version: '1', health: [{ source: 'x', type: 'Error', message: '' }] }), 'error');

  // An issue type the product has not heard of is not an error: inventing one would make the
  // strip cry wolf the day an upstream adds a severity.
  assert.equal(dotFor({ version: '1', health: [{ source: 'x', type: 'critical', message: '' }] }), 'ok');

  // Error outranks warning when a service reports both.
  const both = { version: '1', health: [{ type: 'warning' }, { type: 'error' }] };
  assert.equal(dotFor(both), 'error');

  // No report and an unreadable report are both down, never a neutral placeholder.
  assert.equal(dotFor(null), 'error');
  assert.equal(dotFor(undefined), 'error');
  assert.equal(dotFor({ version: '1', health: 'IndexerRssCheck' }), 'error');
  assert.equal(dotFor({ enabled: false }, 'flaresolverr'), OFF);
  assert.equal(dotFor({ enabled: false }, 'radarr'), 'error', 'only FlareSolverr has an off state');
});

test('a reachable service with no usable version still reads unknown in the version slot', () => {
  assert.equal(versionFor({ version: '7.0.3.10918', health: [] }), '7.0.3.10918');
  assert.equal(versionFor({ version: '  4.8.8.29101  ', health: [] }), '4.8.8.29101', 'trimmed, not decorated');
  assert.equal(versionFor({ version: '', health: [] }), UNKNOWN);
  assert.equal(versionFor({ version: '   ', health: [] }), UNKNOWN);
  assert.equal(versionFor({ version: null, health: [] }), UNKNOWN);
  assert.equal(versionFor({ enabled: false }), UNKNOWN);
  assert.equal(versionFor(null), UNKNOWN);
});

test('the strip markup carries every slot, its dot state, and its version', () => {
  const html = barMarkup(statusEntries({ ...ALL_GOOD, prowlarr: null }));

  assert.equal(html.split('class="service"').length - 1, 4, 'four slots, even with one silent');
  assert.match(html, /data-service="prowlarr"[^>]*>.*dot-error/s);
  assert.match(html, /<span class="version">7\.0\.3\.10918<\/span>/);
  assert.match(html, /<span class="version">3\.5\.2<\/span>/);
  assert.match(html, /<span class="version">unknown<\/span>/);
});

test('service strings are escaped, so a version can never close the tag it lives in', () => {
  const hostile = { version: '<img src=x onerror=alert(1)>', health: [] };
  const html = barMarkup(statusEntries({ radarr: hostile }));

  assert.ok(!html.includes('<img'), 'the raw tag never reaches the markup');
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

test('the status strip is rendered at the top, above the tab strip, and stays clear of a view', () => {
  const page = readFileSync(new URL('../app/renderer/index.html', import.meta.url), 'utf8');

  const statusAt = page.indexOf('id="statusbar"');
  const stripAt = page.indexOf('id="strip"');
  assert.ok(statusAt !== -1 && stripAt !== -1, 'both top bands are in the page');
  assert.ok(statusAt < stripAt, 'the status strip comes first, above the tab strip');

  const statusMarkup = page.slice(statusAt, stripAt);
  assert.match(statusMarkup, /id="slots"/, 'the four slots live in the top strip');
  assert.match(page, /#statusbar\s*\{[^}]*inset:\s*0 0 auto 0/s, 'the status strip is fixed to the top');
  assert.match(
    page,
    /#strip\s*\{[^}]*inset:\s*var\(--status-height\) 0 auto 0/s,
    'the tab strip sits directly below it, inside the top band',
  );
  assert.match(page, /#statusbar \.dot-off\s*\{[^}]*opacity/s, 'the off LED is dim');
});
