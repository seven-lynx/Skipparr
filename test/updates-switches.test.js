import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  AUTOMATIC_LABEL,
  INSTALL_ON_QUIT_LABEL,
  aboutMarkup,
} from '../app/renderer/about.js';

/**
 * The two switches, painted from what the window persisted rather than from what the page hoped.
 *
 * The page cannot write `skipparr.json` - it has no filesystem and no bridge to one - so it asks the
 * window and paints the answer. What these cases read is the panel's half of that: a switch is
 * checked only when the fact says so, the second one is unusable while the first is off, and a
 * portable build can turn neither on.
 */

const IDLE = { state: 'current', current: '0.2.1', latest: '0.2.1', reason: null };

test('both switches are off when nothing was chosen, and the second is unusable', () => {
  const html = aboutMarkup({ version: '0.2.1', update: IDLE });

  assert.match(html, new RegExp(`data-update-automatic[^>]*> ${escapeFor(AUTOMATIC_LABEL)}`));
  assert.doesNotMatch(html, /data-update-automatic checked/);
  assert.doesNotMatch(html, /data-update-onquit checked/);
  assert.match(html, /data-update-onquit disabled/, 'nothing is installed at quit with nothing fetched');
});

test('the switches follow the facts the window persisted', () => {
  const html = aboutMarkup({ version: '0.2.1', update: IDLE, automatic: true, installOnQuit: true });

  assert.match(html, /data-update-automatic checked/);
  assert.match(html, /data-update-onquit checked/);
  assert.doesNotMatch(html, /data-update-onquit disabled/);
});

test('a person is told what the switches never do', () => {
  const html = aboutMarkup({ version: '0.2.1', update: IDLE, automatic: true });

  assert.match(html, /when the app quits/);
  assert.match(html, /never while a service is restarting/);
  assert.match(html, /pinned Radarr, Sonarr and Prowlarr/);
});

test('a portable build can turn neither switch on, and says why', () => {
  const html = aboutMarkup({
    version: '0.2.1',
    update: { state: 'cannot', current: '0.2.1', latest: null, reason: 'A portable build cannot replace itself while it runs.' },
    portable: true,
    automatic: true,
  });

  assert.match(html, /data-update-automatic[^>]*disabled/);
  assert.match(html, /data-update-onquit[^>]*disabled/);
  assert.match(html, /unzip a new release over this folder/);
});

test('the labels are the words a person reads, spelled once', () => {
  const html = aboutMarkup({ version: '0.2.1', update: IDLE });

  assert.match(html, new RegExp(escapeFor(AUTOMATIC_LABEL)));
  assert.match(html, new RegExp(escapeFor(INSTALL_ON_QUIT_LABEL)));
});

/**
 * The round trip a switch travels, read in the three files that carry it.
 *
 * The page asks, the window persists and paints. A channel spelled differently in two files is a
 * switch that moves under a person's finger and springs back on the next repaint.
 */

const MAIN = readFileSync(new URL('../app/main.mjs', import.meta.url), 'utf8');
const PRELOAD = readFileSync(new URL('../app/preload.cjs', import.meta.url), 'utf8');
const PAGE = readFileSync(new URL('../app/renderer/index.html', import.meta.url), 'utf8');
const CHROME = readFileSync(new URL('../app/chrome.mjs', import.meta.url), 'utf8');

test('the settings channel is declared once and used by the same name', () => {
  assert.match(CHROME, /export const UPDATE_SETTINGS_CHANNEL = 'skipparr:update-settings'/);
  assert.match(PRELOAD, /ipcRenderer\.send\('skipparr:update-settings', which, on === true\)/);
  assert.match(MAIN, /ipcMain\.on\(UPDATE_SETTINGS_CHANNEL/);
  assert.match(MAIN, /writeUpdateSettings\(/);
});

test('the window refuses a setting it was not told about, and a value that is not a boolean', () => {
  assert.match(MAIN, /which !== 'automatic' && which !== 'installOnQuit'/);
  assert.match(MAIN, /typeof on !== 'boolean'/);
  assert.match(MAIN, /automatic: on, \.\.\.\(on === false \? \{ installOnQuit: false \}/);
});

test('the page sends a switch change and paints the state the window pushed', () => {
  assert.match(PAGE, /skipparr\?\.setUpdateSettings\?\.\(/);
  assert.match(PAGE, /data-update-automatic/);
  assert.match(PAGE, /data-update-onquit/);
  assert.match(MAIN, /automatic: settings\.automatic,/, 'the panel carries the persisted pair');
});

/** A label as a regular expression, with the nothing it needs escaping. */
function escapeFor(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
