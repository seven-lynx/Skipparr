import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { builderConfig } from '../scripts/package.mjs';

/**
 * The tray's icon, read from the file rather than from a promise.
 *
 * `app/main.mjs` cannot be imported here - importing Electron is what the whole suite avoids - so the
 * claim is read where it can be: the bytes of the image the tray is built from, and the two files that
 * name it. A tray built from `nativeImage.createEmpty()` is a blank slot in the notification area, and
 * the tray is the only way back to a window that closed to it, so "the icon exists" is a test rather
 * than a review.
 */

const PNG = new URL('../app/assets/tray.png', import.meta.url);

/** The eight bytes that make a file a PNG, so a renamed bitmap is a red suite rather than a blank tray. */
const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

test('the tray image is a real RGBA PNG, thirty-two pixels square', () => {
  const bytes = readFileSync(PNG);

  assert.deepEqual([...bytes.subarray(0, 8)], SIGNATURE, 'a signature Windows will decode');
  assert.equal(bytes.toString('ascii', 12, 16), 'IHDR', 'the header is where PNG puts it');
  assert.equal(bytes.readUInt32BE(16), 32, '32 wide');
  assert.equal(bytes.readUInt32BE(20), 32, '32 tall, not a 1x1 the tray would stretch');
  assert.equal(bytes[24], 8, 'eight bits a channel');
  assert.equal(bytes[25], 6, 'RGBA, so the mark can be round rather than a black square');
  assert.equal(bytes.toString('ascii', bytes.length - 8, bytes.length - 4), 'IEND', 'and it is a whole file');
});

test('the tray is created from the shipped image, and the empty one is only the fallback', () => {
  const main = readFileSync(new URL('../app/main.mjs', import.meta.url), 'utf8');

  assert.match(
    main,
    /const TRAY_ICON = fileURLToPath\(new URL\('\.\/assets\/tray\.png', import\.meta\.url\)\);/,
    'the icon is a path beside the app, so a clone and an install both find it',
  );
  assert.match(main, /nativeImage\.createFromPath\(TRAY_ICON\)/, 'and the tray is built from what that decodes');
  assert.doesNotMatch(main, /icon:\s*nativeImage\.createEmpty\(\)/, 'an icon with no pixels is a tray nobody can click');
  assert.match(
    main,
    /let icon = nativeImage\.createEmpty\(\);/,
    'the empty image is the refusal path, reached only when the file will not decode',
  );
});

test('the image travels in the installer, because the shell is what the builder packs', () => {
  const config = builderConfig({ version: '0.0.1', apps: {}, parts: [] }, { tree: 'the-tree', out: 'the-out' }).config;

  assert.ok(config.files.includes('app/**/*'), 'the shell\'s own files are the app');
  assert.match(
    fileURLToPath(PNG).replaceAll('\\', '/'),
    /\/app\/assets\/tray\.png$/,
    'and the image is under app/, so that one member carries it into the installed build',
  );
});
