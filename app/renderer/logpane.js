import { UNKNOWN, escapeText } from './status.js';

/**
 * The log drawer: the active service's own words, as the window read them.
 *
 * The tail is the supervisor's - the last lines its child printed, redacted before they were
 * kept (`app/services/supervisor.mjs` notes every line through `app/logs.mjs`'s `redact`). This
 * module never reads a file and never asks a service anything, so a secret that reached the
 * supervisor's tail has already been replaced, and one that did not is not here to leak.
 *
 * Every line is escaped: a service's own output is untrusted text, and a log line that could
 * close the tag it lives in would turn a diagnostic into markup. A service that has printed
 * nothing yet is `unknown` in a sentence rather than an empty box, because an empty box says
 * nothing about whether the service is quiet, dead, or not ours to restart.
 */

/** What the drawer says when there is nothing to show, and why. */
function emptyReason(id, name) {
  return id === null ? `${UNKNOWN} - no service is selected` : `${UNKNOWN} - ${name} has printed nothing yet`;
}

/**
 * The drawer's inner markup for one service and the tail the window holds for it.
 *
 * `service` is the id the strip activated, `label` the name a person reads, and `tail` the
 * supervisor's redacted lines. No service - our own page is the one on screen - is named as
 * such and offers no restart, because a restart with no service behind it is a button that
 * cannot do what it says.
 */
export function logMarkup({ service, label, tail } = {}) {
  const id = typeof service === 'string' && service !== '' ? service : null;
  const name =
    id === null ? UNKNOWN : typeof label === 'string' && label.trim() !== '' ? label.trim() : id;
  const lines = Array.isArray(tail) ? tail.filter((line) => String(line).trim() !== '') : [];

  const restart =
    id === null
      ? ''
      : `<button type="button" data-restart="${escapeText(id)}">Restart ${escapeText(name)}</button>`;

  const body =
    lines.length > 0
      ? `<pre class="log-tail">${lines
          .map((line) => `<span class="log-line">${escapeText(line)}</span>`)
          .join('\n')}</pre>`
      : `<p class="log-empty">${escapeText(emptyReason(id, name))}</p>`;

  return (
    `<div class="logpane" data-service="${escapeText(id ?? UNKNOWN)}">` +
    `<header class="log-head"><span class="log-label">${escapeText(name)}</span>${restart}</header>` +
    `${body}` +
    '</div>'
  );
}