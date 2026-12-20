import { readFileSync } from 'node:fs';

/**
 * The log tail: what a service already wrote about itself, read back for the window.
 *
 * A service's own log file is the record a tab shows when it misbehaves, and this module is a
 * reader for it, not a second log sink: nothing here is written, and every call reads the file
 * the service owns rather than keeping a copy that could drift from it. The ring buffer is the
 * size cap - a log that has run for days still answers with its last lines, which are the ones
 * that explain what happened a moment ago.
 *
 * The redaction is the rule the plan carries: a value whose key looks like a key, a token or a
 * password is gone before the line is returned, because the window renders what it is handed
 * and a service may print its own API key, a download client's password or an indexer's token.
 * The key name stays visible so the line still reads as a line about a key; the value is what
 * never reaches the screen.
 */

/** The lines a tail answers with, which is one screen of a service's own words. */
export const TAIL_LINES = 200;

/** Named after the log that could not be read, the way `LayoutError` is. */
export class LogsError extends Error {
  constructor(where, problem) {
    super(`${where} ${problem}`);
    this.name = 'LogsError';
    this.where = where;
  }
}

/**
 * The key names whose values are secrets: an API key, a token, or a password.
 *
 * `api[-_]?key` answers `ApiKey`, `api_key` and `apikey` - the forms a Servarr log, a URL query
 * and a JSON body spell the same key with. A name the list does not carry is left alone, and so
 * is a name with no value after it: redacting prose would put `[redacted]` through a log the
 * user is trying to read.
 */
const SECRET_KEY = /["']?(api[-_]?key|token|password|passwd|secret)["']?\s*([=:])\s*(?:"[^"]*"|'[^']*'|[^&\s"']*)/gi;

/**
 * The line with its secret values replaced, ready to be shown.
 *
 * The key name and its separator survive so the line still says what it was about, and the
 * value does not: `[redacted]` marks the place. A value is read to the next separator -
 * whitespace, a quote, or the `&` that ends a query parameter - so `?apikey=<hex>&sort=title`
 * loses the key and keeps the rest of the URL.
 */
export function redact(line) {
  return String(line).replace(SECRET_KEY, '$1$2[redacted]');
}

/**
 * The last lines of one service's log file, redacted, or an empty tail before one exists.
 *
 * A service that has not written its first log yet has no file, and a tail before a first start
 * is empty rather than a refusal - the tab it feeds has to render something the moment it is
 * opened. A file that is there but unreadable is the other case: saying nothing about it would
 * put a blank where the service's own words were, so that is a refusal the caller shows.
 */
export function tailFile({ service = 'log', file, size = TAIL_LINES, read = readFileSync }) {
  if (typeof file !== 'string' || file === '') {
    throw new LogsError(service, 'was given no log file to tail');
  }
  if (!Number.isInteger(size) || size < 1) {
    throw new LogsError(service, `was given no usable tail size (${size})`);
  }

  let text;
  try {
    text = read(file, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return [];

    throw new LogsError(service, `cannot be read (${error?.code ?? error?.message})`);
  }

  const lines = String(text).split(/\r?\n/).filter((line) => line.trim() !== '');

  return lines.slice(-size).map(redact);
}
