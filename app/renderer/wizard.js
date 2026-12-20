/**
 * The wizard form's formatting: the questions the window hands this page, turned into markup.
 *
 * The wizard itself is `app/wizard.mjs` - it validates the answers, refuses one it cannot use
 * and decides when a first run is done. This module renders the questions it is handed and
 * reads the answers back from one container, so the suite can prove both without a DOM. It
 * imports nothing outside this tree: our page is served from the renderer directory alone, and
 * `app/policy.mjs` refuses a path that climbs out of it, so the questions arrive over the
 * preload bridge rather than from a module two directories up.
 *
 * No credential is kept here: a password field is a field a person fills, and its value is read
 * only when the form is submitted and handed straight to the state machine.
 */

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
 * The questions are the window's - the state machine's own list, sent over the bridge - so a
 * question cannot be shown that the plan has no answer for, and this module holds no second
 * copy of them to drift. One submit button ends the form; its handler is wired by the page.
 * Called with nothing, this refuses rather than painting a form nobody asked for.
 */
export function wizardMarkup(questions) {
  if (!Array.isArray(questions) || questions.length === 0) {
    throw new TypeError('wizard needs the questions the window handed it');
  }

  return questions.map(fieldFor).join('') + '<button type="button" data-wizard-submit>Set up Skipparr</button>';
}

/**
 * One refusal, in the state machine's own words.
 *
 * `message` is a `WizardError`'s whole sentence - it already names the answer it refused - and
 * `where` is the fallback when a payload carries only the field. The sentence a person reads is
 * therefore the one the module that refused wrote, not a second phrasing of it here.
 */
export function wizardErrorMarkup({ where, message } = {}) {
  const said =
    typeof message === 'string' && message.trim() !== ''
      ? message.trim()
      : typeof where === 'string'
        ? where.trim()
        : '';

  return `<p class="wizard-error" role="alert">${escapeText(said)}</p>`;
}

/**
 * The pane our page paints for the wizard: the questions on a first run, a refusal over the same
 * questions when an answer was not usable, or nothing once the wizard is done.
 *
 * The payload is the window's, on the channel `app/chrome.mjs` names: `{ state: 'ask',
 * questions }` for a launch that has never been answered, `{ state: 'refused', where, message,
 * questions }` for an answer the state machine refused, and `{ state: 'answered' }` for a launch
 * that has nothing to ask. Anything else is not a run this page can paint, so it paints nothing
 * rather than a form no window asked for.
 */
export function wizardPane(payload) {
  const state = payload?.state;

  if (state !== 'ask' && state !== 'refused') return { hidden: true, markup: '' };

  const refusal = state === 'refused' ? wizardErrorMarkup(payload) : '';

  return { hidden: false, markup: refusal + wizardMarkup(payload?.questions) };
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
