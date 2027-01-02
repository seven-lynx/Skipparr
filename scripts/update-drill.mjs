/**
 * The update path, drilled end to end against a fake release server on loopback.
 *
 * What this proves and what it does not: it proves that the reader, the downloader and the verifier
 * agree - the feed is read, the file is fetched, its size and sha512 are checked, and a file one byte
 * off is refused and deleted. It deliberately does not run any installer. The fixture bodies are
 * small text, and `--install` is refused, because executing anything here would be executing a file
 * this repository did not build.
 *
 * The real-installer drill - build the NSIS installer, serve it, run it with /S into a temp folder -
 * is the owner's, and is left out of this tree until they ask for it: it installs a program on their
 * machine, and this step is not allowed to do that.
 *
 * Nothing reaches GitHub: the server is `node:http` on 127.0.0.1 and a port the OS picks.
 */

import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { downloadAsset, readUpdate } from '../app/updater.mjs';

/** The installer a person would be sent to: not a program, and not the real one. */
const INSTALLER = Buffer.from('Skipparr fixture installer - this file is bytes, not a program\n'.repeat(4));

/** The same bytes with one changed, which is the download a mirror tampered with. */
const TAMPERED = Buffer.from(INSTALLER);

TAMPERED[0] = TAMPERED[0] ^ 0x01;

const sha512 = (bytes) => createHash('sha512').update(bytes).digest('base64');

/** The feed of a release one version ahead, naming the fixture and its real size and hash. */
function feedFor(version) {
  return [
    `version: ${version}`,
    'files:',
    `  - url: Skipparr-${version}-win-x64.exe`,
    `    sha512: ${sha512(INSTALLER)}`,
    `    size: ${INSTALLER.length}`,
    `path: Skipparr-${version}-win-x64.exe`,
    `sha512: ${sha512(INSTALLER)}`,
    '',
  ].join('\n');
}

/**
 * A loopback server answering the feed and the installer, and counting what was asked for.
 *
 * `tamper` flips one bit of whatever body it serves, which is the mirror that answers 200 with the
 * wrong bytes - the case a size check catches when the length changes and a hash check catches when
 * it does not. `every` is what the tampering download asks for, so the honest copy is still served
 * to the cases that are meant to succeed.
 */
async function releaseServer({ serve = INSTALLER, version = '9.9.9', tamper = null } = {}) {
  const asked = [];

  const server = createServer((request, response) => {
    asked.push(request.url);

    if (request.url === '/latest.yml') {
      response.writeHead(200, { 'content-type': 'text/yaml' });
      response.end(feedFor(version));

      return;
    }
    if (request.url === `/Skipparr-${version}-win-x64.exe`) {
      response.writeHead(200, { 'content-type': 'application/octet-stream' });
      response.end(serve);

      return;
    }
    if (tamper !== null && request.url === `/${tamper}`) {
      const changed = Buffer.from(serve);
      changed[0] = changed[0] ^ 0x01;
      response.writeHead(200, { 'content-type': 'application/octet-stream' });
      response.end(changed);

      return;
    }

    response.writeHead(404);
    response.end('not here');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  return {
    base: `http://127.0.0.1:${server.address().port}`,
    asked,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/**
 * The origin a drill in this tree may fetch from: the loopback server it just started.
 *
 * A shipped launch fetches only from GitHub over https, and the check that says so lives in
 * `downloadAsset` where a drill cannot switch it off. This is the one thing a drill adds - `http` on
 * 127.0.0.1 - so the size check, the hash check and the rename are the same code the owner's update
 * runs.
 */
const ALLOW = (served) => `${served.base}/`;

/**
 * The four lines the drill prints, on a folder under the OS temp that it removes afterwards.
 *
 * `log` is what a caller reads; this function returns the lines so a test can assert them without
 * capturing stdout.
 */
export async function drill({ log = () => {} } = {}) {
  const into = mkdtempSync(join(tmpdir(), 'skipparr-drill-'));
  const lines = [];
  const say = (line) => {
    lines.push(line);
    log(line);
  };

  let served = null;
  try {
    served = await releaseServer();

    // The check: the feed read through the real reader, with only its URL and its GET swapped.
    const answer = await readUpdate({ current: '0.2.1', feed: `${served.base}/latest.yml` });
    if (answer.state !== 'available') throw new Error(`check: ${answer.state} ${answer.reason ?? ''}`);
    say(`check: ${answer.current} -> ${answer.latest}`);

    // The download: fetched into the temp folder and hashed there.
    const landed = await downloadAsset({ asset: answer.asset, into, feed: `${served.base}/latest.yml`, allow: ALLOW(served) });
    say(`download: ${landed.size} bytes, sha512 ${landed.sha512 === answer.asset.sha512 ? 'ok' : 'mismatch'}`);
    if (landed.sha512 !== answer.asset.sha512) throw new Error('download: the hash did not match after saving');

    // Verify, read back: the file on disk hashed again is the one the feed named.
    const again = await downloadAsset({ asset: answer.asset, into, feed: `${served.base}/latest.yml`, allow: ALLOW(served) });
    say(`verify: ${again.reused === true ? 'ok, reused the file already there' : 'not reused, which is wrong'}`);
    if (again.reused !== true) throw new Error('verify: a verified file was downloaded twice');

    // The refusal: a body one byte off is deleted, and the reason names which fact disagreed.
    let refusal = null;
    served.close();
    served = await releaseServer({ tamper: 'Skipparr-9.9.9-win-x64.exe.other' });
    const tampered = await readUpdate({ current: '0.2.1', feed: `${served.base}/latest.yml` });
    try {
      await downloadAsset({
        asset: { ...tampered.asset, url: 'Skipparr-9.9.9-win-x64.exe.other' },
        into,
        feed: `${served.base}/latest.yml`,
        allow: ALLOW(served),
      });
      throw new Error('refuse: a tampered body was accepted');
    } catch (error) {
      if (!/sha512/.test(error.message)) throw error;
      refusal = error.message;
    }
    const left = readdirSync(into).filter((name) => name.endsWith('.other'));
    say(`refuse: ${refusal.replace('download Skipparr-9.9.9-win-x64.exe.other ', '')} - ${left.length === 0 ? 'deleted' : 'LEFT ON DISK'}`);
    if (left.length !== 0) throw new Error('refuse: the file that did not verify was left behind');

    say('install: not run - the real-installer drill is the owner\'s');

    return lines;
  } finally {
    if (served !== null) await served.close();
    rmSync(into, { recursive: true, force: true });
  }
}

/** The CLI: `node scripts/update-drill.mjs [--dry-run]`. */
async function main(argv) {
  if (argv.includes('--install')) {
    console.error('refused: this drill never runs an installer; the real one is the owner\'s to run');

    return 2;
  }

  if (argv.includes('--dry-run')) {
    console.log('would: serve a fixture feed and installer on 127.0.0.1, read it, download it, hash it, refuse a tampered copy');
    console.log('would: print check, download, verify and refuse lines from a temp folder, then delete it');
    console.log('would not: reach GitHub, run any installer, or write outside the OS temp folder');

    return 0;
  }

  const lines = await drill({ log: (line) => console.log(line) });

  // Four lines is the shape the step asks for and five is what the drill prints: the last one names
  // the installer it did not run, so a person reading the log cannot think one was installed.
  return lines.length === 5 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  process.exit(await main(process.argv.slice(2)));
}
