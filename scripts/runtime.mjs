import { readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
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
 * One archive carries more than one config - `Radarr.Console`, `ServiceInstall` and
 * `ServiceUninstall` each ship their own beside the service's - so the band is the one named
 * after the executable the supervisor starts, and "whichever config came first" is a guess
 * this module does not make.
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
 * The `*.runtimeconfig.json` belonging to one executable in an extracted asset.
 *
 * By name, never by order: the pinned archives carry four configs each, and the three that do
 * not belong to the service - its console host and its two installer hosts - describe programs
 * nobody in this product starts. A config that is missing while the directory holds others is
 * a refusal rather than "self-contained", because that answer would bundle nothing and let the
 * service fail on a machine without the runtime.
 */
export function runtimeConfigIn(dir, exe) {
  let names;
  try {
    names = readdirSync(dir);
  } catch (error) {
    throw new RuntimeError(dir, `cannot be read (${error.code ?? error.message})`);
  }

  const assembly = basename(exe).replace(/\.exe$/i, '');
  const wanted = `${assembly}.runtimeconfig.json`.toLowerCase();
  const configs = names.filter((name) => CONFIG.test(name)).sort();
  const found = configs.find((name) => name.toLowerCase() === wanted);

  if (found !== undefined) return join(dir, found);
  if (configs.length === 0) return null;

  throw new RuntimeError(
    'runtimeconfig',
    `holds ${configs.length} configs (${configs.join(', ')}) and none is ${assembly}.runtimeconfig.json`,
  );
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

/** The band an extracted asset's executable needs, from the config beside it, or `null`. */
export function readBand(dir, exe) {
  const file = runtimeConfigIn(dir, exe);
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

/** The band for an executable by path - the shape the extractor hands the supervisor. */
export function readBandFor(exePath) {
  return readBand(dirname(exePath), basename(exePath));
}

/** The CLI: `node scripts/runtime.mjs <exe>...`, the band each extracted executable asks for. */
function main(argv) {
  if (argv.length === 0) {
    console.error('usage: node scripts/runtime.mjs <exe>...');
    process.exit(2);
  }

  let refused = false;
  for (const exe of argv) {
    try {
      const band = readBandFor(exe);
      const says = band === null ? 'self-contained' : `${band.name} ${band.version}`;
      console.log(`${basename(exe).padEnd(14)}${says}`);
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
