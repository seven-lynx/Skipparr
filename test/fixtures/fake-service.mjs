import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

/**
 * A stand-in for a Servarr service: it reads the `config.xml` the layout seeded, binds the port
 * named there on loopback, answers `/ping` and its own API, and can be told to crash.
 *
 * It is a stand-in for two things at once. The first is the service's contract with us: the one
 * argument the supervisor passes is the data directory (the same `/data=` the pinned Radarr
 * takes), the port and the key come from the file in that directory, and a keyless API call is
 * refused. The second is the part a unit test cannot hold: a real process tree. It leaves a
 * child of its own behind, so "stopping a service takes its children with it" is a claim about a
 * grandchild that either died or did not.
 *
 * Nothing happens unless it is handed a data directory. `npm test` loads every file under
 * `test/` as a test file, so this one is written to be inert when loaded and to be a service
 * only when the supervisor spawns it.
 */

/** The value of `/data=<dir>` or `--name=value`, which is how a Servarr switch is written. */
function switchValue(name) {
  const found = process.argv.slice(2).find((item) => item.startsWith(`${name}=`));
  return found === undefined ? null : found.slice(name.length + 1);
}

/** The two values this stand-in needs, read the way the real service reads them: by element. */
function configIn(dir) {
  const text = readFileSync(join(dir, 'config.xml'), 'utf8');
  const values = {};

  for (const match of text.matchAll(/<([A-Za-z][A-Za-z0-9]*)>([^<]*)<\/\1>/g)) {
    values[match[1]] = match[2];
  }

  return values;
}

function send(response, status, body) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);

  response.writeHead(status, { 'content-type': typeof body === 'string' ? 'text/plain' : 'application/json' });
  response.end(text);
}

function main(dir) {
  const version = switchValue('--version') ?? '9.9.9.9999';

  let config;
  try {
    config = configIn(dir);
  } catch (error) {
    console.error(`fake service: cannot read config.xml in ${dir} (${error.code ?? error.message})`);
    process.exit(2);
  }

  const port = Number(config.Port);
  const key = config.ApiKey ?? '';

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error(`fake service: config.xml names no usable Port (${config.Port})`);
    process.exit(2);
  }

  // A child of its own, so a stop that reaches only the process we spawned is visible as one.
  const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'ignore',
    windowsHide: true,
  });
  writeFileSync(join(dir, 'service.pid'), String(process.pid), 'utf8');
  writeFileSync(join(dir, 'grandchild.pid'), String(grandchild.pid), 'utf8');

  const server = createServer((request, response) => {
    const url = new URL(request.url, `http://127.0.0.1:${port}`);

    if (url.pathname === '/ping') return send(response, 200, { status: 'OK' });

    if (url.pathname === '/api/v3/system/status') {
      if (url.searchParams.get('apikey') !== key) return send(response, 401, 'Unauthorized');
      return send(response, 200, { version, appName: 'Fake', appData: dir });
    }

    if (url.pathname === '/api/v3/health') return send(response, 200, []);

    if (url.pathname === '/crash') {
      send(response, 200, { crashing: true });
      setTimeout(() => process.exit(7), 10);
      return;
    }

    return send(response, 404, { error: `no route ${url.pathname}` });
  });

  server.on('error', (error) => {
    console.error(`fake service: cannot listen on 127.0.0.1:${port} (${error.code ?? error.message})`);
    process.exit(4);
  });

  server.listen(port, '127.0.0.1', () => {
    console.log(`fake service listening on 127.0.0.1:${port}, version ${version}`);
  });
}

const dir = switchValue('/data');
if (dir !== null) main(dir);
