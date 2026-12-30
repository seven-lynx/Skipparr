import { existsSync } from 'node:fs';
import { connect as connectPort } from 'node:net';
import { join } from 'node:path';

import { PREFERRED, prepareService } from './services/layout.mjs';
import { ping as loopbackPing } from './services/status.mjs';
import { createSupervisor } from './services/supervisor.mjs';

/**
 * What a launch starts: the three services, from the tree this build carries, behind our page.
 *
 * Nothing here starts a process at import time and nothing here opens a window. The layout's
 * prepare, the supervisor, the ping and the tree are arguments, so the suite drives a whole
 * launch against fakes and never spawns a binary, seeds a directory or opens a socket. The
 * order is the pin's, which is also the order the release gate starts them in.
 *
 * A service that refuses is a row rather than an exception: a launch with Radarr down still has
 * two services and a bar that can name the third, and the walk continues so one failure does
 * not hide the two behind it. What is registered is what the quit path can stop, so a quit
 * after a launch stops what the launch started instead of leaving three children behind.
 *
 * The executable names are repeated here rather than read from the pin's reader: `scripts/` is
 * built and run on a checkout, and the packaged tree ships `app/`, `package.json`, `vendor/` and
 * the notices. A boot that imported the pin would name a path the shipped app cannot reach.
 */

/** The three required services, and the optional fourth a launch walks in the same order. */
export const REQUIRED = ['radarr', 'sonarr', 'prowlarr'];

export const OPTIONAL = ['flaresolverr'];

export const SERVICES = [...REQUIRED, ...OPTIONAL];

/** The executable each service's own directory carries, spelled as its maintainers spell it. */
export const EXECUTABLES = Object.freeze({
  radarr: 'Radarr.exe',
  sonarr: 'Sonarr.exe',
  prowlarr: 'Prowlarr.exe',
  flaresolverr: 'flaresolverr.exe',
});

/** Loopback, never a name: the probe asks this machine and only this machine. */
const BIND = '127.0.0.1';

/** How long a port probe waits for an answer before calling the port answered. */
const PROBE_MS = 500;

/** Named after the launch that could not run, the way `SupervisorError` is. */
export class BootError extends Error {
  constructor(where, problem) {
    super(`${where} ${problem}`);
    this.name = 'BootError';
    this.where = where;
  }
}

/**
 * A refusal in its own words, with the last line the child printed when it left one.
 *
 * The supervisor attaches the tail of the service's own output to a failed start, and that line
 * is the only thing in a launch failure that says why. A row that quoted the exception instead
 * would name the symptom and drop the evidence.
 */
function words(error) {
  const message = error instanceof Error ? error.message : String(error);
  const tail = Array.isArray(error?.tail) && error.tail.length > 0 ? ` (last: ${error.tail.at(-1)})` : '';

  return `${message}${tail}`;
}

/** Whether something holds the port: a connect, a timeout and a refusal, and nothing else. */
function listening(port, connect) {
  return new Promise((resolve) => {
    const socket = connect({ host: BIND, port });
    socket.setTimeout(PROBE_MS);

    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

/**
 * The port probe the layout asks: `free`, `service` or `taken`, which is its whole vocabulary.
 *
 * A port nothing answers on is free and the service starts there. A port our own service
 * answers its ping on is `service`, which is the layout's signal to attach to an install that is
 * already running rather than start a second process against the same port. Anything else that
 * is listening is `taken`, and the layout walks on to the range this product owns.
 */
export async function probePort(port, { connect = connectPort, ping = ({ port: asking }) => loopbackPing({ port: asking }) } = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new BootError(`port ${port}`, 'is not a port to probe');
  }

  if ((await listening(port, connect)) === false) return 'free';

  try {
    await ping({ port });

    return 'service';
  } catch {
    return 'taken';
  }
}

/**
 * Starts the three services and answers what a launch is: a row per service, the ports the
 * window's tabs are built on, and the names of the ones that refused.
 *
 * A service whose executable is missing is named before `prepare` is asked anything, because a
 * port allocated for a binary this tree has not got is a promise nothing keeps. A prepared
 * `attach` means the service already answers on that port: it is adopted, never spawned, and
 * never registered, because its process is not ours to stop.
 *
 * An adopted service is wired with the key its own install holds, and a row that could not find
 * one carries the sentence naming it: the launch still runs and the wizard still wires the other
 * two, because a person who starts their own Radarr should read which service needs a key and how
 * to give it, not a `401` three screens away.
 *
 * The supervisor is registered before its start rather than after it, so a quit arriving during
 * a twenty-second boot still reaches the child. A start that fails leaves its tree ended by the
 * supervisor, and a stop on the supervisor that owned it is a stop with nothing to do.
 */
export async function boot({
  tree,
  root,
  probe,
  prepare = prepareService,
  supervisor = createSupervisor,
  ping = ({ port, service = null }) => loopbackPing({ port, service }),
  register = () => {},
  exists = existsSync,
  optional = [],
  ensure = null,
  locate = undefined,
} = {}) {
  if (typeof tree !== 'string' || tree === '') {
    throw new BootError('boot', 'was given no tree to start a service from');
  }
  if (typeof root !== 'string' || root === '') {
    throw new BootError('boot', 'was given no data root to own');
  }
  if (typeof probe !== 'function') {
    throw new BootError('boot', 'was given no port probe to ask the layout with');
  }
  if (typeof prepare !== 'function') {
    throw new BootError('boot', 'was given no prepare to seed a service with');
  }
  if (typeof supervisor !== 'function') {
    throw new BootError('boot', 'was given no supervisor to start a service with');
  }
  if (typeof ping !== 'function') {
    throw new BootError('boot', 'was given no ping to wait on');
  }
  if (typeof register !== 'function') {
    throw new BootError('boot', 'was given a register that is not a function');
  }
  if (ensure !== null && typeof ensure !== 'function') {
    throw new BootError('boot', 'was given an ensure that is not a function');
  }
  if (!Array.isArray(optional)) {
    throw new BootError('boot', 'was given an optional list that is not a list');
  }
  if (locate !== undefined && typeof locate !== 'function') {
    throw new BootError('boot', 'was given a locate that is not a function');
  }

  const services = [];
  const ports = {};
  for (const service of SERVICES) ports[service] = PREFERRED[service];

  for (const service of SERVICES) {
    if (OPTIONAL.includes(service) && !optional.includes(service)) continue;

    const exe = OPTIONAL.includes(service)
      ? join(root, 'data', service, EXECUTABLES[service])
      : join(tree, service, EXECUTABLES[service]);
    const row = {
      service,
      exe,
      dir: null,
      port: null,
      apiKey: null,
      attach: false,
      state: 'failed',
      supervisor: null,
      problem: null,
    };

    services.push(row);

    // A tab still points where the user expects it to, even when nothing was prepared there.
    ports[service] = PREFERRED[service];

    if (OPTIONAL.includes(service) && ensure !== null) {
      try {
        await ensure({ service, root, tree });
      } catch (error) {
        row.problem = words(error);
        continue;
      }
    }

    if (exists(exe) === false) {
      row.problem = OPTIONAL.includes(service)
        ? `the app data root holds no data/${service}/${EXECUTABLES[service]}`
        : `the tree holds no ${service}/${EXECUTABLES[service]}`;
      continue;
    }

    let prepared;
    try {
      prepared = await prepare({ service, root, probe, locate });
    } catch (error) {
      row.problem = words(error);
      continue;
    }

    row.dir = prepared.dir;
    row.port = prepared.port;
    row.apiKey = prepared.apiKey ?? null;
    ports[service] = prepared.port;

    if (prepared.attach === true) {
      row.attach = true;
      row.state = 'attached';
      row.problem =
        row.apiKey === null && typeof prepared.keyProblem === 'string'
          ? `${service} API key ${prepared.keyProblem}`
          : null;
      continue;
    }

    const started = supervisor({
      service,
      exe,
      dir: prepared.dir,
      port: prepared.port,
      ping: (port) => ping({ port, service }),
    });

    register(started);

    try {
      await started.start();
    } catch (error) {
      row.problem = words(error);
      continue;
    }

    row.state = 'running';
    row.supervisor = started;
  }

  const refused = services.filter((row) => row.state === 'failed').map((row) => row.service);

  return { services, ports, refused, ok: refused.length === 0 };
}
