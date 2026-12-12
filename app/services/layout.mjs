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
 * The values here are not preferences anyone reads: they are the six keys the pinned build
 * answers to, in the order its own first write puts them. `UpdateMechanism=External` is the
 * intent that Skipparr owns updates - measured on 2026-12-12, this build rewrites it to
 * `BuiltIn` on start, so the line is a statement of intent rather than an installed lever.
 *
 * An existing `config.xml` is read and handed back, never rewritten: it may carry a user's own
 * edit, and a second start that overwrote it would be the product deciding it knows better.
 */

/** The three services this product owns, and the only names a path may be built from. */
const SERVICES = ['radarr', 'sonarr', 'prowlarr'];

/** Loopback, never `*`: nothing here is meant to answer from another machine. */
const BIND = '127.0.0.1';

/** Written in this order, which is the order the pinned build's own first `config.xml` uses. */
const SEEDED = ['BindAddress', 'Port', 'LaunchBrowser', 'ApiKey', 'UpdateMechanism', 'AnalyticsEnabled'];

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

  const file = join(dir, 'config.xml');
  const existing = readConfig(dir);
  if (existing !== null) return { file, created: false, values: existing };

  const values = {
    BindAddress: bind,
    Port: String(port),
    LaunchBrowser: 'False',
    ApiKey: key ?? apiKey(random),
    UpdateMechanism: 'External',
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
