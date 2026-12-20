import assert from 'node:assert/strict';
import test from 'node:test';
import { SERVICES, UNKNOWN, barMarkup, dotFor, statusEntries, versionFor } from '../app/renderer/status.js';

/**
 * The reports below are the shapes `app/services/status.mjs` returns: `systemStatus` answers
 * `{ version, health }` with the issues the service names itself, and a service that never
 * answered is `null` - the same split the polling makes. Nothing here imports the HTTP module;
 * the bar only ever sees its finished shapes, which is why its formatting is testable at all.
 */

/** Three services, each healthy, with the versions their own `/system/status` carried. */
const ALL_GOOD = {
  radarr: { version: '7.0.3.10918', health: [] },
  sonarr: { version: '4.8.8.29101', health: [] },
  prowlarr: { version: '1.35.4.2490', health: [] },
};

test('three reports yield three dots and three versions, in strip order', () => {
  const entries = statusEntries(ALL_GOOD);

  assert.deepEqual(
    entries.map((entry) => entry.id),
    ['radarr', 'sonarr', 'prowlarr'],
  );
  assert.deepEqual(
    entries.map((entry) => entry.dot),
    ['ok', 'ok', 'ok'],
  );
  assert.deepEqual(
    entries.map((entry) => entry.version),
    ['7.0.3.10918', '4.8.8.29101', '1.35.4.2490'],
    'the versions the services reported, not the pin',
  );
});

test('the strip order is the bar\'s, not the order the reports were keyed in', () => {
  const scrambled = { prowlarr: ALL_GOOD.prowlarr, sonarr: ALL_GOOD.sonarr, radarr: ALL_GOOD.radarr };

  assert.deepEqual(
    statusEntries(scrambled).map((entry) => entry.id),
    SERVICES.map((service) => service.id),
  );
});

test('a service that has not answered reads unknown, not a green dot', () => {
  const entries = statusEntries({ radarr: ALL_GOOD.radarr, sonarr: null });
  const silent = entries.find((entry) => entry.id === 'sonarr');

  assert.equal(silent.dot, UNKNOWN);
  assert.equal(silent.version, UNKNOWN);
  assert.equal(silent.label, 'Sonarr', 'the slot is named, never dropped from the bar');

  // No reports at all - before the first poll - is three unknowns, still three slots.
  assert.equal(statusEntries({}).filter((entry) => entry.dot === UNKNOWN).length, 3);
  assert.equal(statusEntries().length, 3, 'called with nothing at all is still the full strip');
});

test('the service\'s own issues decide the dot, and only its named severities escalate', () => {
  assert.equal(dotFor({ version: '1', health: [{ source: 'x', type: 'error', message: '' }] }), 'error');
  assert.equal(dotFor({ version: '1', health: [{ source: 'x', type: 'warning', message: '' }] }), 'warn');
  assert.equal(dotFor({ version: '1', health: [{ source: 'x', type: 'info', message: '' }] }), 'ok');
  assert.equal(dotFor({ version: '1', health: [{ source: 'x', type: 'Error', message: '' }] }), 'error');

  // An issue type the product has not heard of is not an error: inventing one would make the
  // bar cry wolf the day an upstream adds a severity.
  assert.equal(dotFor({ version: '1', health: [{ source: 'x', type: 'critical', message: '' }] }), 'ok');

  // Error outranks warning when a service reports both.
  const both = { version: '1', health: [{ type: 'warning' }, { type: 'error' }] };
  assert.equal(dotFor(both), 'error');
});

test('a reachable service with no usable version still reads unknown in the version slot', () => {
  assert.equal(versionFor({ version: '7.0.3.10918', health: [] }), '7.0.3.10918');
  assert.equal(versionFor({ version: '  4.8.8.29101  ', health: [] }), '4.8.8.29101', 'trimmed, not decorated');
  assert.equal(versionFor({ version: '', health: [] }), UNKNOWN);
  assert.equal(versionFor({ version: '   ', health: [] }), UNKNOWN);
  assert.equal(versionFor({ version: null, health: [] }), UNKNOWN);
  assert.equal(versionFor(null), UNKNOWN);

  // A report whose health is not a list is as unreadable as no report: the dot names it.
  assert.equal(dotFor({ version: '1', health: 'IndexerRssCheck' }), UNKNOWN);
});

test('the bar markup carries every slot, its dot state, and its version', () => {
  const html = barMarkup(statusEntries({ ...ALL_GOOD, prowlarr: null }));

  assert.equal(html.split('class="service"').length - 1, 3, 'three slots, even with one silent');
  assert.match(html, /data-service="prowlarr"[^>]*>.*dot-unknown/s);
  assert.match(html, /<span class="version">7\.0\.3\.10918<\/span>/);
  assert.match(html, /<span class="version">unknown<\/span>/);
});

test('service strings are escaped, so a version can never close the tag it lives in', () => {
  const hostile = { version: '<img src=x onerror=alert(1)>', health: [] };
  const html = barMarkup(statusEntries({ radarr: hostile }));

  assert.ok(!html.includes('<img'), 'the raw tag never reaches the markup');
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
});
