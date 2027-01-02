import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { downloadAsset } from '../app/updater.mjs';

const bytes = Buffer.from('the installer, as bytes, and not a program\n'.repeat(8));
const sha512 = createHash('sha512').update(bytes).digest('base64');

async function serve(t, handler) {
  const asked = [];
  const server = createServer((request, response) => {
    asked.push(request.url);
    handler(request, response);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  return { base: `http://127.0.0.1:${server.address().port}`, asked };
}

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'skipparr-refuse-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  return dir;
}

test('a feed naming a different host is refused before the request', async (t) => {
  const into = scratch(t);
  let reached = 0;
  const { base } = await serve(t, (request, response) => {
    reached += 1;
    response.writeHead(200);
    response.end(bytes);
  });

  const lookalike = 'https://github.com.evil.example/seven-lynx/skipparr/releases/latest/download/latest.yml';
  // A feed whose host is not the one the drill widened to, wearing the loopback prefix so the
  // widening is what has to refuse it - a prefix test alone would have called this allowed.
  const smuggle = `http://127.0.0.1:${new URL(base).port}@evil.example/Skipparr-9.9.9-win-x64.exe`;
  for (const feed of [lookalike, smuggle]) {
    await assert.rejects(
      downloadAsset({
        asset: { url: 'Skipparr-9.9.9-win-x64.exe', size: bytes.length, sha512 },
        into,
        feed: `${feed}/latest.yml`,
        allow: `${base}/`,
      }),
      /refused .*/,
      feed,
    );
  }
  assert.equal(reached, 0, 'nothing was asked of the server the feed pointed at');
});

test('an address with credentials or a port is refused whatever the feed', async (t) => {
  const into = scratch(t);
  const asset = { url: 'Skipparr-9.9.9-win-x64.exe', size: bytes.length, sha512 };

  await assert.rejects(
    downloadAsset({ asset, into, feed: 'https://user:pass@github.com/seven-lynx/skipparr/releases/latest/download/latest.yml' }),
    /refused .*carries credentials/,
  );
  await assert.rejects(
    downloadAsset({ asset, into, feed: 'https://github.com:8443/seven-lynx/skipparr/releases/latest/download/latest.yml' }),
    /refused .*not the release host/,
  );
  await assert.rejects(
    downloadAsset({ asset, into, feed: 'http://github.com/seven-lynx/skipparr/releases/latest/download/latest.yml' }),
    /refused .*is not https/,
  );
  await assert.rejects(
    downloadAsset({ asset, into, feed: 'https://github.com/other/repo/releases/latest/download/latest.yml' }),
    /refused .*not under this repository's releases/,
  );
  assert.deepEqual(readdirSync(into), [], 'no refused address wrote anything');
});

test('a response larger than the feed size is cut and refused', async (t) => {
  const into = scratch(t);
  let sent = 0;
  const { base, asked } = await serve(t, (request, response) => {
    if (request.url === '/latest.yml') {
      response.writeHead(200);
      response.end('version: 9.9.9\n');
      return;
    }
    // A stream that never ends on its own: the reader is what has to stop it at the feed's size,
    // because a response with no content-length is the shape a mirror sending 50 MB of padding for
    // a 2 MB installer answers with, and reading it whole is reading it into this process first.
    response.writeHead(200, { 'content-type': 'application/octet-stream' });
    const chunk = Buffer.from('A'.repeat(1024));
    const pump = () => {
      while (!response.writableEnded && response.write(chunk)) {
        sent += chunk.length;
        if (sent > bytes.length + 64 * 1024) {
          response.end();
          return;
        }
      }
    };
    response.on('drain', pump);
    pump();
  });

  await assert.rejects(
    downloadAsset({
      asset: { url: 'Skipparr-9.9.9-win-x64.exe', size: bytes.length, sha512 },
      into,
      feed: `${base}/latest.yml`,
      allow: `${base}/`,
    }),
    /larger than the size/,
  );
  assert.deepEqual(readdirSync(into), [], 'nothing was left in the folder');
  assert.equal(asked.length, 1, 'only the one refused request was made');
});

test('a body the size of the feed and none of its bytes is refused, not written', async (t) => {
  const into = scratch(t);
  const { base } = await serve(t, (request, response) => {
    if (request.url === '/latest.yml') {
      response.writeHead(200);
      response.end('version: 9.9.9\n');
      return;
    }
    response.writeHead(200, { 'content-type': 'application/octet-stream' });
    response.end(Buffer.alloc(bytes.length, 0x41));
  });

  await assert.rejects(
    downloadAsset({
      asset: { url: 'Skipparr-9.9.9-win-x64.exe', size: bytes.length, sha512 },
      into,
      feed: `${base}/latest.yml`,
      allow: `${base}/`,
    }),
    /sha512 .*, got .*/,
  );
  assert.deepEqual(readdirSync(into), [], 'the bytes that did not verify were deleted, .part included');
});

test('a path traversal file name in the feed is ignored and nothing is written outside', async (t) => {
  const into = scratch(t);
  const parent = join(into, '..');

  await assert.rejects(
    downloadAsset({
      asset: { url: '../../escaped.exe', size: bytes.length, sha512 },
      into,
      feed: 'http://127.0.0.1:1/latest.yml',
      allow: 'http://127.0.0.1:1/',
    }),
    /no file name/,
  );
  assert.equal(readdirSync(parent).includes('escaped.exe'), false);
});
