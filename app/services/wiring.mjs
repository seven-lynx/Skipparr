import { readConfig, dataDir } from './layout.mjs';
import { baseUrl } from './status.mjs';

/**
 * Wiring the three services together through their own APIs, and proving it by reading back.
 *
 * Prowlarr is the one place an indexer is added: Radarr and Sonarr are posted to its applications
 * endpoint with the URL of their own loopback listener, the key out of their own config.xml and
 * syncLevel fullSync, so an indexer a person adds once exists in all three. A re-run recognises
 * the pair by name and leaves it alone instead of adding a second.
 *
 * The HTTP call is an argument, never imported by the test: the suite hands a fake Prowlarr and
 * asserts the body it was handed, so no socket opens and no service has to be running. Nothing
 * here writes a key into a Skipparr file - the keys stay in the services' own config.xml and in
 * the request body, which is the only place Prowlarr needs them.
 */

/** The two services that receive indexers and download clients from Prowlarr and the wizard. */
export const SERVICES = Object.freeze(['radarr', 'sonarr']);

/** The ports each service listens on by default, in the order a user expects to find them. */
export const DEFAULT_PORTS = Object.freeze({ radarr: 7878, sonarr: 8989, prowlarr: 9696 });

/** Prowlarr answers on v1; the other two answer on v3. */
const PROWLARR_API = 'v1';

/** Named after the call that failed, and one shape for all of them: a refusal is not a blank. */
export class WiringError extends Error {
  constructor(where, problem, details = {}) {
    super(`${where} ${problem}`);
    this.name = 'WiringError';
    this.where = where;
    Object.assign(this, details);
  }
}

/**
 * The real call: a status and a parsed body, with JSON leaving through the body and the key
 * through the header every Servarr service accepts.
 *
 * A body that is not JSON is returned as text rather than thrown, because a service that
 * answered `500` with an HTML page should be refused as a `500`, not as a parse error three
 * frames away.
 */
const HTTP = async (url, { method = 'GET', apiKey, body } = {}) => {
  const headers = {};
  if (apiKey) headers['X-Api-Key'] = apiKey;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const response = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();

  let parsed = null;
  try {
    parsed = text === '' ? null : JSON.parse(text);
  } catch {
    parsed = text;
  }

  return { status: response.status, body: parsed };
};

/** One API call, one refusal shape: unreachable, unreadable, or an answer outside 2xx. */
async function call(http, { baseUrl: serviceBase, api, apiKey, method = 'GET', path, body, where }) {
  const url = `${serviceBase}/api/${api}${path}`;

  let response;
  try {
    response = await http(url, { method, apiKey, body });
  } catch (error) {
    throw new WiringError(where, `could not be reached (${error.code ?? error.message})`, { url });
  }

  if (response === null || typeof response !== 'object' || typeof response.status !== 'number') {
    throw new WiringError(where, 'answered nothing this product can read', { url });
  }
  if (response.status < 200 || response.status >= 300) {
    const reason = typeof response.body?.message === 'string' ? ` (${response.body.message})` : '';
    throw new WiringError(where, `answered ${response.status}${reason}`, {
      url,
      status: response.status,
      body: response.body,
    });
  }

  return response.body;
}

/**
 * A service's API key, read from the config.xml it already owns.
 *
 * The wizard never sees a key and Skipparr never stores one: `seedConfig` wrote the key into
 * the service's directory before its first start, and this is the one reader that needs it.
 * A missing file or an empty key is a refusal rather than a request without a key, because the
 * answer would be a `401` that names neither the service nor the missing file.
 */
export function serviceKey(root, service) {
  const dir = dataDir(root, service);
  const config = readConfig(dir);

  if (config === null) {
    throw new WiringError(`${service} config.xml`, `is missing (${dir}); the service has no key to use`);
  }
  if (typeof config.ApiKey !== 'string' || config.ApiKey === '') {
    throw new WiringError(`${service} config.xml`, `carries no ApiKey (${dir})`);
  }

  return config.ApiKey;
}

/**
 * The application Prowlarr is handed for one service.
 *
 * The shape is Prowlarr's own RadarrSettings/SonarrSettings contract: the name a re-run
 * recognises, the implementation and config contract that pick that contract, `syncLevel:
 * fullSync` so an indexer added once is added everywhere, and the three fields it needs to
 * reach the service - Prowlarr's own URL, the service's loopback URL and its key.
 */
export function applicationFor({ service, name, url, apiKey, prowlarrUrl }) {
  if (!SERVICES.includes(service)) {
    throw new WiringError('prowlarr application', `is not one of ${SERVICES.join(', ')} (${service})`);
  }

  const title = name ?? service[0].toUpperCase() + service.slice(1);

  return {
    name: title,
    implementation: title,
    implementationName: title,
    configContract: `${title}Settings`,
    syncLevel: 'fullSync',
    fields: [
      { name: 'prowlarrUrl', value: prowlarrUrl },
      { name: 'baseUrl', value: url },
      { name: 'apiKey', value: apiKey },
    ],
    tags: [],
  };
}

/**
 * Posts Radarr and Sonarr to Prowlarr as applications, then reads the list back to prove both.
 *
 * An existing application of the same name is recognised rather than duplicated; if its sync
 * level is not `fullSync`, it is updated in place by its id. The readback is not optional: the
 * answer says the pair exists only after Prowlarr's own list carries both names with `fullSync`,
 * and a Prowlarr that dropped one is a refusal naming which service is missing.
 */
export async function provisionProwlarrApps({
  root,
  ports = DEFAULT_PORTS,
  services = SERVICES,
  http = HTTP,
  prowlarrUrl = baseUrl(ports.prowlarr),
} = {}) {
  if (typeof root !== 'string' || root === '') {
    throw new WiringError('prowlarr applications', 'was given no root to read config.xml from');
  }
  if (!Number.isInteger(ports?.prowlarr) || ports.prowlarr < 1 || ports.prowlarr > 65535) {
    throw new WiringError('prowlarr applications', `was given no usable Prowlarr port (${ports?.prowlarr})`);
  }

  const prowlarrKey = serviceKey(root, 'prowlarr');
  const ask = (method, path, body, where) =>
    call(http, {
      baseUrl: prowlarrUrl,
      api: PROWLARR_API,
      apiKey: prowlarrKey,
      method,
      path,
      body,
      where,
    });

  const existing = await ask('GET', '/applications', undefined, 'prowlarr applications');
  if (!Array.isArray(existing)) {
    throw new WiringError(
      'prowlarr applications',
      `did not answer a list (${JSON.stringify(existing)})`,
    );
  }

  const results = [];
  for (const service of services) {
    if (!SERVICES.includes(service)) {
      throw new WiringError('prowlarr application', `is not one of ${SERVICES.join(', ')} (${service})`);
    }
    if (!Number.isInteger(ports?.[service]) || ports[service] < 1 || ports[service] > 65535) {
      throw new WiringError(`prowlarr application (${service})`, `was given no usable port (${ports?.[service]})`);
    }

    const body = applicationFor({
      service,
      url: baseUrl(ports[service]),
      apiKey: serviceKey(root, service),
      prowlarrUrl,
    });
    const found = existing.find((app) => app?.name === body.name);

    let created = false;
    let updated = false;
    let id = found?.id ?? null;

    if (found === undefined) {
      const made = await ask('POST', '/applications', body, `prowlarr applications (${body.name})`);
      created = true;
      id = made?.id ?? id;
    } else if (found.syncLevel !== 'fullSync') {
      const changed = await ask(
        'PUT',
        `/applications/${found.id}`,
        { ...found, ...body, id: found.id },
        `prowlarr applications (${body.name})`,
      );
      updated = true;
      id = changed?.id ?? id;
    }

    results.push({ service, name: body.name, created, updated, id, syncLevel: body.syncLevel });
  }

  const readback = await ask('GET', '/applications', undefined, 'prowlarr applications readback');
  if (!Array.isArray(readback)) {
    throw new WiringError(
      'prowlarr applications readback',
      `did not answer a list (${JSON.stringify(readback)})`,
    );
  }

  const apps = results.map((result) => {
    const found = readback.find((app) => app?.name === result.name);
    if (found === undefined) {
      throw new WiringError(`prowlarr applications (${result.name})`, 'was not in the list after provisioning');
    }
    if (found.syncLevel !== 'fullSync') {
      throw new WiringError(
        `prowlarr applications (${result.name})`,
        `has syncLevel ${JSON.stringify(found.syncLevel)} instead of "fullSync"`,
      );
    }

    return { ...result, id: found.id ?? result.id, syncLevel: found.syncLevel };
  });

  return { apps };
}
