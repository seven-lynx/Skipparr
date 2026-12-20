import { UNKNOWN, escapeText } from './status.js';

/**
 * The About panel: Skipparr's own version and what the feed said about a newer one.
 *
 * Pure, like the status bar - it returns markup and the page owns the DOM. Three answers and no
 * fourth: `available` names the version, `current` says the feed agrees, and `cannot` says why
 * a portable build cannot replace itself. None of them renders a control, because a button that
 * cannot finish is worse than a sentence that says so.
 */

/** The feed's answer as a label and, when there is one, a sentence under it. */
function answerFor(update) {
  const state = update?.state;

  if (state === 'available') {
    return {
      state,
      label: `update available: ${escapeText(update.latest)}`,
      note: 'The installer in that release replaces this build.',
    };
  }
  if (state === 'current') {
    return { state, label: `up to date: ${escapeText(update.latest)}`, note: '' };
  }
  if (state === 'cannot') {
    return { state, label: 'this build cannot update itself', note: escapeText(update.reason ?? '') };
  }

  // Nothing was read yet, or an answer this panel has not been taught: say so, do not guess.
  return { state: UNKNOWN, label: UNKNOWN, note: '' };
}

/** The panel's markup for one version and one feed answer. */
export function aboutMarkup({ version, update } = {}) {
  const shown = typeof version === 'string' && version.trim() !== '' ? version.trim() : UNKNOWN;
  const answer = answerFor(update);

  const lines = [
    `<div class="about" data-update="${answer.state}">`,
    `  <div class="row"><span class="label">Skipparr</span><span class="value">${escapeText(shown)}</span></div>`,
    `  <div class="row"><span class="label">Updates</span><span class="value">${answer.label}</span></div>`,
    answer.note === '' ? null : `  <p class="note">${answer.note}</p>`,
    '</div>',
  ];

  return lines.filter((line) => line !== null).join('\n');
}
