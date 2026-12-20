/**
 * The wizard form's formatting: the questions the state machine asks, turned into markup.
 *
 * The wizard itself is `app/wizard.mjs` - it validates the answers and decides when a first run
 * is done. This module only renders the questions it is handed and reads the answers back from
 * one container, so the suite can prove both without a DOM. No credential is kept here: a
 * password field is a field a person fills, and its value is read only when the form is
 * submitted and handed straight to the state machine.
 */

import { QUESTIONS } from '../wizard.mjs';

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };

/** Markup text, so a question's own label can never close the tag it lives in. */
export function escapeText(value) {
  return String(value).replace(/[&<>"]/g, (char) => ESCAPES[char]);
}

/**
 * The control one question asks for.
 *
 * A choice is a `<select>` over the named options; a password is a password input that no
 * markup here fills; a directory, URL or text is a plain input. Every control carries its
 * question id as a `data-field`, which is the one key `readAnswers` reads back.
 */
export function fieldFor(question) {
  const id = escapeText(question.id);
  const label = escapeText(question.label);

  if (question.kind === 'choice') {
    const options = question.choices
      .map((choice) => `<option value="${escapeText(choice)}">${escapeText(choice)}</option>`)
      .join('');
    return `<label>${label}<select data-field="${id}">${options}</select></label>`;
  }

  const type = question.kind === 'password' ? 'password' : 'text';

  return `<label>${label}<input type="${type}" data-field="${id}" autocomplete="off"></label>`;
}

/**
 * The whole form's inner markup, in question order.
 *
 * The questions come from the state machine's own list, so a question cannot be shown that the
 * plan has no answer for. One submit button ends the form; its handler is wired by the page.
 */
export function wizardMarkup(questions = QUESTIONS) {
  return (
    questions.map(fieldFor).join('') + '<button type="button" data-wizard-submit>Set up Skipparr</button>'
  );
}

/**
 * The answers read back from a form's controls, keyed by their `data-field`.
 *
 * A page hands a container whose `querySelectorAll('[data-field]')` returns the controls in
 * question order. Every answer is a string; a control with no value (a directory the user left
 * blank) is an empty string, which the state machine refuses rather than guessing a root.
 * Nothing here stores or logs a password - the returned object is passed straight to the wizard.
 */
export function readAnswers(container) {
  if (container === null || typeof container?.querySelectorAll !== 'function') {
    throw new TypeError('wizard needs a container to read answers from');
  }

  const answers = {};
  for (const control of container.querySelectorAll('[data-field]')) {
    answers[control.dataset.field] = String(control.value ?? '');
  }

  return answers;
}
