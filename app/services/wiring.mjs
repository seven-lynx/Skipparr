import { attachedConfig, readConfig, dataDir } from './layout.mjs';
import { API, baseUrl } from './status.mjs';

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

/** The quality profile Skipparr creates when a service has none of its own to reuse. */
export const DEFAULT_QUALITY_PROFILE = 'Skipparr';

/**
 * The five download clients the wizard offers, named the way each service's API names them.
 *
 * The implementation and config contract are what the service matches against its own schema
 * endpoint, so this product never invents a client contract: it looks the entry up here and
 * fills in the values a person answered.
 */
export const DOWNLOAD_CLIENTS = Object.freeze({
  qbittorrent: Object.freeze({
    title: 'qBittorrent',
    implementation: 'QBittorrent',
    configContract: 'QBittorrentSettings',
    protocol: 'torrent',
  }),
  sabnzbd: Object.freeze({
    title: 'SABnzbd',
    implementation: 'Sabnzbd',
    configContract: 'SabnzbdSettings',
    protocol: 'usenet',
  }),
  nzbget: Object.freeze({
    title: 'NZBGet',
    implementation: 'NZBGet',
    configContract: 'NZBGetSettings',
    protocol: 'usenet',
  }),
  transmission: Object.freeze({
    title: 'Transmission',
    implementation: 'Transmission',
    configContract: 'TransmissionSettings',
    protocol: 'torrent',
  }),
  deluge: Object.freeze({
    title: 'Deluge',
    implementation: 'Deluge',
    configContract: 'DelugeSettings',
    protocol: 'torrent',
  }),
});

/** The category each service expects a download client to hand finished releases to. */
export const DOWNLOAD_CATEGORY = Object.freeze({ radarr: 'radarr', sonarr: 'sonarr' });

/** The field each service's own schema calls the category a finished download lands in. */
const CATEGORY_FIELD = Object.freeze({ radarr: 'movieCategory', sonarr: 'tvCategory' });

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
async function call(
  http,
  { baseUrl: serviceBase, api, apiKey, method = 'GET', path, body, where, sensitive = false },
) {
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
    const reason =
      !sensitive && typeof response.body?.message === 'string' ? ` (${response.body.message})` : '';
    throw new WiringError(where, `answered ${response.status}${reason}`, {
      url,
      status: response.status,
      ...(sensitive ? {} : { body: response.body }),
    });
  }

  return response.body;
}

/**
 * A service's API key, read from the config.xml the service itself reads.
 *
 * The wizard never sees a key and Skipparr never stores one: `seedConfig` wrote the key into
 * the service's directory before its first start, and this is the one reader that needs it.
 * A missing file or an empty key is a refusal rather than a request without a key, because the
 * answer would be a `401` that names neither the service nor the missing file.
 *
 * A service this launch adopted is the exception, and not a small one: that service reads its
 * own config.xml out of its own install, and the file under our root - seeded by an earlier
 * build that invented a key for it - is a key nobody ever wrote for it. Wiring an attach with
 * that key is a `401` per call, so an adopted service is asked for its own key instead, and a
 * refusal names it and says what to do.
 */
export function serviceKey(root, service, { attached = false } = {}) {
  if (typeof attached !== 'boolean') {
    throw new WiringError(
      'attached services',
      `was given ${JSON.stringify(attached)} instead of true or false for ${service}`,
    );
  }

  if (attached === true) {
    const found = attachedConfig(service);
    if (typeof found.apiKey === 'string' && found.apiKey !== '') return found.apiKey;

    throw new WiringError(`${service} API key`, found.problem);
  }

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
 * Whether this launch adopted a service, from the list of names it adopted.
 *
 * The list is what `boot` answers for a service another process already held: the wiring layer
 * cannot tell an attached service from one of ours by looking at a file, because a root written
 * by an earlier build holds a config for both, so the launch tells it. A caller that names a
 * list of anything but service names is refused rather than read as "nothing attached", which
 * would wire an adopted service with a key that answers `401`.
 */
function adopted(attached, service) {
  if (!Array.isArray(attached) || attached.some((name) => typeof name !== 'string')) {
    throw new WiringError(
      'attached services',
      `was given ${JSON.stringify(attached)} instead of a list of service names`,
    );
  }

  return attached.includes(service);
}

/** One of the two services that receive defaults, with its own key, API prefix and base URL. */
function serviceApi({ http, root, service, ports, attached = [] }) {
  if (!SERVICES.includes(service)) {
    throw new WiringError('service', `is not one of ${SERVICES.join(', ')} (${service})`);
  }
  if (!Number.isInteger(ports?.[service]) || ports[service] < 1 || ports[service] > 65535) {
    throw new WiringError(`service (${service})`, `was given no usable port (${ports?.[service]})`);
  }

  const apiKey = serviceKey(root, service, { attached: adopted(attached, service) });
  const serviceBase = baseUrl(ports[service]);

  return {
    service,
    baseUrl: serviceBase,
    api: API[service],
    key: apiKey,
    call(method, path, body, where, options = {}) {
      return call(http, {
        baseUrl: serviceBase,
        api: API[service],
        apiKey,
        method,
        path,
        body,
        where: where ?? `${service} ${path}`,
        sensitive: options.sensitive === true,
      });
    },
  };
}

/** One list from a service, refused when the answer is not a list rather than read as empty. */
async function listFrom(client, path, where) {
  const body = await client.call('GET', path, undefined, where);
  if (!Array.isArray(body)) {
    throw new WiringError(where, `did not answer a list (${JSON.stringify(body)})`);
  }

  return body;
}

/**
 * Whether two paths name the same folder: separators, a trailing slash and case are spelling,
 * not identity, and Windows paths are case-insensitive.
 */
export function samePath(left, right) {
  const normal = (value) =>
    String(value ?? '')
      .trim()
      .replace(/\//g, '\\')
      .replace(/\\+$/g, '')
      .toLowerCase();
  const a = normal(left);

  return a !== '' && a === normal(right);
}

/**
 * A root folder for the wizard's media root, created once and recognised on a later run.
 *
 * The folder is matched by path rather than by id because the id is the service's to assign;
 * a trailing slash or a different case is the same directory and must not become a second
 * entry that competes with the first.
 */
async function ensureRootFolder(client, mediaRoot) {
  const folders = await listFrom(client, '/rootfolder', `${client.service} root folders`);
  const existing = folders.find((folder) => samePath(folder?.path, mediaRoot));

  if (existing !== undefined) {
    return { id: existing.id ?? null, path: existing.path ?? mediaRoot, created: false };
  }

  const made = await client.call(
    'POST',
    '/rootfolder',
    { path: mediaRoot },
    `${client.service} root folders`,
  );

  return { id: made?.id ?? null, path: made?.path ?? mediaRoot, created: true };
}

/**
 * A default quality profile, created from the service's own schema or reused by name.
 *
 * The schema is the service's answer to "what does a profile look like here": quality items,
 * cutoff and format scores come from it rather than from numbers this product invented, which
 * would drift with the pinned build. A profile of the same name is the one a previous run
 * made, so it is accepted instead of duplicated.
 */
async function ensureQualityProfile(client, name) {
  const profiles = await listFrom(client, '/qualityprofile', `${client.service} quality profiles`);
  const existing = profiles.find((profile) => profile?.name === name);

  if (existing !== undefined) {
    return { id: existing.id ?? null, name, created: false };
  }

  const schema = await client.call(
    'GET',
    '/qualityprofile/schema',
    undefined,
    `${client.service} quality profile schema`,
  );
  if (schema === null || typeof schema !== 'object' || Array.isArray(schema)) {
    throw new WiringError(
      `${client.service} quality profile schema`,
      `did not answer a profile template (${JSON.stringify(schema)})`,
    );
  }

  const body = { ...schema, name };
  delete body.id;
  const made = await client.call(
    'POST',
    '/qualityprofile',
    body,
    `${client.service} quality profiles`,
  );

  return { id: made?.id ?? null, name, created: true };
}

/**
 * Turns the wizard's media root into a root folder and one quality profile in both services.
 *
 * Each service is asked for its own lists first: an existing root folder at that path and an
 * existing profile of that name are accepted, so a re-run adds nothing. A profile is created
 * from the service's own schema rather than a template this product would have to keep in
 * step with Radarr and Sonarr. The returned map is what was proven, with the same names read
 * back from the lists so a caller can render the two facts without guessing.
 */
export async function provisionServiceDefaults({
  root,
  ports = DEFAULT_PORTS,
  mediaRoot,
  profileName = DEFAULT_QUALITY_PROFILE,
  services = SERVICES,
  attached = [],
  http = HTTP,
} = {}) {
  if (typeof root !== 'string' || root === '') {
    throw new WiringError('service defaults', 'was given no root to read config.xml from');
  }
  if (typeof mediaRoot !== 'string' || mediaRoot.trim() === '') {
    throw new WiringError('root folder', 'was given no media root');
  }
  if (typeof profileName !== 'string' || profileName.trim() === '') {
    throw new WiringError('quality profile', 'was given no profile name');
  }

  const provisioned = {};
  for (const service of services) {
    const client = serviceApi({ http, root, service, ports, attached });
    const rootFolder = await ensureRootFolder(client, mediaRoot);
    const qualityProfile = await ensureQualityProfile(client, profileName);
    provisioned[service] = { rootFolder, qualityProfile };
  }

  // The lists are read again after the writes, so the answer is the services' own view.
  const confirmed = {};
  for (const service of services) {
    const client = serviceApi({ http, root, service, ports, attached });
    const folders = await listFrom(client, '/rootfolder', `${service} root folders readback`);
    const profiles = await listFrom(client, '/qualityprofile', `${service} quality profiles readback`);
    const folder = folders.find((entry) => samePath(entry?.path, mediaRoot));
    const profile = profiles.find((entry) => entry?.name === profileName);

    if (folder === undefined) {
      throw new WiringError(`${service} root folders`, `has no root folder at ${mediaRoot} after provisioning`);
    }
    if (profile === undefined) {
      throw new WiringError(`${service} quality profiles`, `has no profile named ${profileName} after provisioning`);
    }

    confirmed[service] = {
      rootFolder: {
        ...provisioned[service].rootFolder,
        id: folder.id ?? provisioned[service].rootFolder.id,
        path: folder.path ?? provisioned[service].rootFolder.path,
      },
      qualityProfile: {
        ...provisioned[service].qualityProfile,
        id: profile.id ?? provisioned[service].qualityProfile.id,
        name: profile.name ?? provisioned[service].qualityProfile.name,
      },
    };
  }

  return { services: confirmed };
}

/**
 * A download client's URL, checked and split into the fields a service's schema asks for.
 *
 * The user enters one URL; every Servarr contract wants a host, a port, whether to use TLS and
 * an optional URL base instead. A missing port is the scheme's default, which is what a person
 * who typed `http://127.0.0.1` meant. Anything that is not an absolute http(s) URL is refused
 * here rather than surfacing as a validation error from a service.
 */
export function clientConnection(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new WiringError('download client', 'was given no URL');
  }

  let url;
  try {
    url = new URL(value);
  } catch {
    throw new WiringError('download client', `is not a URL (${value})`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new WiringError('download client', `is not http or https (${value})`);
  }

  const useSsl = url.protocol === 'https:';
  const port = url.port === '' ? (useSsl ? 443 : 80) : Number(url.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new WiringError('download client', `has no usable port (${value})`);
  }

  return {
    host: url.hostname,
    port,
    useSsl,
    urlBase: url.pathname === '/' ? '' : url.pathname.replace(/\/+$/g, ''),
  };
}

/** One field's value in a schema clone, matched by name without regard to case. */
function setField(fields, name, value) {
  const entry = fields.find((field) => String(field?.name ?? '').toLowerCase() === name.toLowerCase());
  if (entry !== undefined) entry.value = value;
}

/**
 * The download client body one service's schema describes, with the wizard's answers filled in.
 *
 * The schema endpoint lists each contract's own fields and defaults; matching the implementation
 * and config contract here means the category field is `movieCategory` on Radarr and
 * `tvCategory` on Sonarr without this module hard-coding a field list that would drift. The
 * schema entry is cloned, so the template the service returned is never mutated.
 */
async function downloadClientBody(client, service, downloadClient) {
  const descriptor = DOWNLOAD_CLIENTS[downloadClient.kind];
  const schema = await listFrom(client, '/downloadclient/schema', `${service} download client schema`);
  const entry = schema.find(
    (candidate) =>
      candidate?.implementation === descriptor.implementation &&
      candidate?.configContract === descriptor.configContract,
  );

  if (entry === undefined) {
    throw new WiringError(
      `${service} download client schema`,
      `has no ${descriptor.implementation} (${descriptor.configContract}) contract`,
    );
  }

  const fields = (Array.isArray(entry.fields) ? entry.fields : []).map((field) => ({ ...field }));
  const connection = clientConnection(downloadClient.url);
  const category = DOWNLOAD_CATEGORY[service];

  setField(fields, 'host', connection.host);
  setField(fields, 'port', connection.port);
  setField(fields, 'useSsl', connection.useSsl);
  setField(fields, 'urlBase', connection.urlBase);
  setField(fields, 'username', downloadClient.username ?? '');
  setField(fields, 'password', downloadClient.password ?? '');
  setField(fields, CATEGORY_FIELD[service], category);

  const body = {
    ...entry,
    name: descriptor.title,
    enable: true,
    protocol: descriptor.protocol,
    priority: 1,
    fields,
    tags: [],
  };
  delete body.id;

  return { body, descriptor, category };
}

/**
 * Points Radarr and Sonarr at the download client the wizard configured.
 *
 * A client of the configured name that is already enabled is accepted; one that is disabled is
 * updated in place by id; otherwise one is posted. The service's own schema supplies the
 * contract and field names, and the category each service expects is written into its own
 * category field. The answer names the client and its id, never its fields: the credentials
 * live in the service's database, and nothing here returns them or writes them to disk.
 */
export async function provisionDownloadClients({
  root,
  ports = DEFAULT_PORTS,
  downloadClient,
  services = SERVICES,
  attached = [],
  http = HTTP,
} = {}) {
  if (typeof root !== 'string' || root === '') {
    throw new WiringError('download clients', 'was given no root to read config.xml from');
  }
  if (downloadClient === null || typeof downloadClient !== 'object' || Array.isArray(downloadClient)) {
    throw new WiringError('download client', 'was given no answers');
  }
  const kind = typeof downloadClient.kind === 'string' ? downloadClient.kind.toLowerCase() : '';
  if (!Object.hasOwn(DOWNLOAD_CLIENTS, kind)) {
    throw new WiringError(
      'download client',
      `is not one of ${Object.keys(DOWNLOAD_CLIENTS).join(', ')} (${String(downloadClient.kind)})`,
    );
  }

  const prepared = { ...downloadClient, kind };
  const answers = {
    kind,
    url: prepared.url,
    username: typeof prepared.username === 'string' ? prepared.username : '',
    password: typeof prepared.password === 'string' ? prepared.password : '',
  };

  const results = {};
  for (const service of services) {
    const client = serviceApi({ http, root, service, ports, attached });
    const { body, descriptor, category } = await downloadClientBody(client, service, answers);
    const clients = await listFrom(client, '/downloadclient', `${service} download clients`);
    const existing = clients.find((entry) => entry?.name === body.name);

    let created = false;
    let updated = false;
    let id = existing?.id ?? null;

    if (existing === undefined) {
      const made = await client.call(
        'POST',
        '/downloadclient',
        body,
        `${service} download clients`,
        { sensitive: true },
      );
      created = true;
      id = made?.id ?? id;
    } else if (existing.enable !== true) {
      const changed = await client.call(
        'PUT',
        `/downloadclient/${existing.id}`,
        { ...body, id: existing.id },
        `${service} download clients`,
        { sensitive: true },
      );
      updated = true;
      id = changed?.id ?? id;
    }

    results[service] = {
      service,
      kind,
      name: descriptor.title,
      category,
      id,
      enable: true,
      created,
      updated,
    };
  }

  // Read the lists back: a service that dropped or disabled the client is a refusal, not green.
  const confirmed = {};
  for (const service of services) {
    const client = serviceApi({ http, root, service, ports, attached });
    const clients = await listFrom(client, '/downloadclient', `${service} download clients readback`);
    const found = clients.find((entry) => entry?.name === results[service].name);

    if (found === undefined) {
      throw new WiringError(
        `${service} download clients`,
        `has no client named ${results[service].name} after provisioning`,
      );
    }
    if (found.enable !== true) {
      throw new WiringError(
        `${service} download clients`,
        `has client ${results[service].name} disabled after provisioning`,
      );
    }

    confirmed[service] = {
      ...results[service],
      id: found.id ?? results[service].id,
      enable: found.enable,
    };
  }

  return { services: confirmed };
}

/**
 * The order the plan's calls run in, whatever order a person answered the questions.
 *
 * Prowlarr's applications come first because they are what carries an indexer into the other
 * two; the root folder and the quality profile next, because a service with nowhere to put a
 * release is the state this product exists to avoid; and the download client last, because it is
 * the one call that carries a credential and the one that fails when the client is not running.
 */
export const PROVISION_ORDER = Object.freeze([
  'prowlarrApps',
  'rootFolders',
  'qualityProfiles',
  'downloadClients',
]);

/**
 * The plan `app/wizard.mjs` answered, executed in dependency order and answered row by row.
 *
 * The order is this module's rather than the answers': the plan names the four facts the screen
 * promises, and this is the sequence that makes them true. A call that refuses becomes a row
 * instead of an exception, so the readback still runs and names the piece that is missing - a
 * half-built chain is exactly what the screen exists to show. Nothing here reports what it wrote:
 * the credentials travel into the two services' own APIs and the rows carry what those APIs
 * answered, which is the one thing a later read-back can compare against.
 *
 * A plan this product cannot execute - no media root, no download client, a step it has never
 * heard of - is refused before any service is asked, because that is a caller's mistake rather
 * than a service's, and a row would hide it behind an outstanding piece.
 */
export async function provisionFromPlan({ root, ports = DEFAULT_PORTS, plan, attached = [], http = HTTP } = {}) {
  if (typeof root !== 'string' || root === '') {
    throw new WiringError('wiring plan', 'was given no root to read config.xml from');
  }
  if (!Array.isArray(attached) || attached.some((name) => typeof name !== 'string')) {
    throw new WiringError(
      'wiring plan',
      `was given ${JSON.stringify(attached)} instead of a list of attached service names`,
    );
  }
  if (plan === null || typeof plan !== 'object' || Array.isArray(plan)) {
    throw new WiringError('wiring plan', 'was given no provisioning plan');
  }
  if (typeof plan.mediaRoot !== 'string' || plan.mediaRoot.trim() === '') {
    throw new WiringError('wiring plan', `was given a plan with no media root (${String(plan.mediaRoot)})`);
  }
  if (plan.downloadClient === null || typeof plan.downloadClient !== 'object' || Array.isArray(plan.downloadClient)) {
    throw new WiringError('wiring plan', 'was given a plan with no download client');
  }

  const asked = Array.isArray(plan.steps) && plan.steps.length > 0 ? plan.steps : PROVISION_ORDER;
  const unknown = asked.filter((step) => !PROVISION_ORDER.includes(step));
  if (unknown.length > 0) {
    throw new WiringError('wiring plan', `names a step this product cannot run (${unknown.join(', ')})`);
  }
  const ordered = PROVISION_ORDER.filter((step) => asked.includes(step));

  const phases = [
    { steps: ['prowlarrApps'], run: () => provisionProwlarrApps({ root, ports, http, attached }) },
    {
      steps: ['rootFolders', 'qualityProfiles'],
      run: () =>
        provisionServiceDefaults({
          root,
          ports,
          http,
          attached,
          mediaRoot: plan.mediaRoot,
          profileName: plan.profileName ?? DEFAULT_QUALITY_PROFILE,
        }),
    },
    {
      steps: ['downloadClients'],
      run: () =>
        provisionDownloadClients({ root, ports, http, attached, downloadClient: plan.downloadClient }),
    },
  ];

  const rows = [];
  for (const phase of phases) {
    const wanted = phase.steps.filter((step) => ordered.includes(step));
    if (wanted.length === 0) continue;

    let answer;
    try {
      answer = await phase.run();
    } catch (error) {
      const problem = error?.message ?? String(error);
      for (const step of wanted) rows.push({ step, ok: false, problem, answer: null });
      continue;
    }

    // The root folder and the profile come from one call, so both rows carry its answer rather
    // than one of them claiming a result the other cannot see.
    for (const step of wanted) rows.push({ step, ok: true, problem: null, answer });
  }

  return { rows, ok: rows.every((row) => row.ok) };
}

/**
 * The four facts the wizard promised, in the order the screen shows them.
 *
 * Each fact is one row of the wiring screen; its id is also the name the provisioning plan
 * used, so a fact cannot be added here that the wizard never asked the wiring layer to make.
 */
export const WIRING_FACTS = Object.freeze([
  Object.freeze({
    id: 'prowlarrApps',
    title: 'Prowlarr applications',
    promise: 'Radarr and Sonarr are Prowlarr apps with fullSync',
  }),
  Object.freeze({
    id: 'rootFolders',
    title: 'Root folders',
    promise: 'Radarr and Sonarr each hold the media root as a root folder',
  }),
  Object.freeze({
    id: 'qualityProfiles',
    title: 'Quality profiles',
    promise: 'Radarr and Sonarr each hold a default quality profile',
  }),
  Object.freeze({
    id: 'downloadClients',
    title: 'Download clients',
    promise: 'Radarr and Sonarr each point at an enabled download client',
  }),
]);

/** One list read straight from a service, with a failed read kept as its own answer. */
async function attemptList(read) {
  try {
    return { ok: true, value: await read() };
  } catch (error) {
    return { ok: false, problem: error?.message ?? String(error) };
  }
}

/** Read one service's three lists and Prowlarr's applications, never letting one failure hide another. */
async function readServiceLists(client) {
  const [rootFolders, qualityProfiles, downloadClients] = await Promise.all([
    attemptList(() => listFrom(client, '/rootfolder', `${client.service} root folders`)),
    attemptList(() => listFrom(client, '/qualityprofile', `${client.service} quality profiles`)),
    attemptList(() => listFrom(client, '/downloadclient', `${client.service} download clients`)),
  ]);

  return { rootFolders, qualityProfiles, downloadClients };
}

/**
 * Reads all three configurations back and names which of the four promised facts are present.
 *
 * The screen asks Prowlarr for its applications and each service for its root folders, quality
 * profiles and download clients, then compares what came back with what the wizard promised.
 * A piece that is missing, disabled or unreachable is named as outstanding with the reason,
 * never drawn green: a half-finished first run is exactly what this screen exists to show.
 * The injected HTTP call and scratch root keep the suite off every socket.
 */
export async function readWiringBack({
  root,
  ports = DEFAULT_PORTS,
  services = SERVICES,
  attached = [],
  http = HTTP,
  mediaRoot = null,
  profileName = DEFAULT_QUALITY_PROFILE,
  clientKind = null,
} = {}) {
  if (typeof root !== 'string' || root === '') {
    throw new WiringError('wiring readback', 'was given no root to read config.xml from');
  }
  if (!Number.isInteger(ports?.prowlarr) || ports.prowlarr < 1 || ports.prowlarr > 65535) {
    throw new WiringError('wiring readback', `was given no usable Prowlarr port (${ports?.prowlarr})`);
  }
  if (typeof profileName !== 'string' || profileName.trim() === '') {
    throw new WiringError('wiring readback', 'was given no quality profile name');
  }

  let expectedKind = null;
  if (clientKind !== null) {
    const kind = typeof clientKind === 'string' ? clientKind.toLowerCase() : '';
    if (!Object.hasOwn(DOWNLOAD_CLIENTS, kind)) {
      throw new WiringError(
        'wiring readback',
        `was given an unknown download client kind (${String(clientKind)})`,
      );
    }
    expectedKind = DOWNLOAD_CLIENTS[kind];
  }

  const prowlarrResult = await attemptList(async () => {
    const key = serviceKey(root, 'prowlarr', { attached: adopted(attached, 'prowlarr') });
    const body = await call(http, {
      baseUrl: baseUrl(ports.prowlarr),
      api: PROWLARR_API,
      apiKey: key,
      method: 'GET',
      path: '/applications',
      where: 'prowlarr applications',
    });
    if (!Array.isArray(body)) {
      throw new WiringError('prowlarr applications', `did not answer a list (${JSON.stringify(body)})`);
    }
    return body;
  });

  const serviceLists = {};
  for (const service of services) {
    let client;
    try {
      client = serviceApi({ http, root, service, ports, attached });
    } catch (error) {
      const problem = error?.message ?? String(error);
      serviceLists[service] = {
        unavailable: problem,
        rootFolders: { ok: false, problem },
        qualityProfiles: { ok: false, problem },
        downloadClients: { ok: false, problem },
      };
      continue;
    }
    serviceLists[service] = await readServiceLists(client);
  }

  const missingApps = [];
  for (const service of services) {
    const title = service[0].toUpperCase() + service.slice(1);
    if (!prowlarrResult.ok) {
      missingApps.push(`${title} (Prowlarr: ${prowlarrResult.problem})`);
      continue;
    }
    const app = prowlarrResult.value.find((candidate) => candidate?.name === title);
    if (app === undefined) {
      missingApps.push(`${title} (not in Prowlarr's applications)`);
    } else if (app.syncLevel !== 'fullSync') {
      missingApps.push(`${title} (syncLevel ${JSON.stringify(app.syncLevel)}, not "fullSync")`);
    }
  }

  const missingRoots = [];
  const missingProfiles = [];
  const missingClients = [];

  for (const service of services) {
    const lists = serviceLists[service];
    const unavailable = lists.unavailable;

    if (unavailable !== undefined) {
      missingRoots.push(`${service} (${unavailable})`);
      missingProfiles.push(`${service} (${unavailable})`);
      missingClients.push(`${service} (${unavailable})`);
      continue;
    }

    if (!lists.rootFolders.ok) {
      missingRoots.push(`${service} (${lists.rootFolders.problem})`);
    } else {
      const hasRoot =
        mediaRoot === null
          ? lists.rootFolders.value.length > 0
          : lists.rootFolders.value.some((folder) => samePath(folder?.path, mediaRoot));
      if (!hasRoot) {
        missingRoots.push(
          mediaRoot === null
            ? `${service} (no root folder)`
            : `${service} (no root folder at ${mediaRoot})`,
        );
      }
    }

    if (!lists.qualityProfiles.ok) {
      missingProfiles.push(`${service} (${lists.qualityProfiles.problem})`);
    } else if (!lists.qualityProfiles.value.some((profile) => profile?.name === profileName)) {
      missingProfiles.push(`${service} (no profile named ${profileName})`);
    }

    if (!lists.downloadClients.ok) {
      missingClients.push(`${service} (${lists.downloadClients.problem})`);
    } else {
      const enabled = lists.downloadClients.value.filter((client) => client?.enable === true);
      if (enabled.length === 0) {
        missingClients.push(`${service} (no enabled download client)`);
      } else if (
        expectedKind !== null &&
        !enabled.some((client) => client?.implementation === expectedKind.implementation)
      ) {
        missingClients.push(`${service} (no enabled ${expectedKind.title} client)`);
      }
    }
  }

  const missingById = {
    prowlarrApps: missingApps,
    rootFolders: missingRoots,
    qualityProfiles: missingProfiles,
    downloadClients: missingClients,
  };

  return {
    facts: WIRING_FACTS.map((fact) => {
      const missing = missingById[fact.id];
      const present = missing.length === 0;
      return {
        ...fact,
        present,
        status: present ? 'present' : 'outstanding',
        missing,
      };
    }),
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
  attached = [],
  http = HTTP,
  prowlarrUrl = baseUrl(ports.prowlarr),
} = {}) {
  if (typeof root !== 'string' || root === '') {
    throw new WiringError('prowlarr applications', 'was given no root to read config.xml from');
  }
  if (!Number.isInteger(ports?.prowlarr) || ports.prowlarr < 1 || ports.prowlarr > 65535) {
    throw new WiringError('prowlarr applications', `was given no usable Prowlarr port (${ports?.prowlarr})`);
  }

  const prowlarrKey = serviceKey(root, 'prowlarr', { attached: adopted(attached, 'prowlarr') });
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
      apiKey: serviceKey(root, service, { attached: adopted(attached, service) }),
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

/** The name the one Prowlarr FlareSolverr indexer proxy carries, so a re-run recognises it. */
export const FLARESOLVERR_PROXY = 'FlareSolverr';

/** The implementation and config contract Prowlarr's own schema names for FlareSolverr. */
const FLARESOLVERR_IMPLEMENTATION = 'FlareSolverr';
const FLARESOLVERR_CONFIG = 'FlareSolverrSettings';

/** The loopback URL FlareSolverr answers on, with the trailing slash Prowlarr expects. */
export function flaresolverrUrl(port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new WiringError('flaresolverr proxy', `was given no usable FlareSolverr port (${port})`);
  }

  return `${baseUrl(port)}/`;
}

/** One field's value in a proxy resource, matched by name without regard to case. */
function proxyField(fields, name) {
  const entry = (Array.isArray(fields) ? fields : []).find(
    (field) => String(field?.name ?? '').toLowerCase() === name.toLowerCase(),
  );

  return entry?.value;
}

/** A URL without its trailing slash, so a proxy Prowlarr normalised still matches the port. */
function sameProxyUrl(left, right) {
  return String(left ?? '').replace(/\/+$/, '') === String(right ?? '').replace(/\/+$/, '');
}

/** The Prowlarr HTTP client for the one indexer-proxy endpoint, using the module's own call shape. */
function prowlarrProxyApi({ root, ports, http, prowlarrUrl, attached = [] }) {
  if (typeof root !== 'string' || root === '') {
    throw new WiringError('prowlarr indexer proxies', 'was given no root to read config.xml from');
  }
  if (!Number.isInteger(ports?.prowlarr) || ports.prowlarr < 1 || ports.prowlarr > 65535) {
    throw new WiringError('prowlarr indexer proxies', `was given no usable Prowlarr port (${ports?.prowlarr})`);
  }

  const key = serviceKey(root, 'prowlarr', { attached: adopted(attached, 'prowlarr') });
  const at = prowlarrUrl ?? baseUrl(ports.prowlarr);
  const ask = (method, path, body, where) =>
    call(http, {
      baseUrl: at,
      api: PROWLARR_API,
      apiKey: key,
      method,
      path,
      body,
      where,
    });

  return { ask };
}

/** The proxies Prowlarr currently holds, refused when the answer is not a list. */
async function indexerProxies(ask, where = 'prowlarr indexer proxies') {
  const body = await ask('GET', '/indexerproxy', undefined, where);
  if (!Array.isArray(body)) {
    throw new WiringError(where, `did not answer a list (${JSON.stringify(body)})`);
  }

  return body;
}

/**
 * Registers the FlareSolverr indexer proxy in Prowlarr, pointing at the running loopback URL.
 *
 * The proxy prototype comes from Prowlarr's own schema - the same way a download client contract
 * does - so this product never invents field names; the host field is set to the port the
 * supervisor actually started. A proxy already carrying that URL is left alone; one with a stale
 * URL is updated in place by id. The list is read back so a dropped or stale entry is a refusal.
 */
export async function provisionFlaresolverrProxy({
  root,
  ports = DEFAULT_PORTS,
  http = HTTP,
  port,
  prowlarrUrl = null,
  attached = [],
} = {}) {
  const host = flaresolverrUrl(port);
  const { ask } = prowlarrProxyApi({ root, ports, http, prowlarrUrl, attached });
  const existing = await indexerProxies(ask);
  const found = existing.find((proxy) => proxy?.name === FLARESOLVERR_PROXY);

  let created = false;
  let updated = false;
  let id = found?.id ?? null;

  if (found === undefined) {
    const schema = await ask('GET', '/indexerproxy/schema', undefined, 'prowlarr indexer proxy schema');
    if (!Array.isArray(schema)) {
      throw new WiringError(
        'prowlarr indexer proxy schema',
        `did not answer a list (${JSON.stringify(schema)})`,
      );
    }

    const entry = schema.find(
      (candidate) =>
        candidate?.implementation === FLARESOLVERR_IMPLEMENTATION &&
        candidate?.configContract === FLARESOLVERR_CONFIG,
    );
    if (entry === undefined) {
      throw new WiringError(
        'prowlarr indexer proxy schema',
        `has no ${FLARESOLVERR_IMPLEMENTATION} (${FLARESOLVERR_CONFIG}) contract`,
      );
    }

    const fields = (Array.isArray(entry.fields) ? entry.fields : []).map((field) => ({ ...field }));
    setField(fields, 'host', host);

    const body = {
      ...entry,
      name: FLARESOLVERR_PROXY,
      implementation: FLARESOLVERR_IMPLEMENTATION,
      configContract: FLARESOLVERR_CONFIG,
      fields,
      tags: [],
    };
    delete body.id;

    const made = await ask('POST', '/indexerproxy', body, 'prowlarr indexer proxies');
    created = true;
    id = made?.id ?? id;
  } else if (!sameProxyUrl(proxyField(found.fields, 'host'), host)) {
    const fields = (Array.isArray(found.fields) ? found.fields : []).map((field) => ({ ...field }));
    setField(fields, 'host', host);

    const changed = await ask(
      'PUT',
      `/indexerproxy/${found.id}`,
      { ...found, name: FLARESOLVERR_PROXY, fields },
      'prowlarr indexer proxies',
    );
    updated = true;
    id = changed?.id ?? id;
  }

  const readback = await indexerProxies(ask, 'prowlarr indexer proxies readback');
  const confirmed = readback.find((proxy) => proxy?.name === FLARESOLVERR_PROXY);
  if (confirmed === undefined) {
    throw new WiringError('prowlarr indexer proxy', 'was not in the list after provisioning');
  }
  if (!sameProxyUrl(proxyField(confirmed.fields, 'host'), host)) {
    throw new WiringError(
      'prowlarr indexer proxy',
      `points at ${JSON.stringify(proxyField(confirmed.fields, 'host'))} instead of ${host}`,
    );
  }

  return { name: FLARESOLVERR_PROXY, host, id: confirmed.id ?? id, created, updated };
}

/**
 * Removes the FlareSolverr indexer proxy Prowlarr holds, by id, keeping any other proxy.
 *
 * A re-read proves the entry is gone; a Prowlarr that still lists it is a refusal, so an off toggle
 * does not leave a stale proxy behind. Removal is idempotent: no matching entry is zero removed.
 */
export async function removeFlaresolverrProxy({
  root,
  ports = DEFAULT_PORTS,
  http = HTTP,
  prowlarrUrl = null,
  attached = [],
} = {}) {
  const { ask } = prowlarrProxyApi({ root, ports, http, prowlarrUrl, attached });
  const existing = await indexerProxies(ask);
  const matches = existing.filter((proxy) => proxy?.name === FLARESOLVERR_PROXY);
  const ids = [];

  for (const proxy of matches) {
    await ask('DELETE', `/indexerproxy/${proxy.id}`, undefined, 'prowlarr indexer proxies');
    if (proxy.id !== undefined && proxy.id !== null) ids.push(proxy.id);
  }

  const readback = await indexerProxies(ask, 'prowlarr indexer proxies readback');
  if (readback.some((proxy) => proxy?.name === FLARESOLVERR_PROXY)) {
    throw new WiringError('prowlarr indexer proxy', 'was still listed after removal');
  }

  return { name: FLARESOLVERR_PROXY, removed: ids.length, ids };
}

/**
 * The one call the window makes: add when the toggle is on, remove when it is off.
 *
 * A Prowlarr that is not ready is reported as `{ ok: false, problem }` rather than thrown, so a
 * toggle or a quit still finishes while the window's log names why the proxy is not synced.
 */
export async function syncFlaresolverrProxy({ enabled, ...rest } = {}) {
  if (typeof enabled !== 'boolean') {
    throw new WiringError('flaresolverr proxy', `was given ${JSON.stringify(enabled)} instead of true or false`);
  }

  const action = enabled ? 'add' : 'remove';

  try {
    if (enabled) {
      return { ok: true, action, problem: null, ...(await provisionFlaresolverrProxy(rest)) };
    }

    return { ok: true, action, problem: null, ...(await removeFlaresolverrProxy(rest)) };
  } catch (error) {
    if (!(error instanceof WiringError)) throw error;

    return { ok: false, action, problem: error.message };
  }
}
