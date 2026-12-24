import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { boot, probePort } from '../app/boot.mjs';

/**
 * A launch, driven without a service, a window or a socket.
 *
 * The real boot starts three real binaries behind a real window; the suite never does, so every
 * collaborator is handed in - the layout's prepare, the supervisor, the ping, the tree and the
 * register the quit path owns. What is left to prove is the launch's own judgement: the order,
 * one executable path per service, a refusal that is a row the walk continues past, an install
 * that is adopted rather than fought over, and a registration that arrives before the process it
 * is meant to stop.
 */

/** The pin's order, spelled out here rather than read from the module under test. */
const ORDER = ['radarr', 'sonarr', 'prowlarr'];

/** The executable each service's directory carries, as the archive spells it. */
const EXECUTABLES = { radarr: 'Radarr.exe', sonarr: 'Sonarr.exe', prowlarr: 'Prowlarr.exe' };

/** The port the layout gives each service in these tests, before anything is allocated. */
const PORT = { radarr: 7001, sonarr: 7002, prowlarr: 7003, flaresolverr: 8191 };

/** A directory under the OS temp that the test deletes when it ends. */
function scratch(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), `skipparr-boot-${prefix}-`));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  return dir;
}

/** A tree shaped like `vendor/`: one directory per service, holding that service's exe. */
function tree(t, { missing = [] } = {}) {
  const dir = scratch(t, 'tree');

  for (const service of ORDER) {
    mkdirSync(join(dir, service), { recursive: true });
    if (!missing.includes(service)) writeFileSync(join(dir, service, EXECUTABLES[service]), 'x');
  }

  return dir;
}

/** A layout that records what it was asked and answers a fixed port per service, or refuses. */
function layout({ attach = [], fail = [] } = {}) {
  const asked = [];

  async function prepare({ service, root, probe }) {
    asked.push({ service, root, probe });
    if (fail.includes(service)) throw new Error(`${service} has no free port in 17000-17999`);

    return {
      service,
      dir: join(root, 'data', service),
      port: PORT[service],
      apiKey: `${service}-key`,
      attach: attach.includes(service),
    };
  }

  return { asked, prepare };
}

/**
 * A supervisor per service: it records the tree it was handed, and answers a start or a refusal.
 *
 * A refusal carries the tail the real supervisor attaches, because the row has to quote the
 * child's own last line - the reason a start failed is in that line and nowhere else.
 */
function fleet({ failToStart = [], trace = [] } = {}) {
  const built = [];

  function supervisor({ service, exe, dir, port, ping }) {
    const entry = { service, exe, dir, port, ping, started: 0, stopped: 0 };
    built.push(entry);

    return {
      service,
      status: () => ({ service, state: 'idle' }),
      async start() {
        entry.started += 1;
        trace.push(`start:${service}`);
        if (failToStart.includes(service)) {
          const error = new Error(`${exe} exited with code 1 before it answered ping`);
          error.tail = ['Starting Sonarr', 'Fatal|Console|Unable to bind'];
          throw error;
        }

        return { service, state: 'running' };
      },
      async stop() {
        entry.stopped += 1;

        return { service, state: 'stopped' };
      },
    };
  }

  return { built, supervisor };
}

/** A probe that answers one verdict, for a launch that is not about ports. */
const free = async () => 'free';

/** A socket stand-in: a connect that answers one of the events a probe listens for. */
function socket(answer) {
  const asked = [];

  const connect = (options) => {
    asked.push(options);
    const fake = new EventEmitter();
    fake.destroyed = false;
    fake.setTimeout = () => {};
    fake.destroy = () => {
      fake.destroyed = true;
    };
    setImmediate(() => fake.emit(answer, ...(answer === 'error' ? [new Error('connect ECONNREFUSED')] : [])));

    return fake;
  };

  return { asked, connect };
}

test('a launch starts one supervisor per service, from the tree, in the pin order', async (t) => {
  const dir = tree(t);
  const laid = layout();
  const trace = [];
  const handed = [];
  const pinged = [];
  const fleetOf = fleet({ trace });

  const launched = await boot({
    tree: dir,
    root: '/data',
    probe: free,
    prepare: laid.prepare,
    supervisor: fleetOf.supervisor,
    ping: async ({ port }) => {
      pinged.push(port);

      return { status: 'OK' };
    },
    register: (supervisor) => {
      handed.push(supervisor.service);
      trace.push(`register:${supervisor.service}`);
    },
  });

  assert.deepEqual(
    fleetOf.built.map((entry) => entry.exe),
    ORDER.map((service) => join(dir, service, EXECUTABLES[service])),
    'each service is started from its own directory in the tree',
  );
  assert.deepEqual(
    fleetOf.built.map((entry) => entry.service),
    ORDER,
    "the pin's order, not an order of arrival",
  );
  assert.deepEqual(fleetOf.built.map((entry) => entry.port), ORDER.map((service) => PORT[service]));
  assert.deepEqual(launched.ports, PORT, 'the window is handed the ports the launch prepared');
  assert.deepEqual(launched.refused, []);
  assert.equal(launched.ok, true);
  assert.deepEqual(launched.services.map((row) => row.state), ['running', 'running', 'running']);
  assert.deepEqual(laid.asked.map((entry) => entry.root), ['/data', '/data', '/data']);

  await fleetOf.built[1].ping(PORT.sonarr);
  assert.deepEqual(pinged, [PORT.sonarr], 'the supervisor waits on the ping the launch was handed');

  assert.deepEqual(
    trace,
    ORDER.flatMap((service) => [`register:${service}`, `start:${service}`]),
    'a supervisor is registered before it is started, so a quit during a boot can reach it',
  );
  assert.deepEqual(handed, ORDER);
});

test('a service that refused is a named row, and the other two still start', async (t) => {
  const fleetOf = fleet({ failToStart: ['sonarr'] });

  const launched = await boot({
    tree: tree(t),
    root: '/data',
    probe: free,
    prepare: layout().prepare,
    supervisor: fleetOf.supervisor,
  });

  assert.equal(launched.ok, false);
  assert.deepEqual(launched.refused, ['sonarr']);
  assert.deepEqual(
    launched.services.map((row) => row.state),
    ['running', 'failed', 'running'],
    'one failure does not hide the two behind it',
  );

  const sonarr = launched.services[1];
  assert.match(sonarr.problem, /exited with code 1 before it answered ping/);
  assert.match(sonarr.problem, /\(last: Fatal\|Console\|Unable to bind\)/, "the row quotes the child's own last line");
  assert.equal(sonarr.supervisor, null, 'a service that never started holds no supervisor');
  assert.equal(launched.ports.sonarr, PORT.sonarr, 'its tab still points at the port it was prepared on');
});

test('a tree without a service names it, and never prepares a port for it', async (t) => {
  const laid = layout();
  const fleetOf = fleet();

  const launched = await boot({
    tree: tree(t, { missing: ['sonarr'] }),
    root: '/data',
    probe: free,
    prepare: laid.prepare,
    supervisor: fleetOf.supervisor,
  });

  assert.deepEqual(
    laid.asked.map((entry) => entry.service),
    ['radarr', 'prowlarr'],
    'a port is not allocated for a binary the tree has not got',
  );
  assert.match(launched.services[1].problem, /the tree holds no sonarr\/Sonarr\.exe/);
  assert.deepEqual(launched.refused, ['sonarr']);
  assert.equal(launched.services[1].port, null);
  assert.equal(launched.ports.sonarr, 8989, 'the tab points where a user expects it, not at nothing');
});

test('a service already answering on its port is adopted, not started', async (t) => {
  const fleetOf = fleet();
  const handed = [];

  const launched = await boot({
    tree: tree(t),
    root: '/data',
    probe: free,
    prepare: layout({ attach: ['radarr'] }).prepare,
    supervisor: fleetOf.supervisor,
    register: (supervisor) => handed.push(supervisor.service),
  });

  assert.deepEqual(
    fleetOf.built.map((entry) => entry.service),
    ['sonarr', 'prowlarr'],
    'no second process against an install that is already running',
  );
  assert.deepEqual(handed, ['sonarr', 'prowlarr'], 'a process that is not ours to stop is not registered for the quit path');
  assert.equal(launched.services[0].state, 'attached');
  assert.equal(launched.services[0].attach, true);
  assert.equal(launched.ok, true, 'an install to attach to is not a refusal');
});

test('a prepare that refuses is a named row, with no port invented for it', async (t) => {
  const fleetOf = fleet();

  const launched = await boot({
    tree: tree(t),
    root: '/data',
    probe: free,
    prepare: layout({ fail: ['prowlarr'] }).prepare,
    supervisor: fleetOf.supervisor,
  });

  assert.match(launched.services[2].problem, /prowlarr has no free port in 17000-17999/);
  assert.deepEqual(fleetOf.built.map((entry) => entry.service), ['radarr', 'sonarr']);
  assert.equal(launched.services[2].port, null);
  assert.equal(launched.ports.prowlarr, 9696, 'the preferred port, because none was allocated');
  assert.deepEqual(launched.refused, ['prowlarr']);
});

test('a launch with no tree, no root or no probe is refused before anything starts', async () => {
  const laid = layout();
  const fleetOf = fleet();
  const common = { root: '/data', probe: free, prepare: laid.prepare, supervisor: fleetOf.supervisor };

  await assert.rejects(boot({ ...common }), /boot was given no tree to start a service from/);
  await assert.rejects(boot({ ...common, tree: '' }), /boot was given no tree to start a service from/);
  await assert.rejects(boot({ ...common, tree: 'tree', root: '' }), /boot was given no data root to own/);
  await assert.rejects(boot({ ...common, tree: 'tree', probe: null }), /boot was given no port probe to ask the layout with/);
  await assert.rejects(boot({ ...common, tree: 'tree', register: 'no' }), /boot was given a register that is not a function/);

  assert.deepEqual(laid.asked, [], 'nothing was prepared');
  assert.deepEqual(fleetOf.built, [], 'nothing was started');
});

test('the optional FlareSolverr is ensured, prepared and started only when asked for', async (t) => {
  const dir = tree(t);
  const root = scratch(t, 'root');
  mkdirSync(join(root, 'data', 'flaresolverr'), { recursive: true });
  writeFileSync(join(root, 'data', 'flaresolverr', 'flaresolverr.exe'), 'x');
  const trace = [];
  const fleetOf = fleet({ trace });
  const laid = layout();

  const launched = await boot({
    tree: dir,
    root,
    probe: free,
    optional: ['flaresolverr'],
    ensure: async ({ service, root: at }) => {
      trace.push(`ensure:${service}:${at === root}`);
    },
    prepare: laid.prepare,
    supervisor: fleetOf.supervisor,
    register: (supervisor) => trace.push(`register:${supervisor.service}`),
  });

  assert.deepEqual(laid.asked.map((entry) => entry.service), ['radarr', 'sonarr', 'prowlarr', 'flaresolverr']);
  assert.deepEqual(
    fleetOf.built.map((entry) => entry.exe),
    [
      ...ORDER.map((service) => join(dir, service, EXECUTABLES[service])),
      join(root, 'data', 'flaresolverr', 'flaresolverr.exe'),
    ],
    'the optional fourth starts from the app data root, not the vendor tree',
  );
  assert.deepEqual(launched.services.map((row) => row.state), ['running', 'running', 'running', 'running']);
  assert.equal(launched.ports.flaresolverr, 8191);
  assert.deepEqual(trace, [
    'register:radarr',
    'start:radarr',
    'register:sonarr',
    'start:sonarr',
    'register:prowlarr',
    'start:prowlarr',
    'ensure:flaresolverr:true',
    'register:flaresolverr',
    'start:flaresolverr',
  ]);
});

test('boot never imports Electron, so a launch needs no display', () => {
  const text = readFileSync(new URL('../app/boot.mjs', import.meta.url), 'utf8');

  assert.ok(!/from\s+['"]electron['"]/.test(text), 'a launch that imported Electron would need a window to run');
});

test('a port nothing answers on is free, and the host asked is loopback', async () => {
  const held = socket('error');
  const pinged = [];

  const verdict = await probePort(7878, {
    connect: held.connect,
    ping: async ({ port }) => {
      pinged.push(port);

      return { status: 'OK' };
    },
  });

  assert.equal(verdict, 'free');
  assert.deepEqual(held.asked, [{ host: '127.0.0.1', port: 7878 }], 'the probe asks this machine and no other');
  assert.deepEqual(pinged, [], 'nothing is asked of a port nobody holds');
});

test("a port our own service answers on is service, and anything else holding it is taken", async () => {
  const answers = async () => ({ status: 'OK' });
  const refuses = async () => {
    throw new Error('ping answered 404');
  };

  assert.equal(await probePort(7878, { connect: socket('connect').connect, ping: answers }), 'service');
  assert.equal(await probePort(7878, { connect: socket('connect').connect, ping: refuses }), 'taken');
  assert.equal(
    await probePort(7878, { connect: socket('timeout').connect, ping: refuses }),
    'taken',
    'something holds the port and will not answer, which is not free',
  );
});

test('a probe for something that is not a port is refused', async () => {
  await assert.rejects(probePort(0, { connect: socket('error').connect }), /port 0 is not a port to probe/);
  await assert.rejects(probePort('7878', { connect: socket('error').connect }), /is not a port to probe/);
});
