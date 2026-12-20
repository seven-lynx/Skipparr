import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { redact } from '../app/logs.mjs';
import { logMarkup } from '../app/renderer/logpane.js';
import { UNKNOWN } from '../app/renderer/status.js';

/**
 * The drawer: one service's own tail, and the one restart that service alone.
 *
 * The lines below are the shape `app/services/supervisor.mjs` keeps - it notes every line
 * through `redact` as the child prints it, so a secret is already gone by the time a tail exists
 * here. Nothing in this file reads a log file or starts a process: the drawer is the renderer's
 * formatting module, and the wiring that fills it is read from `app/main.mjs` as text, the way
 * the shell's other seams are proved.
 */

const MAIN = readFileSync(new URL('../app/main.mjs', import.meta.url), 'utf8');

/** Two lines a Sonarr start really prints, as the supervisor would have kept them. */
const TAIL = [
  '[Info] Starting Sonarr - 4.8.8.29101',
  '[Info] Now listening on: http://127.0.0.1:8989',
];

test("the active service's tail renders one line per line, in the order it printed them", () => {
  const html = logMarkup({ service: 'sonarr', label: 'Sonarr', tail: TAIL });

  assert.equal(html.split('class="log-line"').length - 1, 2, 'two lines, not one blob');
  assert.ok(html.indexOf('Starting Sonarr') < html.indexOf('Now listening on'), 'in printed order');
  assert.match(html, /data-service="sonarr"/, 'the drawer names the service it belongs to');
  assert.match(html, /<span class="log-label">Sonarr<\/span>/, 'and the name a person reads');
});

test("a line a service printed is escaped, so its own words never become markup", () => {
  const hostile = '<img src=x onerror=alert(1)> was rejected';
  const html = logMarkup({ service: 'radarr', label: 'Radarr', tail: [hostile] });

  assert.ok(!html.includes('<img'), 'the raw tag never reaches the drawer');
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt; was rejected/);
});

test('a tail the supervisor redacted renders redacted: the secret is not in the drawer', () => {
  const line = redact('2026-12-20 [Info] Request: GET /api/v3/system/status?apikey=9f8e7d6c5b4a3210');
  const html = logMarkup({ service: 'radarr', label: 'Radarr', tail: [line] });

  assert.match(html, /apikey=\[redacted\]/, 'the key name survives, the value does not');
  assert.ok(!html.includes('9f8e7d6c5b4a3210'), 'no secret reaches the pane');
});

test('a service that has printed nothing yet reads unknown rather than an empty box', () => {
  for (const tail of [[], undefined, [''], ['   ']]) {
    const html = logMarkup({ service: 'prowlarr', label: 'Prowlarr', tail });

    assert.match(html, new RegExp(`class="log-empty">${UNKNOWN}`), `${JSON.stringify(tail)} is not a tail`);
    assert.match(html, /has printed nothing yet/);
    assert.ok(!html.includes('<pre'), 'an empty pre is the blank box this refuses');
  }
});

test('no service on screen is named as such, and offers no restart', () => {
  const html = logMarkup({});

  assert.match(html, /no service is selected/);
  assert.ok(!html.includes('data-restart'), 'a restart with no service behind it cannot work');
  assert.match(html, new RegExp(`data-service="${UNKNOWN}"`));
});

test('the restart button names the one service it restarts', () => {
  const html = logMarkup({ service: 'radarr', label: 'Radarr', tail: TAIL });

  assert.match(html, /<button type="button" data-restart="radarr">Restart Radarr<\/button>/);
  assert.equal(html.split('data-restart=').length - 1, 1, 'one button, not one per service');
});

test('main asks that service\'s own supervisor, and reads the tail it kept rather than a file', () => {
  assert.match(MAIN, /running\.find\(\(item\) => item\.service === id\)/, 'the supervisor for that id alone');
  assert.match(MAIN, /supervisor\s*\.restart\(\)/, 'and that is what restarts');
  assert.match(MAIN, /supervisor\.status\(\)\.tail/, 'the tail comes from the supervisor, already redacted');
  assert.doesNotMatch(MAIN, /tailFile/, 'no second reader of the service\'s own log file');
  assert.match(
    MAIN,
    /send\(LOG_CHANNEL, \{ open: logOpen, service, label, tail \}\)/,
    'the drawer is handed the window\'s own state, not the page\'s',
  );
  assert.match(
    MAIN,
    /chromeBounds\(width, height, \{ log: logOpen \? LOG_HEIGHT : 0 \}\)/,
    'a presented view leaves the drawer its band',
  );
  assert.match(MAIN, /ipcMain\.on\(RESTART_CHANNEL, \(event, id\)/, 'one service id arrives, and nothing else');
  assert.match(MAIN, /ipcMain\.on\(PANE_CHANNEL, \(event, open\)/);
});
