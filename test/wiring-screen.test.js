import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { WIRING_CHANNEL } from '../app/chrome.mjs';
import { WIRING_FACTS } from '../app/services/wiring.mjs';
import { nothingReadMarkup, wiringPane } from '../app/renderer/wiring.js';

/**
 * The readback screen: what the window asked the three services, and what the page paints.
 *
 * The facts below are the shape `readWiringBack` answers - one row per promised piece, already
 * carrying the present/outstanding verdict and the reason a piece is missing. Nothing here opens
 * a socket or a window: the verdict is proved where it is computed (`test/wiring-readback`), and
 * this file proves the pane paints it and that the page says so when it was handed nothing.
 */

const PAGE = readFileSync(new URL('../app/renderer/index.html', import.meta.url), 'utf8');
const PRELOAD = readFileSync(new URL('../app/preload.cjs', import.meta.url), 'utf8');
const MAIN = readFileSync(new URL('../app/main.mjs', import.meta.url), 'utf8');

/** Two pieces the readback proved and two it could not, with the reason the service gave. */
const FACTS = [
  { ...WIRING_FACTS[0], present: true, status: 'present', missing: [] },
  {
    ...WIRING_FACTS[1],
    present: false,
    status: 'outstanding',
    missing: ['radarr (no root folder at D:\\Media)'],
  },
  {
    ...WIRING_FACTS[2],
    present: false,
    status: 'outstanding',
    missing: ['sonarr (could not be reached (ECONNREFUSED))'],
  },
  { ...WIRING_FACTS[3], present: true, status: 'present', missing: [] },
];

test('the screen draws each promised piece, and an outstanding one names its reason', () => {
  const pane = wiringPane(FACTS);

  assert.equal((pane.markup.match(/<article /g) ?? []).length, FACTS.length, 'one row per promised piece');
  assert.match(pane.markup, /<article class="wiring-fact present" data-fact="prowlarrApps" data-status="present">/);
  assert.match(pane.markup, /<article class="wiring-fact outstanding" data-fact="rootFolders" data-status="outstanding">/);
  assert.ok(pane.markup.includes('<li>radarr (no root folder at D:\\Media)</li>'), 'the missing root is named');
  assert.ok(
    pane.markup.includes('<li>sonarr (could not be reached (ECONNREFUSED))</li>'),
    'and a service that did not answer keeps its reason on screen',
  );
  assert.doesNotMatch(
    pane.markup.slice(pane.markup.indexOf('data-fact="rootFolders"')).slice(0, 200),
    /wiring-fact present/,
    'an outstanding piece is never drawn green',
  );
});

test('a page handed nothing says it read nothing rather than showing an empty section', () => {
  for (const handed of [null, undefined, {}, 'nothing', 0]) {
    const pane = wiringPane(handed);

    assert.ok(pane.markup.includes('nothing has been read back'), `${JSON.stringify(handed)} reads as nothing`);
    assert.match(pane.markup, /data-empty/, 'and says so, rather than painting a bar with no promises');
    assert.doesNotMatch(pane.markup, /<article /, 'no row is invented for a read that did not happen');
  }

  assert.match(nothingReadMarkup(), /^<section class="wiring" data-wiring data-empty>/);
});

test('the page paints the readback into its own section, and About no longer wipes it', () => {
  assert.match(PAGE, /<section id="wiring"[^>]*><\/section>/, 'the readback has a pane of its own');
  assert.match(PAGE, /wiring\.innerHTML = wiringPane\(facts\)\.markup/, 'painted from the renderer module');
  assert.match(PAGE, /about\.innerHTML = aboutMarkup\(facts\)/, 'About paints its own row');
  assert.doesNotMatch(PAGE, /page\.innerHTML = aboutMarkup/, 'and no pane replaces the whole page');
  assert.match(PAGE, /window\.renderWiring\(null\)/, 'the page starts by saying it read nothing');
  assert.match(PAGE, /skipparr\?\.onWiring\?\./, 'and hears the readback from the window');
});

test('the window reads the chain back after the plan ran, from the facts the state file kept', () => {
  assert.match(PRELOAD, new RegExp(`on\\('${WIRING_CHANNEL}'`), "the facts arrive on the channel the model names");
  assert.match(MAIN, /readWiringBack\(\{/);
  assert.match(MAIN, /mediaRoot: plan\?\.mediaRoot \?\? null/, 'the root the state file kept');
  assert.match(MAIN, /clientKind: plan\?\.downloadClient\?\.kind \?\? null/, 'and the client kind it kept');
  assert.match(MAIN, /ports: launched\?\.ports/, "read on the launch's own ports");
  assert.match(MAIN, /send\(WIRING_CHANNEL, back\.facts\)/, 'the facts travel as data');

  const plan = MAIN.slice(MAIN.indexOf('async function runPlan'));
  assert.ok(plan.indexOf('provisionFromPlan(') >= 0, 'the plan runs');
  assert.ok(
    plan.indexOf('provisionFromPlan(') < plan.indexOf('pushWiring('),
    'and the readback proves it only after the calls have been made',
  );
});
