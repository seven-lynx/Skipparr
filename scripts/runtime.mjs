import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * The .NET band an extracted asset asks for, read from its own runtimeconfig.json.
 *
 * A pinned Windows archive is either self-contained - it carries the runtime it needs - or
 * framework-dependent, in which case its `runtimeconfig.json` names the framework and the
 * version it expects to find on the machine. Which of the three services is which is not a
 * fact about this project and cannot be written down here: it is a fact about the bytes that
 * are pinned today, so it is read from them. An upstream .NET bump then changes the data the
 * build acts on rather than becoming a build that breaks quietly.
 *
 * Nothing here reaches the network and nothing writes: the module takes a directory - an
 * extracted asset - and answers with the band, or with `null` when there is none to bundle.
 */

/** The band's version is the one the asset asked for, never a range this module invents. */
const VERSION = /^\d+\.\d+\.\d+/;

/** Named after the file or field that earned it, so a message reads `runtimeconfig.json: ...`. */
export class RuntimeError extends Error {
  constructor(where, problem) {
    super(`${where} ${problem}`);
    this.name = 'RuntimeError';
    this.where = where;
  }
}

const CONFIG = /\.runtimeconfig\.json$/i;

/**
 * The one `*.runtimeconfig.json` an extracted asset carries, or `null` when it carries none.
 *
 * One, not "the first": two configs in one directory means the band is a choice, and the
 * build must not choose. A native binary ships no config at all, which is not an error - it
 * is the same answer as self-contained, a band nothing has to bundle.
 */
export function runtimeConfigIn(dir) {
  let names;
  try {
    names = readdirSync(dir);
  } catch (error) {
    throw new RuntimeError(dir, `cannot be read (${error.code ?? error.message})`);
  }

  const found = names.filter((name) => CONFIG.test(name)).sort();

  if (found.length === 0) return null;
  if (found.length > 1) {
    throw new RuntimeError('runtimeconfig', `holds ${found.length} configs (${found.join(', ')}), so the band is ambiguous`);
  }

  return join(dir, found[0]);
}

/**
 * The framework and version a parsed config asks for, or `null` when it asks for nothing.
 *
 * `runtimeOptions.frameworks` is what a framework-dependent .NET 5+ asset writes; a
 * self-contained one writes `includedFrameworks` instead, and that list is the runtime the
 * asset already carries - bundling it twice is the failure this function exists to prevent.
 * The singular `framework` is the older shape and costs three lines to read rather than a
 * refusal on a band this product will meet again.
 */
export function bandOf(config, where = 'runtimeconfig.json') {
  const options = config?.runtimeOptions;
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new RuntimeError(where, 'has no runtimeOptions object');
  }

  const asked = Array.isArray(options.frameworks)
    ? options.frameworks
    : options.framework
      ? [options.framework]
      : [];

  if (asked.length === 0) return null;

  const band = asked[0];
  if (!band || typeof band !== 'object' || Array.isArray(band)) {
    throw new RuntimeError(`${where}: frameworks`, 'is not an object');
  }

  const { name, version } = band;
  if (typeof name !== 'string' || name === '') {
    throw new RuntimeError(`${where}: frameworks.name`, 'is missing');
  }
  if (typeof version !== 'string' || !VERSION.test(version)) {
    throw new RuntimeError(`${where}: frameworks.version`, `is not a dotted version (${version})`);
  }

  return { name, version };
}

/** The band an extracted asset needs, from the config it carries, or `null` for none. */
export function readBand(dir) {
  const file = runtimeConfigIn(dir);
  if (file === null) return null;

  const name = basename(file);
  let config;
  try {
    config = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new RuntimeError(name, `is not JSON (${error.message})`);
  }

  return bandOf(config, name);
}

/** The CLI: `node scripts/runtime.mjs <extracted dir>...`, one band per directory. */
function main(argv) {
  if (argv.length === 0) {
    console.error('usage: node scripts/runtime.mjs <extracted dir>...');
    process.exit(2);
  }

  let refused = false;
  for (const dir of argv) {
    try {
      const band = readBand(dir);
      const says = band === null ? 'self-contained' : `${band.name} ${band.version}`;
      console.log(`${basename(dir).padEnd(10)}${says}`);
    } catch (error) {
      if (!(error instanceof RuntimeError)) throw error;
      console.error(`refused: ${error.message}`);
      refused = true;
    }
  }

  if (refused) process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2));
}
