import { API, SERVICES, ping as statusPing, systemStatus } from './status.mjs';

/**
 * One read of the three services, in the shape the bar renders.
 *
 * `status.mjs` knows how to ask and `app/renderer/status.js` knows how to format, and neither
 * knows the other exists: this is the join. A poll asks each prepared service once - its ping
 * says whether it is listening, its own `/api/vN/system/status` and `/api/vN/health` say what it
 * is - and answers one report per service, or `null` where a service did not answer.
 *
 * `null` is not an error here. The bar paints it unknown, which is the truth about a service that
 * is still starting, has crashed, or was never prepared; a poll that threw instead would stop the
 * bar painting the two services that did answer, and a green dot over silence is the lie this
 * module exists to prevent.
 *
 * The prepared rows, the ping and the status call are arguments, the way `boot.mjs` takes its
 * tree and the supervisor takes its spawn, so the suite reads canned answers and never opens a
 * socket. A refusal of the *arguments* is the only thing that throws, and it throws before any
 * service is asked.
 */

/** Named after the argument that could not answer, the way `StatusError` is. */
export class PollError extends Error {
  constructor(where, problem) {
    super(`${where} ${problem}`);
    this.name = 'PollError';
    this.where = where;
  }
}

/** A port this product allocated. Anything else is a row that was never prepared to be read. */
function usable(port) {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

/**
 * One service's report: the version and the health it reported about itself, or `null`.
 *
 * The ping comes first and costs one refused connection on a silent service, so a service that
 * is not listening never has its API asked with a key. A listener whose API refuses - a `401`, a
 * `500`, a body that carries no version - is `null` for the same reason: nothing truthful can be
 * put in that slot yet.
 */
async function report(row, { ping, status }) {
  if (!usable(row.port)) return null;

  try {
    await ping({ port: row.port, service: row.service });
  } catch {
    return null;
  }

  try {
    const { version, health } = await status({
      port: row.port,
      apiKey: row.apiKey ?? null,
      api: API[row.service] ?? null,
      service: row.service,
    });

    return { version, health };
  } catch {
    return null;
  }
}

/**
 * The reports keyed by service id, in the rows' order, which is the order the bar reads.
 *
 * Each service is read once per poll, and the three reads run together: they are three loopback
 * sockets, and a bar that waited for Radarr before asking Sonarr would spend a start's latency
 * three times over. A service that is missing from `services` is missing from the answer, and
 * `statusEntries` names that slot unknown because the bar's own list is the strip's.
 */
export async function pollServices({
  services = [],
  ping = ({ port }) => statusPing({ port }),
  status = systemStatus,
} = {}) {
  if (!Array.isArray(services)) {
    throw new PollError('poll', `was given ${JSON.stringify(services)} instead of a list of prepared services`);
  }
  if (typeof ping !== 'function') {
    throw new PollError('poll', 'was given no ping to ask a service with');
  }
  if (typeof status !== 'function') {
    throw new PollError('poll', 'was given no status call to read a service with');
  }

  const unknown = services
    .map((row) => row?.service)
    .filter((service) => !SERVICES.includes(service));
  if (unknown.length > 0) {
    throw new PollError(
      'service',
      `is not one of ${SERVICES.join(', ')} (${unknown.map(String).join(', ')})`,
    );
  }

  const reports = await Promise.all(services.map((row) => report(row, { ping, status })));

  return Object.fromEntries(services.map((row, index) => [row.service, reports[index]]));
}
