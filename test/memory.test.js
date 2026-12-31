import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { MemoryError, workingSetBytes } from '../app/memory.mjs';
import { aboutMarkup, measuredFigure } from '../app/renderer/about.js';
import { UNKNOWN } from '../app/renderer/status.js';

/**
 * The one number in the shell: the bytes this application's own processes occupy.
 *
 * `app.getAppMetrics()` reports per process and in kibibytes, so the reading below is the shape
 * Electron hands over on this platform - a main process, two renderers - and every case here is
 * driven from canned numbers. Nothing opens a window, and the panel is the renderer's own
 * formatting module, so a measured reading is fed straight to the function the page paints from.
 */

/** Three processes whose working sets sum to 412 MB: 143360 + 163840 + 114688 KiB. */
const METRICS = [
  { pid: 100, type: 'Browser', memory: { workingSetSize: 143360, peakWorkingSetSize: 150000 } },
  { pid: 101, type: 'Tab', memory: { workingSetSize: 163840, peakWorkingSetSize: 170000 } },
  { pid: 102, type: 'Tab', memory: { workingSetSize: 114688 } },
];

/** The same reading in bytes, which is what the panel is handed. */
const BYTES = 432013312;

test('a reading of three processes is summed into measured bytes', () => {
  assert.equal(workingSetBytes(METRICS), BYTES);
  assert.equal(workingSetBytes(METRICS.slice(0, 1)), 143360 * 1024, 'one process is one working set');
});

test('an empty reading is unknown rather than zero', () => {
  assert.equal(workingSetBytes([]), null, 'nothing was measured, so nothing is stated');
  assert.equal(measuredFigure(null), UNKNOWN);
  assert.equal(measuredFigure(0), UNKNOWN, 'a reading of zero bytes is not a reading');
  assert.equal(measuredFigure(Number.NaN), UNKNOWN);
  assert.equal(measuredFigure('412'), UNKNOWN, 'a string is not a measurement');

  const html = aboutMarkup({ version: '0.0.1', memory: null });
  assert.match(html, /data-memory>unknown</, 'the panel says unknown, not 0 MB');
  assert.ok(!html.includes('data-memory>0 '), 'no zero reaches the panel');
});

test('an entry the platform did not report a figure for is skipped, not counted as zero', () => {
  assert.equal(workingSetBytes([{ pid: 7, type: 'GPU' }]), null);
  assert.equal(workingSetBytes([{ pid: 7, memory: {} }, { pid: 8, memory: { workingSetSize: -1 } }]), null);
  assert.equal(workingSetBytes([{ memory: { workingSetSize: 2048 } }, { memory: { workingSetSize: 2048 } }]), 4194304);
});

test('a reading that is not the list Electron reports is refused before arithmetic', () => {
  for (const metrics of [null, undefined, 'Browser', 412, { memory: {} }]) {
    assert.throws(() => workingSetBytes(metrics), MemoryError, `${JSON.stringify(metrics)} is not a reading`);
  }
});

test('the figure carries one unit, and the largest that keeps it readable', () => {
  assert.equal(measuredFigure(512), '512 B');
  assert.equal(measuredFigure(2048), '2 KB');
  assert.equal(measuredFigure(BYTES), '412 MB');
  assert.equal(measuredFigure(1288490189), '1.2 GB', 'a gigabyte and a half reads as one number');
  assert.equal(measuredFigure(1099511627776), '1.0 TB');
});

test('the panel renders the measured figure under the version it was handed', () => {
  const html = aboutMarkup({ version: '0.0.1', memory: BYTES });

  assert.match(html, /<span class="label">Skipparr<\/span><span class="value">0\.0\.1<\/span>/);
  assert.match(html, /<span class="label">Memory<\/span><span class="value" data-memory>412 MB<\/span>/);
  assert.match(html, /data-update="unknown"/, 'no feed answer was read, so the panel says so');
});

test('a version the feed or the build handed over is escaped, never markup', () => {
  const html = aboutMarkup({ version: '<img src=x onerror=alert(1)>', memory: BYTES });

  assert.ok(!html.includes('<img'), 'the raw tag never reaches the panel');
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

test('the panel says unknown in every slot it was given nothing for', () => {
  const html = aboutMarkup();

  assert.match(html, /data-memory>unknown</);
  assert.match(html, /data-update="unknown"/);
  assert.match(html, /<span class="value">unknown<\/span>/, 'the version slot too');
});

/**
 * A person who opens About to find out what they have installed is asking two questions: which
 * version, and under what terms. The panel answered the first and nothing answered the second,
 * although `package.json` says GPL-3.0-only and every release carries THIRD-PARTY-NOTICES.md for
 * the three bundled programs. The row is held to `package.json` rather than to a copy, so a licence
 * change lands in the panel in the same edit.
 */
test('the About panel names the licence the package declares and points at the notices', () => {
  const shell = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const html = aboutMarkup({ version: '0.2.0', memory: BYTES });

  assert.match(html, /<span class="label">Licence<\/span><span class="value" data-licence>GPL-3\.0-only<\/span>/, 'the row names the identifier');
  assert.equal(shell.license, 'GPL-3.0-only', 'the row says what package.json declares');
  assert.match(html, /THIRD-PARTY-NOTICES\.md/, 'the reader is sent to the bundled programs\' notices');
});
