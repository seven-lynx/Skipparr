import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Where a service's data lives, and the one file that has to be right before it is ever spawned.
 *
 * A Servarr service takes its whole state - its database, its logs, its `config.xml` - from one
 * directory, and reads its bind address and port from that file. So the file has to exist before
 * the first start, with a loopback address and a key we know, or the service comes up on `*` with
 * a key nobody can read until it finished writing the file it already used.
 *
 * The values here are not preferences anyone reads: they are the keys the pinned build answers
 * to, in the order its own first write puts them. The Windows zip has no `package_info`, so its
 * `UpdateMechanism=External` is rewritten to `BuiltIn` on start and `UpdateAutomatically` defaults
 * to true with a six-hour check - a bundled service would replace itself out from under the pin.
 * `UpdateAutomatically=False` is the installed lever that keeps that schedule off.
 *
 * An existing `config.xml` is read and handed back, and one key in it is the exception. It may
 * carry a user's own edit, and a second start that overwrote it would be the product deciding it
 * knows better - but `LaunchBrowser` is not a preference this product can honour. A service that
 * opens the desktop's default browser puts Skipparr's own service in a Firefox tab, which is the
 * thing this application exists to replace, and a start cannot ask first: the tab is already
 * open by the time anyone could. So `LaunchBrowser` True is set to False in place, every other
 * byte of the file untouched, and the header says so rather than leaving it to a reader of the
 * diff. It is the only key this module ever writes into a file it did not write.
 */

/** The three services this product owns, and the only names a path may be built from. */
const SERVICES = ['radarr', 'sonarr', 'prowlarr', 'flaresolverr'];

/** The name each service's installer gives its data directory, on the machine that ran it. */
const TITLES = Object.freeze({ radarr: 'Radarr', sonarr: 'Sonarr', prowlarr: 'Prowlarr' });

/** The Windows environment keys a service's installer and its user-mode build put data under. */
const INSTALL_ROOTS = ['ProgramData', 'APPDATA', 'LOCALAPPDATA'];

/** Loopback, never `*`: nothing here is meant to answer from another machine. */
const BIND = '127.0.0.1';

/** The one key of an existing file that is the product's, never the user's. */
const INVARIANT = 'LaunchBrowser';

/** Written in this order, which is the order the pinned build's own first `config.xml` uses. */
const SEEDED = [
  'BindAddress',
  'Port',
  'LaunchBrowser',
  'ApiKey',
  'UpdateMechanism',
  'UpdateAutomatically',
  'AnalyticsEnabled',
];

/** Named after the file or argument that earned it, the way `RuntimeError` is. */
export class LayoutError extends Error {
  constructor(where, problem) {
    super(`${where} ${problem}`);
    this.name = 'LayoutError';
    this.where = where;
  }
}

/**
 * The directory one service owns: `<root>\data\<service>`.
 *
 * The service name is checked against the three this product starts before it becomes a path,
 * because the name arrives from a plan or a config file rather than from this module.
 */
export function dataDir(root, service) {
  if (typeof root !== 'string' || root === '') {
    throw new LayoutError('data directory', 'was given no root to sit under');
  }
  if (!SERVICES.includes(service)) {
    throw new LayoutError('service', `is not one of ${SERVICES.join(', ')} (${service})`);
  }

  return join(root, 'data', service);
}

/** A key the service will accept: sixteen random bytes written as thirty-two lowercase hex. */
export function apiKey(random = randomBytes) {
  return random(16).toString('hex');
}

/** `&` and the two brackets, so a value that carries one cannot end the element it sits in. */
function escape(value) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function unescape(value) {
  return value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

/** The document, from the six values, refusing to write a file the service would half-read. */
export function configXml(values) {
  const missing = SEEDED.filter((key) => values[key] === undefined);
  if (missing.length > 0) {
    throw new LayoutError('config.xml', `was not given ${missing.join(', ')}`);
  }

  const lines = SEEDED.map((key) => `  <${key}>${escape(String(values[key]))}</${key}>`);

  return `<Config>\n${lines.join('\n')}\n</Config>\n`;
}

/**
 * A `config.xml` read back as plain values, or `null` when the directory holds none.
 *
 * Parsed with one pattern rather than an XML reader: the shape is a flat list of elements this
 * product wrote or the service did, and a parser that accepted more would accept a file this
 * module could not have produced. A file that matches nothing is returned as no values at all,
 * because it is the user's and the next start is not the place to find out what it meant.
 */
export function readConfig(dir) {
  const file = join(dir, 'config.xml');

  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new LayoutError('config.xml', `cannot be read (${error.code ?? error.message})`);
  }

  const values = {};
  for (const match of text.matchAll(/<([A-Za-z][A-Za-z0-9]*)>([^<]*)<\/\1>/g)) {
    values[match[1]] = unescape(match[2]);
  }

  return values;
}

/**
 * The file as it is on disk, with every run of line endings kept: a rewrite of one key must not
 * turn a file the service wrote into a file with different endings everywhere.
 *
 * A `config.xml` is the service's own document, written on Windows with `\r\n` and read back
 * here byte for byte. Rewriting it through a parsed value would reorder nothing but would
 * normalize what the service wrote, and the next diff of a user's file would be every line.
 */
function readText(file) {
  const bytes = readFileSync(file).toString('utf8');

  return bytes.charCodeAt(0) === 0xfeff ? bytes.slice(1) : bytes;
}

/**
 * The same document with the browser switch off, and nothing else changed.
 *
 * One element, replaced in place. The file's endings, spacing, ordering and any key this module
 * has never heard of survive because the only thing that is written is the element itself, and a
 * document that does not carry the element is left as it is: a file this pattern cannot match is
 * not a file this module may rewrite.
 */
export function withoutBrowserLaunch(text) {
  return text.replace(/(<LaunchBrowser>)([^<]*?)(<\/LaunchBrowser>)/g, (whole, open, value, close) =>
    value === 'False' ? whole : `${open}False${close}`,
  );
}

/**
 * Makes the browser switch of an existing `config.xml` off, and reports whether it wrote.
 *
 * `LaunchBrowser` is the one key the product owns (see the header). A file already saying False,
 * or one that does not say it at all, is not written at all: an absent key is the build's default
 * and the start line already carries `nobrowser`, so there is nothing here worth a write.
 */
export function keepBrowserOff(file) {
  const text = readText(file);
  const changed = withoutBrowserLaunch(text);
  if (changed === text) return { file, rewritten: false };

  try {
    writeFileSync(file, changed, 'utf8');
  } catch (error) {
    throw new LayoutError('config.xml', `cannot be rewritten (${error.code ?? error.message})`);
  }

  return { file, rewritten: true };
}

/**
 * The `config.xml` of a service somebody else started, and the key that service accepts.
 *
 * A launched Skipparr seeds its own service's config and knows the key it wrote. A service that
 * already answered on its own port is not one of ours: it was installed and started by the
 * person in front of the window, it reads its own `config.xml` out of its own data directory, and
 * a key this product invented for it is a `401` on every wiring call. So the one key that can be
 * used is the one already in that file, and this is where it is looked for - the installer's
 * machine-wide directory first, then the two per-user ones a portable or user-scope build uses.
 *
 * Nothing is written, moved or rewritten here: an install that is running is read, never
 * configured. A file that cannot be read is treated as absent rather than as a refusal, because a
 * directory this process may not read is a directory that is not this install, and the sentence
 * carried back names every place that was looked in.
 */
export function attachedConfig(service, { env = process.env } = {}) {
  if (!Object.hasOwn(TITLES, service)) {
    throw new LayoutError('service', `is not one of ${Object.keys(TITLES).join(', ')} (${service})`);
  }

  const title = TITLES[service];
  const dirs = INSTALL_ROOTS.filter((name) => typeof env?.[name] === 'string' && env[name] !== '').map(
    (name) => join(env[name], title),
  );

  for (const dir of dirs) {
    let values;
    try {
      values = readConfig(dir);
    } catch {
      continue;
    }
    if (values === null) continue;

    const key = values.ApiKey;
    if (typeof key === 'string' && key !== '') {
      return { service, dirs, dir, file: join(dir, 'config.xml'), apiKey: key, problem: null };
    }

    return {
      service,
      dirs,
      dir,
      file: join(dir, 'config.xml'),
      apiKey: null,
      problem: `is required because ${title} is already running, and ${join(dir, 'config.xml')} carries no ApiKey yet; let ${title} finish starting once, then start Skipparr again`,
    };
  }

  const where = dirs.length === 0 ? 'this machine' : dirs.join(' or ');

  return {
    service,
    dirs,
    dir: null,
    file: null,
    apiKey: null,
    problem: `is required because ${title} is already running, and no config.xml was found in ${where}; start ${title} once from its own install so it writes one, then start Skipparr again`,
  };
}

/**
 * Seeds a service's `config.xml` once, and reports whether this call is the one that wrote it.
 *
 * The write is exclusive, so a file that appeared between the read and the write is a refusal
 * rather than a silent overwrite of whatever wrote it.
 */
export function seedConfig({ dir, port, apiKey: key, bind = BIND, random = randomBytes }) {
  if (typeof dir !== 'string' || dir === '') {
    throw new LayoutError('config.xml', 'was given no directory to be written into');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new LayoutError('config.xml', `was given no usable Port (${port})`);
  }
  if (bind !== BIND) {
    throw new LayoutError('config.xml', `was given a bind address that is not loopback (${bind})`);
  }

  const file = join(dir, 'config.xml');
  const existing = readConfig(dir);
  if (existing !== null) return { file, created: false, values: existing };

  const values = {
    BindAddress: bind,
    Port: String(port),
    LaunchBrowser: 'False',
    ApiKey: key ?? apiKey(random),
    UpdateMechanism: 'External',
    UpdateAutomatically: 'False',
    AnalyticsEnabled: 'False',
  };

  mkdirSync(dir, { recursive: true });
  try {
    writeFileSync(file, configXml(values), { encoding: 'utf8', flag: 'wx' });
  } catch (error) {
    throw new LayoutError('config.xml', `cannot be written (${error.code ?? error.message})`);
  }

  return { file, created: true, values };
}

/**
 * The port each service asks for by default, in the order a user expects to find them.
 *
 * Not a constant we invented: 7878, 8989 and 9696 are the ports the three projects listen on,
 * and 8191 is FlareSolverr's own default, so a user with a browser bookmark or a firewall rule
 * already knows where to look.
 */
export const PREFERRED = { radarr: 7878, sonarr: 8989, prowlarr: 9696, flaresolverr: 8191 };

/** Where a port goes when the preferred one is somebody else's: a range that is ours. */
export const PORT_RANGE = { from: 17000, to: 17999 };

/** The three answers a probe may give, and the whole vocabulary of this part of the module. */
const VERDICTS = ['free', 'taken', 'service'];

/**
 * One question to the port, refused if the answer is not one of the three.
 *
 * The probe is an argument so that no test opens a socket, and so that the same walk can be
 * driven by a real connect, a fake table, or a person debugging by hand. An answer that is not
 * `free`, `taken` or `service` is a refusal rather than a guess: a check that cannot decide is a
 * failure, and the failure here would be starting a service on a port nobody verified.
 */
async function ask(probe, port) {
  const verdict = await probe(port);
  if (!VERDICTS.includes(verdict)) {
    throw new LayoutError(`port ${port}`, `probe answered ${JSON.stringify(verdict)} instead of free, taken or service`);
  }

  return verdict;
}

/**
 * The port one service gets, and whether it is ours to start or one to attach to.
 *
 * A preferred port that a service already answers its own ping on is an install to attach to,
 * never one to take over: killing it or starting a second process against its database is how a
 * user loses their library. When the preferred port is taken by something that is not a service,
 * the walk starts at 17000 and skips everything that answers, ours or not.
 *
 * A port a `config.xml` already names is a different question - the file and the choice have to
 * agree, so a remembered port taken by a foreign process is a refusal rather than a quiet move
 * to another port the service would not be reading.
 */
export async function allocatePort({ service, probe, remembered = null }) {
  if (typeof probe !== 'function') {
    throw new LayoutError('ports', `has no probe to ask about ${service}`);
  }
  if (!SERVICES.includes(service)) {
    throw new LayoutError('service', `is not one of ${SERVICES.join(', ')} (${service})`);
  }

  if (remembered !== null) {
    const verdict = await ask(probe, remembered);

    if (verdict === 'service') return { port: remembered, attach: true };
    if (verdict === 'free') return { port: remembered, attach: false };

    throw new LayoutError(
      `config.xml Port ${remembered}`,
      'is answered by a process that is not this service; free it or remove the file',
    );
  }

  const preferred = PREFERRED[service];
  const first = await ask(probe, preferred);

  if (first === 'service') return { port: preferred, attach: true };
  if (first === 'free') return { port: preferred, attach: false };

  for (let port = PORT_RANGE.from; port <= PORT_RANGE.to; port++) {
    if ((await ask(probe, port)) === 'free') return { port, attach: false };
  }

  throw new LayoutError('ports', `has no free port in ${PORT_RANGE.from}-${PORT_RANGE.to}`);
}

/**
 * Everything a service needs before it is spawned: a directory, a port, a key and the file that
 * holds them, in one call - so the caller cannot seed a port it did not allocate.
 *
 * The port that ends up in `config.xml` is the one returned, and on a second start it is the one
 * the file already named, which is what makes a restart land on the same port the firewall rule
 * and the bookmark were pointed at.
 */
export async function prepareService({
  service,
  root,
  probe,
  bind = BIND,
  random = randomBytes,
  locate = attachedConfig,
} = {}) {
  const dir = dataDir(root, service);

  // FlareSolverr has no config.xml: its data directory is its install directory and its port
  // is allocated without a file to remember one in.
  if (service === 'flaresolverr') {
    const { port, attach } = await allocatePort({ service, probe });
    mkdirSync(dir, { recursive: true });

    return { service, dir, port, attach, config: null, created: false, apiKey: null };
  }

  const existing = readConfig(dir);

  // The one key of a file this module did not write that is still the product's to set.
  if (existing !== null && existing[INVARIANT] === 'True') {
    keepBrowserOff(join(dir, 'config.xml'));
    existing[INVARIANT] = 'False';
  }

  let remembered = null;
  if (existing !== null) {
    if (existing.BindAddress !== BIND) {
      throw new LayoutError(
        'config.xml BindAddress',
        `is not loopback ${BIND} (${existing.BindAddress ?? 'missing'}); this product binds loopback only`,
      );
    }
    remembered = Number(existing.Port);
    if (!Number.isInteger(remembered) || remembered < 1 || remembered > 65535) {
      throw new LayoutError(`config.xml Port (${existing.Port})`, 'is not a port this product can use');
    }
  }

  const { port, attach } = await allocatePort({ service, probe, remembered });

  // A port a service already answers on is an install this product does not own. Seeding a
  // config for it would write a key that service never reads, so every wiring call would answer
  // 401 - and a file under our root would claim a port a process nobody here started is holding.
  // The only key that works is the one in that install's own config, read and never written back.
  if (attach) {
    const found = locate(service) ?? { apiKey: null, file: null, dirs: [], problem: null };
    const key = typeof found.apiKey === 'string' && found.apiKey !== '' ? found.apiKey : null;

    return {
      service,
      dir,
      port,
      attach: true,
      config: null,
      created: false,
      apiKey: key,
      keyProblem:
        key === null
          ? (found.problem ??
            `is required because ${TITLES[service]} is already running, and no config.xml was found; start it once from its own install so it writes one, then start Skipparr again`)
          : null,
    };
  }

  const seeded = seedConfig({ dir, port, bind, random });

  return {
    service,
    dir,
    port,
    attach,
    config: seeded.file,
    created: seeded.created,
    apiKey: seeded.values.ApiKey,
    keyProblem: null,
  };
}
