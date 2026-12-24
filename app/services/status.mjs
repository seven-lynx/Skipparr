/**
 * What a running service says about itself, and the one error shape when it says nothing.
 *
 * Two calls answer everything the window needs: `/ping` says the process is listening, and
 * `/api/vN/system/status` carries the version it is actually running - which is the only
 * version this product may show, because a version from a constant is a version that can be
 * wrong about the binary in front of the user. `/api/vN/health` carries the issues the service
 * reports about itself: a missing indexer, a download client that will not answer.
 *
 * The prefix is a parameter and never a constant: Radarr and Sonarr answer on `v3`, Prowlarr on
 * `v1`, and `API` records which is which instead of a caller guessing from the service name. The
 * HTTP call is an argument too, so the suite reads a canned body and never opens a socket.
 */

/** The API prefix each service answers on, measured from its own `/api` routes. */
export const API = { radarr: 'v3', sonarr: 'v3', prowlarr: 'v1' };

/** Every service the status surface reads, in strip order; FlareSolverr is the optional fourth. */
export const SERVICES = ['radarr', 'sonarr', 'prowlarr', 'flaresolverr'];

/** FlareSolverr has no config file and no versioned API prefix: its root URL answers everything. */
export const FLARESOLVERR = 'flaresolverr';

const PREFIXES = [...new Set(Object.values(API))];

/** Named after the call that failed, and one shape for all of them: a refusal is not a blank. */
export class StatusError extends Error {
  constructor(where, problem, details = {}) {
    super(`${where} ${problem}`);
    this.name = 'StatusError';
    this.where = where;
    Object.assign(this, details);
  }
}

/** Loopback and the port we allocated: this product never asks a service on another machine. */
export function baseUrl(port) {
  return `http://127.0.0.1:${port}`;
}

/**
 * The real call: a status and a parsed body, with the transport left to fail loudly.
 *
 * A body that is not JSON is returned as text rather than thrown, because the caller knows
 * whether it expected JSON - and a `500` that answers HTML should be refused as a `500`, not as
 * a parse error three frames away.
 */
const GET = async (url) => {
  const response = await fetch(url);
  const text = await response.text();

  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }

  return { status: response.status, body };
};

/** One GET, one refusal shape: unreachable, unreadable, or an answer that is not `200`. */
async function ask(get, url, where) {
  let response;
  try {
    response = await get(url);
  } catch (error) {
    throw new StatusError(where, `could not be reached (${error.code ?? error.message})`, { url });
  }

  if (response === null || typeof response !== 'object' || typeof response.status !== 'number') {
    throw new StatusError(where, 'answered nothing this product can read', { url });
  }
  if (response.status !== 200) {
    throw new StatusError(where, `answered ${response.status}`, {
      url,
      status: response.status,
      body: response.body,
    });
  }

  return response.body;
}

/**
/** One GET of FlareSolverr's root, which carries both its readiness and its own version. */
async function flaresolverrReady(get, port) {
  const url = `${baseUrl(port)}/`;
  const body = await ask(get, url, FLARESOLVERR);

  if (body === null || typeof body !== 'object' || body.msg !== 'FlareSolverr is ready!') {
    throw new StatusError(FLARESOLVERR, `did not answer ready (${JSON.stringify(body)})`, { url });
  }
  const version = body.version;
  if (typeof version !== 'string' || version.trim() === '') {
    throw new StatusError(FLARESOLVERR, `carries no version (${JSON.stringify(body)})`, { url });
  }

  return { version: version.trim(), url };
}

/**
 * Whether the service is listening: its own `/ping`, which answers `{"status":"OK"}` without a
 * key. This is the check a start waits on, so it answers `OK` or it throws - never `maybe`.
 *
 * FlareSolverr's root URL is its health check: the ready message and the version ride one body,
 * and no key or prefix is asked of it.
 */
export async function ping({ port, service = null, get = GET }) {
  if (service === FLARESOLVERR) {
    const { version } = await flaresolverrReady(get, port);

    return { status: 'OK', port, version };
  }

  const body = await ask(get, `${baseUrl(port)}/ping`, 'ping');

  if (body === null || typeof body !== 'object' || body.status !== 'OK') {
    throw new StatusError('ping', `did not answer OK (${JSON.stringify(body)})`, {
      url: `${baseUrl(port)}/ping`,
    });
  }

  return { status: 'OK', port };
}

/**
 * The API prefix the service itself advertises at `GET /api`, read rather than guessed.
 *
 * A prefix is its own contract, independent of the application version: Radarr and Sonarr both
 * answer on `v3` while Prowlarr answers on `v1`, and Sonarr 5 answers `v5` while keeping `v3`
 * deprecated. The answer carries `current` and `deprecated`; both are checked as versioned
 * prefixes so a malformed body is a refusal, not a blank that hides a schema break.
 */
export async function apiInfo({ port, apiKey, get = GET }) {
  const key = encodeURIComponent(apiKey ?? '');
  const url = `${baseUrl(port)}/api?apikey=${key}`;
  const body = await ask(get, url, 'api');

  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new StatusError('api', `did not answer an object (${JSON.stringify(body)})`, { url });
  }

  const current = body.current ?? body.Current;
  if (typeof current !== 'string' || !/^v\d+$/.test(current)) {
    throw new StatusError('api', `answered no usable current prefix (${JSON.stringify(body)})`, { url });
  }

  const raw = body.deprecated ?? body.Deprecated ?? [];
  if (!Array.isArray(raw) || raw.some((prefix) => typeof prefix !== 'string' || !/^v\d+$/.test(prefix))) {
    throw new StatusError('api', `answered deprecated that is not a list of prefixes (${JSON.stringify(raw)})`, { url });
  }

  return { current, deprecated: [...raw] };
}

/** The issues the service reports about itself, keeping only the three fields it names. */
function issuesOf(body, url) {
  if (!Array.isArray(body)) {
    throw new StatusError('health', `did not answer a list of issues (${JSON.stringify(body)})`, { url });
  }

  return body.map((issue) => ({
    source: String(issue?.source ?? ''),
    type: String(issue?.type ?? ''),
    message: String(issue?.message ?? ''),
  }));
}

/**
 * The version the service is running and the health it reports, both read with the key.
 *
 * A status body without a version is a refusal rather than an empty string: the shell shows
 * this number, and a blank there is the white tab this phase exists to avoid.
 */
export async function systemStatus({ port, apiKey, api, service = null, get = GET }) {
  if (service === FLARESOLVERR) {
    const { version } = await flaresolverrReady(get, port);

    // FlareSolverr reports no issue list of its own: an empty list is the whole health answer.
    return { version, health: [] };
  }

  if (!PREFIXES.includes(api)) {
    throw new StatusError('api', `is not one of ${PREFIXES.join(', ')} (${api})`);
  }

  const key = encodeURIComponent(apiKey ?? '');
  const statusUrl = `${baseUrl(port)}/api/${api}/system/status?apikey=${key}`;
  const healthUrl = `${baseUrl(port)}/api/${api}/health?apikey=${key}`;

  const status = await ask(get, statusUrl, `api/${api}/system/status`);
  const version = status?.version;
  if (typeof version !== 'string' || version.trim() === '') {
    throw new StatusError('api/system/status', `carries no version (${JSON.stringify(status)})`, {
      url: statusUrl,
    });
  }

  const health = issuesOf(await ask(get, healthUrl, `api/${api}/health`), healthUrl);

  return { version, health };
}
