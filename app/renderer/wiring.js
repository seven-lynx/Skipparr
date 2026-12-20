/**
 * The wiring screen's formatting: four facts read back from three services, turned into markup.
 *
 * The readback lives in `app/services/wiring.mjs` - it asks Prowlarr and each service for their
 * own lists and decides which pieces are present. This module only renders the facts it is
 * handed, so the suite can prove both without a DOM. A fact that is not present is drawn as
 * outstanding and names the missing piece; nothing here can turn an outstanding fact green.
 */

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };

/** Markup text, so a service's own message can never close the tag it lives in. */
export function escapeText(value) {
  return String(value).replace(/[&<>"]/g, (char) => ESCAPES[char]);
}

/** The status a fact's markup carries: present only when the readback proved it so. */
function statusOf(fact) {
  return fact?.present === true && fact?.status !== 'outstanding' ? 'present' : 'outstanding';
}

/**
 * One fact row: its id, its title, the promised condition and, when outstanding, each missing
 * piece as its own line. The row's class and `data-status` both carry present/outstanding, so
 * a green row is the one the readback marked present and no other.
 */
export function factMarkup(fact) {
  if (fact === null || typeof fact !== 'object') {
    throw new TypeError('wiring needs a fact to render');
  }

  const status = statusOf(fact);
  const id = escapeText(fact.id ?? '');
  const title = escapeText(fact.title ?? '');
  const promise = escapeText(fact.promise ?? '');
  const missing = Array.isArray(fact.missing) ? fact.missing.filter((item) => String(item) !== '') : [];
  const list =
    status === 'outstanding' && missing.length > 0
      ? `<ul class="wiring-missing">${missing.map((item) => `<li>${escapeText(item)}</li>`).join('')}</ul>`
      : '';

  return (
    `<article class="wiring-fact ${status}" data-fact="${id}" data-status="${status}">` +
    `<h3>${title}</h3>` +
    `<p class="wiring-promise">${promise}</p>` +
    `<p class="wiring-status">${status}</p>` +
    `${list}` +
    `</article>`
  );
}

/**
 * The whole screen's inner markup, in the order the readback returned its facts.
 *
 * A caller hands the facts from `readWiringBack`, which already carry the present/outstanding
 * verdict; this renders them as four rows inside one section and never computes a verdict of
 * its own. Missing line items stay text, escaped, so a service's own words cannot become markup.
 */
export function wiringMarkup(facts) {
  if (!Array.isArray(facts)) {
    throw new TypeError('wiring needs the facts read back from the services');
  }

  return `<section class="wiring" data-wiring>${facts.map(factMarkup).join('')}</section>`;
}

/**
 * What our page paints when the window has read nothing back: a sentence, not an empty section.
 *
 * A page opened outside the window, a launch whose services are still starting, and a first run
 * that has not been answered all reach the page the same way - as nothing. An empty section would
 * read as a chain with no promises in it, so the pane says which state it is in instead.
 */
export function nothingReadMarkup() {
  return (
    '<section class="wiring" data-wiring data-empty>' +
    '<p class="wiring-empty">nothing has been read back from the three services yet</p>' +
    '</section>'
  );
}

/**
 * The pane our page paints for the wiring: the facts the readback proved, or the sentence that
 * says it read nothing.
 *
 * `facts` is what `readWiringBack` answered, pushed by the window once the plan has run - or
 * `null` when it has not. A missing piece is already outstanding in those facts, with the reason
 * the readback wrote, so this module never turns anything green on its own.
 */
export function wiringPane(facts) {
  return { markup: Array.isArray(facts) ? wiringMarkup(facts) : nothingReadMarkup() };
}

