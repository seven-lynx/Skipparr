import { SERVICES, escapeText, versionFor } from './status.js';

/**
 * The services panel on Skipparr's own page: one row per service with the version it reported,
 * whether it is running, and what its own health list says.
 *
 * The strip above the window carries a dot and a version; this panel is the same reports with
 * room for a word. Nothing here reads the pin: the pin describes what should be running, and
 * this panel describes what answered - a service that did not answer is `down`, and FlareSolverr
 * with its toggle off is `off`, never a version nobody measured.
 *
 * Pure, like the strip: it takes the reports the main process pushed and returns rows and markup.
 * The page owns the DOM, so the suite pins the panel's content against canned reports without a
 * window.
 */

/** The three facts a row can state, in the order a reader meets them. */
export const PANEL_STATES = Object.freeze({ running: 'running', down: 'down', off: 'off' });

/**
 * Whether a service is running, down, or switched off.
 *
 * A report is what one poll got back: an object with the service's health list is a service that
 * answered its own API, and `null` is the one that did not - down, never a guess. FlareSolverr's
 * `{ enabled: false }` is the honest off state the strip already paints dim.
 */
export function stateFor(report, service) {
  if (service === 'flaresolverr' && report !== null && typeof report === 'object' && report.enabled === false) {
    return PANEL_STATES.off;
  }
  if (report === null || typeof report !== 'object' || !Array.isArray(report.health)) {
    return PANEL_STATES.down;
  }

  return PANEL_STATES.running;
}

/** `1 warning`, `2 errors`, or the two counts when a service reports both. */
export function healthFor(report) {
  if (report === null || typeof report !== 'object' || !Array.isArray(report.health)) return '';

  const counts = { error: 0, warning: 0 };
  for (const issue of report.health) {
    const type = String(issue?.type ?? '').toLowerCase();
    if (Object.hasOwn(counts, type)) counts[type] += 1;
  }

  const parts = [];
  for (const [type, count] of Object.entries(counts)) {
    if (count > 0) parts.push(`${count} ${type}${count === 1 ? '' : 's'}`);
  }

  return parts.length === 0 ? 'no issues' : parts.join(', ');
}

/**
 * The panel's rows: id, label, the version the service named, its state, and its health in words.
 *
 * The strip's own service list and `versionFor` are reused, so the panel and the strip cannot
 * name two different versions of the same service.
 */
export function serviceRows(reports = {}) {
  return SERVICES.map(({ id, label }) => {
    const report = reports?.[id] ?? null;
    const state = stateFor(report, id);

    return {
      id,
      label,
      version: versionFor(report),
      state,
      health: state === PANEL_STATES.running ? healthFor(report) : '',
    };
  });
}

/** The panel's markup: one row per service, each carrying its id and state for a reader. */
export function servicesMarkup(rows) {
  return rows
    .map(
      ({ id, label, version, state, health }) =>
        `<div class="service-row" data-service="${escapeText(id)}" data-state="${escapeText(state)}">` +
        `<span class="label">${escapeText(label)}</span>` +
        `<span class="value" data-version>${escapeText(version)}</span>` +
        `<span class="state">${escapeText(state)}</span>` +
        (health === '' ? '' : `<span class="health">${escapeText(health)}</span>`) +
        '</div>',
    )
    .join('\n');
}

