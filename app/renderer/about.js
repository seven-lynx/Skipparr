import { UNKNOWN, escapeText } from './status.js';

/**
 * The About panel: Skipparr's own version, what the feed said about a newer one, and the bytes
 * this build's processes were measured to occupy.
 *
 * Pure, like the status bar - it returns markup and the page owns the DOM. Four answers and no fifth:
 * `available` names the version, `current` says the feed agrees, `cannot` says why a portable build
 * cannot replace itself, and `unreadable` says what the feed's read failed with. None of them renders
 * a control, because a button that cannot finish is worse than a sentence that says so.
 *
 * The memory figure is the one number here, and it is measured rather than estimated: the main
 * process sums what Electron reported about its own processes (`app/memory.mjs`) and hands the
 * bytes over, so this module only chooses the unit. A reading nobody made is `unknown`, never
 * `0 MB`.
 *
 * The licence row is fixed text rather than a reading: Skipparr is GPL-3.0-only and every release
 * carries `THIRD-PARTY-NOTICES.md` for the three programs it bundles, both facts stated in
 * `package.json` and `README.md` and neither visible from inside the app until this row.
 */

/** The units a figure is written in, and the ones this product will ever need. */
const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

/** The one control this panel carries, spelled once so the page and a test read the same words. */
export const CHECK_LABEL = 'Check for updates';

/** What the panel says about the licence: the identifier, and where the bundled programs' are. */
const LICENCE = 'GPL-3.0-only';
const LICENCE_NOTE = 'Bundled programs keep their own licences: see THIRD-PARTY-NOTICES.md, shipped beside the app.';

/**
 * One measured figure with its unit, or `unknown`.
 *
 * A number that is not a positive measurement - absent, `NaN`, a reading of zero - is the same
 * blank the bar refuses elsewhere: nothing was measured, so nothing is stated. The unit is the
 * largest that keeps the figure at or above one, and GB and above carry a decimal because `1.2
 * GB` is a reading where `1288490188 B` is noise.
 */
export function measuredFigure(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) {
    return UNKNOWN;
  }

  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }

  const shown = unit >= 3 ? value.toFixed(1) : String(Math.round(value));

  return `${shown} ${UNITS[unit]}`;
}

/**
 * The feed's answer as a label and, when there is one, a sentence under it.
 *
 * Four answers and one control. `available` names the version it would become and the one this
 * build is, because "update available" without both leaves a person guessing what they would gain;
 * `current` says the feed agrees; `cannot` is a portable build's sentence; `unreadable` says what
 * the read failed with. The control below them is the same check the menu performs - this panel
 * offers no link, ever, because a product whose promise is that it needs no browser cannot send
 * anyone to one.
 */
function answerFor(update) {
  const state = update?.state;

  if (state === 'available') {
    return {
      state,
      label: `update available: ${escapeText(update.latest)}`,
      note: `This build is on ${escapeText(update.current)}, and the installer in that release replaces it.`,
    };
  }
  if (state === 'current') {
    return { state, label: `up to date: ${escapeText(update.latest)}`, note: '' };
  }
  if (state === 'cannot') {
    return { state, label: 'this build cannot update itself', note: escapeText(update.reason ?? '') };
  }
  if (state === 'unreadable') {
    return { state, label: 'the update feed could not be read', note: escapeText(update.reason ?? '') };
  }

  // Nothing was read yet, or an answer this panel has not been taught: say so, do not guess.
  return { state: UNKNOWN, label: UNKNOWN, note: '' };
}

/**
 * The panel's markup for one version, one feed answer and one measured figure.
 *
 * `memory` is the bytes the main process measured, and the row states the figure or `unknown`:
 * the panel never turns an absent reading into a zero, and never offers a number it cannot name
 * a unit for.
 */
export function aboutMarkup({ version, update, memory } = {}) {
  const shown = typeof version === 'string' && version.trim() !== '' ? version.trim() : UNKNOWN;
  const answer = answerFor(update);
  const measured = measuredFigure(memory);

  const lines = [
    `<div class="about" data-update="${answer.state}">`,
    `  <div class="row"><span class="label">Skipparr</span><span class="value">${escapeText(shown)}</span></div>`,
    `  <div class="row"><span class="label">Updates</span><span class="value" data-update-value>${answer.label}</span></div>`,
    `  <div class="row"><span class="label"></span><button type="button" id="update-check" data-update-check>${CHECK_LABEL}</button> <span class="note" data-update-note></span></div>`,
    `  <div class="row"><span class="label">Memory</span><span class="value" data-memory>${escapeText(measured)}</span></div>`,
    `  <div class="row"><span class="label">Licence</span><span class="value" data-licence>${LICENCE}</span></div>`,
    answer.note === '' ? null : `  <p class="note">${answer.note}</p>`,
    `  <p class="note">${escapeText(LICENCE_NOTE)}</p>`,
    '</div>',
  ];

  return lines.filter((line) => line !== null).join('\n');
}
