/**
 * The status strip's formatting: what `app/services/status.mjs` answered, turned into four dots
 * and four version strings.
 *
 * The strip tells the truth or it is decoration. A service that has not answered is down - red -
 * rather than a green dot hiding a process that died ten seconds ago, and FlareSolverr is the
 * one dim slot while its toggle is off. A version shown here is the one the service reported about
 * itself, never the pin, because the pin describes what should be running and the strip describes
 * what is.
 *
 * Every function here is pure: it takes the reports and returns data or a string. The page that
 * uses it (`index.html`) is the only file that touches a DOM, so the suite reads the formatting
 * without one.
 */

/** Strip order, and the same ids and labels the tab model uses. */
export const SERVICES = [
  { id: 'radarr', label: 'Radarr' },
  { id: 'sonarr', label: 'Sonarr' },
  { id: 'prowlarr', label: 'Prowlarr' },
  { id: 'flaresolverr', label: 'FlareSolverr' },
];

/** What a slot reads when there is nothing truthful to put in it. */
export const UNKNOWN = 'unknown';

/** FlareSolverr's dim state while its toggle is switched off. */
export const OFF = 'off';

/**
 * The dot for one service's report.
 *
 * A service that did not answer is down - red - never a grey placeholder and never green. A
 * FlareSolverr report that says its toggle is off is the one dim state. Otherwise the service's
 * own issues decide, and only its two named severities escalate; a type the product has not
 * heard of is not an error, because inventing one would make the bar cry wolf on an update.
 */
export function dotFor(report, service = null) {
  if (service === 'flaresolverr' && report !== null && typeof report === 'object' && report.enabled === false) {
    return OFF;
  }
  if (report === null || report === undefined || !Array.isArray(report.health)) {
    return 'error';
  }

  const types = new Set(report.health.map((issue) => String(issue?.type ?? '').toLowerCase()));
  if (types.has('error')) return 'error';
  if (types.has('warning')) return 'warn';

  return 'ok';
}

/**
 * The version string for one service's report.
 *
 * The service's answer, trimmed. A report without a usable version is the same blank the shell
 * refuses to show elsewhere, so it reads `unknown` here too - a dot alone is not a status.
 */
export function versionFor(report) {
  const version = report?.version;
  if (typeof version !== 'string' || version.trim() === '') {
    return UNKNOWN;
  }

  return version.trim();
}

/**
 * The four entries the strip shows, in strip order.
 *
 * `reports` is keyed by service id - whatever the polling answered, `{ radarr, sonarr, prowlarr,
 * flaresolverr }` to the shape `ping` and `systemStatus` produced, `{ enabled: false }` for the
 * optional service while its toggle is off, or `null` where nothing answered. Key order in
 * `reports` is ignored, exactly as the tab model ignores port order: the strip's left-to-right is
 * this module's, so four refreshes racing never shuffle it.
 */
export function statusEntries(reports = {}) {
  return SERVICES.map(({ id, label }) => {
    const report = reports?.[id] ?? null;

    return { id, label, dot: dotFor(report, id), version: versionFor(report) };
  });
}

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };

/** Markup text, so a service's own strings can never close the tag they live in. */
export function escapeText(value) {
  return String(value).replace(/[&<>"]/g, (char) => ESCAPES[char]);
}

/**
 * The bar's inner markup for a list of entries.
 *
 * The page hands this to one container and nothing else builds DOM in the chrome: one shape for
 * a slot, so a test that reads `barMarkup` reads what the user sees. The dot carries a class per
 * state and a title of the state, which is as much tooltip as an unstyled bar can promise.
 */
export function barMarkup(entries) {
  return entries
    .map(
      ({ id, label, dot, version }) =>
        `<span class="service" data-service="${escapeText(id)}">` +
        `<span class="dot dot-${escapeText(dot)}" title="${escapeText(dot)}"></span>` +
        `<span class="label">${escapeText(label)}</span>` +
        `<span class="version">${escapeText(version)}</span>` +
        '</span>',
    )
    .join('');
}
