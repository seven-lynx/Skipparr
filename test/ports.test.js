import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  LayoutError,
  PREFERRED,
  PORT_RANGE,
  allocatePort,
  configXml,
  prepareService,
  readConfig,
} from '../app/services/layout.mjs';

/**
 * Port choice, decided from a table rather than from a socket: the probe is an argument, so the
 * suite can say "7878 is somebody else's" without being true on the machine that runs it.
 *
 * The cases worth having are the ones where the wrong answer loses a user's install - a live
 * service treated as free, or a port the walk skips being reported as the one we recorded.
 */

/** A probe that answers from a table; every port not named in it is free. */
function probeFrom(table = {}) {
  const asked = [];

  const probe = async (port) => {
    asked.push(port);
    return table[port] ?? 'free';
  };

  return { probe, asked };
}

test('a free preferred port is the port, and the service is ours to start', async () => {
  const { probe, asked } = probeFrom();

  const chosen = await allocatePort({ service: 'radarr', probe });

  assert.deepEqual(chosen, { port: 7878, attach: false });
  assert.deepEqual(asked, [7878], 'the preferred port is asked about first');
});

test('each service asks for the port its own project listens on', async () => {
  assert.deepEqual(PREFERRED, { radarr: 7878, sonarr: 8989, prowlarr: 9696, flaresolverr: 8191 });

  for (const [service, port] of Object.entries(PREFERRED)) {
    const { probe } = probeFrom();

    assert.deepEqual(await allocatePort({ service, probe }), { port, attach: false });
  }
});

test('a taken preferred port is skipped for the first free one in the range', async () => {
  const { probe, asked } = probeFrom({ 7878: 'taken', 17000: 'taken' });

  const chosen = await allocatePort({ service: 'radarr', probe });

  assert.deepEqual(chosen, { port: 17001, attach: false });
  assert.deepEqual(asked, [7878, PORT_RANGE.from, PORT_RANGE.from + 1], 'preferred, then the walk');
});

test('a port a service already answers on is an install to attach to, not to take over', async () => {
  const { probe, asked } = probeFrom({ 7878: 'service' });

  const chosen = await allocatePort({ service: 'radarr', probe });

  assert.deepEqual(chosen, { port: 7878, attach: true });
  assert.deepEqual(asked, [7878], 'nothing is probed after the answer that matters');
});

test('a service found inside the walk is skipped, because it is not the one we asked about', async () => {
  const { probe } = probeFrom({ 7878: 'taken', 17000: 'service' });

  assert.deepEqual(await allocatePort({ service: 'radarr', probe }), { port: 17001, attach: false });
});

test('a port the config already names is reused, so a restart lands where it did before', async () => {
  const { probe, asked } = probeFrom();

  const chosen = await allocatePort({ service: 'radarr', probe, remembered: 17999 });

  assert.deepEqual(chosen, { port: 17999, attach: false });
  assert.deepEqual(asked, [17999], 'the remembered port alone, not the preferred one');
});

test('a remembered port a service answers on is that install to attach to', async () => {
  const { probe } = probeFrom({ 17999: 'service' });

  assert.deepEqual(await allocatePort({ service: 'radarr', probe, remembered: 17999 }), {
    port: 17999,
    attach: true,
  });
});

test('a remembered port someone else owns is refused, not quietly moved', async () => {
  const { probe } = probeFrom({ 17999: 'taken' });

  await assert.rejects(allocatePort({ service: 'radarr', probe, remembered: 17999 }), (error) => {
    assert.ok(error instanceof LayoutError);
    assert.match(error.message, /^config\.xml Port 17999 is answered by a process that is not this service/);
    return true;
  });
});

test('a range with nothing free is a refusal that names the range', async () => {
  const full = Object.fromEntries(
    Array.from({ length: PORT_RANGE.to - PORT_RANGE.from + 1 }, (_, index) => [PORT_RANGE.from + index, 'taken']),
  );
  const { probe } = probeFrom({ 7878: 'taken', ...full });

  await assert.rejects(allocatePort({ service: 'radarr', probe }), /ports has no free port in 17000-17999/);
});

test('a probe that answers outside the three verdicts is refused rather than guessed at', async () => {
  await assert.rejects(
    allocatePort({ service: 'radarr', probe: async () => 'maybe' }),
    /port 7878 probe answered "maybe" instead of free, taken or service/,
  );
  await assert.rejects(
    allocatePort({ service: 'radarr', probe: undefined }),
    /ports has no probe to ask about radarr/,
  );
});

/** A root a test owns, removed even when the test fails. */
function root(t) {
  const dir = mkdtempSync(join(tmpdir(), 'skipparr-ports-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  return dir;
}

test('one call prepares a service, and the port it recorded is the port it returns', async (t) => {
  const base = root(t);
  const { probe } = probeFrom({ 7878: 'taken', 17000: 'taken' });

  const prepared = await prepareService({ service: 'radarr', root: base, probe });

  assert.equal(prepared.dir, join(base, 'data', 'radarr'));
  assert.equal(prepared.port, 17001);
  assert.equal(prepared.attach, false);
  assert.equal(prepared.created, true);
  assert.match(prepared.apiKey, /^[0-9a-f]{32}$/);
  assert.equal(readConfig(prepared.dir).Port, '17001', 'the file names the port that was chosen');
});

test('a second prepare reuses the recorded port instead of allocating again', async (t) => {
  const base = root(t);
  const first = await prepareService({ service: 'radarr', root: base, probe: probeFrom({ 7878: 'taken' }).probe });

  const second = probeFrom();
  const again = await prepareService({ service: 'radarr', root: base, probe: second.probe });

  assert.equal(again.port, first.port, 'the same port it used last time');
  assert.equal(again.created, false, 'and the same file');
  assert.equal(again.apiKey, first.apiKey);
  assert.deepEqual(second.asked, [first.port], 'only the remembered port is asked about');
});

test('a config whose port is not a port is refused before any spawn', async (t) => {
  const base = root(t);
  const prepared = await prepareService({ service: 'radarr', root: base, probe: probeFrom().probe });

  const broken = readConfig(prepared.dir);
  broken.Port = 'soon';
  writeFileSync(join(prepared.dir, 'config.xml'), configXml(broken), 'utf8');

  await assert.rejects(
    prepareService({ service: 'radarr', root: base, probe: probeFrom().probe }),
    /config\.xml Port \(soon\) is not a port this product can use/,
  );
});

test('a FlareSolverr prepare allocates 8191 and writes no config.xml', async (t) => {
  const base = root(t);

  const prepared = await prepareService({ service: 'flaresolverr', root: base, probe: probeFrom().probe });

  assert.equal(prepared.port, 8191);
  assert.equal(prepared.dir, join(base, 'data', 'flaresolverr'));
  assert.equal(prepared.config, null);
  assert.equal(prepared.apiKey, null);
  assert.equal(existsSync(join(prepared.dir, 'config.xml')), false, 'no config file to seed or read');
  assert.equal(readConfig(prepared.dir), null);
});

test('a remembered config that binds anything but loopback is refused before any spawn', async (t) => {
  const base = root(t);
  const prepared = await prepareService({ service: 'radarr', root: base, probe: probeFrom().probe });

  const wide = readConfig(prepared.dir);
  wide.BindAddress = '*';
  writeFileSync(join(prepared.dir, 'config.xml'), configXml(wide), 'utf8');

  await assert.rejects(
    prepareService({ service: 'radarr', root: base, probe: probeFrom().probe }),
    /config\.xml BindAddress is not loopback 127\.0\.0\.1 \(\*\); this product binds loopback only/,
  );
});
