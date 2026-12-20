// The notices renderer, and the one command that writes them.
//
// `upstream.json` names three programs this product redistributes, so a file that names each
// repository, the exact source commit and the licence is an obligation rather than a courtesy -
// and a file typed by hand disagrees with the pin the day the pin moves. The bytes come from
// `noticesFor` in `scripts/package.mjs`, which is the same function the packaged tree is
// assembled with, so the repository and the release cannot say two things about one version:
// this module adds the command, never a second renderer.
//
// `--check` is the flag that decides something: 0 the file on disk is the pin's own rendering,
// 1 it is missing or drifted, 2 the pin cannot be read. The suite makes the same comparison, and
// the command exists because a red suite can say what is wrong but cannot write the answer.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { NOTICES, noticesFor } from './package.mjs';
import { PinError, readPin } from './upstream.mjs';

/** The root this module writes into, when the caller does not name one. */
const ROOT = fileURLToPath(new URL('..', import.meta.url));

/**
 * The notices a pin asks for, in the repository's flavour: the packaged tree's sections, with no
 * licence path to name, because the licence files live in the gitignored `vendor/`.
 */
export function noticesText(pin) {
  return noticesFor(pin);
}

/** The pin at `root`, read per call: a cached copy would hide an edit made mid-run. */
export function pinAt(root) {
  return readPin(join(root, 'upstream.json'));
}

/**
 * The first line two renderings disagree on, one-based, or 0 when they are the same text.
 *
 * A refusal that says "drifted" sends a reader to diff two files; a line number sends them to the
 * one place to look.
 */
export function firstDifference(onDisk, rendered) {
  const on = onDisk.split('\n');
  const pinned = rendered.split('\n');

  for (let index = 0; index < Math.max(on.length, pinned.length); index++) {
    if (on[index] !== pinned[index]) return index + 1;
  }

  return 0;
}

/**
 * `THIRD-PARTY-NOTICES.md` against the pin, writing nothing: the answer `--check` and the suite
 * share, so a green run and a green check cannot mean two different things.
 */
export function staleAt(root) {
  const rendered = noticesText(pinAt(root));
  const file = join(root, NOTICES);

  if (!existsSync(file)) return { file, stale: true, because: 'is missing' };

  const onDisk = readFileSync(file, 'utf8');

  if (onDisk === rendered) return { file, stale: false };

  return { file, stale: true, because: `disagrees with the pin from line ${firstDifference(onDisk, rendered)}` };
}

/** Write the notices the pin asks for, and say whether the bytes on disk moved. */
export function writeAt(root) {
  const file = join(root, NOTICES);
  const text = noticesText(pinAt(root));
  const before = existsSync(file) ? readFileSync(file, 'utf8') : null;

  writeFileSync(file, text, 'utf8');
  return { file, changed: before !== text };
}

/** What the command prints when it is asked what it does. */
const USAGE = [
  'usage',
  '  node scripts/notices.mjs            write THIRD-PARTY-NOTICES.md from the pin',
  '  node scripts/notices.mjs --check    exit 1 when it is missing or drifted',
];

/**
 * The entry point: 0 the file is the pin's rendering, 1 it is not, 2 nothing could be read.
 *
 * `stdout` and `stderr` are arguments so a case can read what a person would see, and `root` is
 * one so a case can point the whole command at a tree it built.
 */
export function main(argv = [], { stdout = () => {}, stderr = () => {} } = {}, root = ROOT) {
  let check = false;

  for (const arg of argv) {
    if (arg === '--check') check = true;
    else if (arg === '--help' || arg === '-h') {
      for (const line of USAGE) stdout(line);
      return 0;
    } else {
      stderr(`notices: not a flag: ${arg}`);
      return 2;
    }
  }

  try {
    if (!check) {
      const { file, changed } = writeAt(root);
      stdout(`${changed ? 'wrote' : 'unchanged'} ${file}`);
      return 0;
    }

    const state = staleAt(root);
    if (state.stale) {
      stderr(`${NOTICES} ${state.because}; run node scripts/notices.mjs`);
      return 1;
    }

    stdout(`${NOTICES} is the pin's own rendering`);
    return 0;
  } catch (error) {
    if (!(error instanceof PinError) && typeof error.code !== 'string') throw error;
    stderr(`refused: ${error.message}`);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2), {
    stdout: (line) => console.log(line),
    stderr: (line) => console.error(line),
  });
}
