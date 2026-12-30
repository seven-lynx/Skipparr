// A staging tree renamed into place, and the pause between two attempts.
//
// Two builders in this package write the new tree beside the old one and swap it in with one
// rename: `assemble` in `scripts/package.mjs` puts the packaged tree where the build reads it, and
// `extractService` in `scripts/fetch.mjs` puts a verified archive where the supervisor starts it.
// Both meet the same Windows answer - `EPERM` while a scanner, an indexer or this repository's own
// watcher still holds a handle on the directory the copy just closed. Measured on 2026-12-29 with
// TEMP inside the checkout: one suite run 482 pass / 1 fail, another 4 fail, 483/483 with TEMP
// outside it. Measured again on 2026-12-30, before the extractor shared this retry: `npm test` on
// `c9c2ad9` failed on `EPERM ... sonarr.staging -> sonarr` in a vendor scratch directory and the
// same suite passed 505/505 on the next run.
//
// The rename itself is atomic; the retry is for the handle somebody else has not let go of yet.
// Only `EPERM` is retried and only a few times: a missing directory fails on the first look and
// would fail on the last one too, and an unbounded retry in a build that runs on a schedule is a
// job that never ends.

import { renameSync } from 'node:fs';

/**
 * A pause that is a pause: the thread waits, it does not spin a loop that keeps a core warm while
 * Windows decides a directory is free.
 */
export function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * `renameSync`, with a retry while Windows holds the directory.
 *
 * `attempts` counts the first try, and a caller that asks for zero of them is a mistake in the
 * caller rather than a locked file, so it is refused before anything is renamed.
 */
export function renameIntoPlace(from, to, { rename = renameSync, wait = pause, attempts = 5, delayMs = 120 } = {}) {
  if (!Number.isInteger(attempts) || attempts < 1) {
    throw new RangeError(`renameIntoPlace was given ${JSON.stringify(attempts)} attempts instead of a positive whole number`);
  }

  for (let attempt = 1; ; attempt++) {
    try {
      rename(from, to);
      return;
    } catch (error) {
      if (error?.code !== 'EPERM' || attempt >= attempts) throw error;
      wait(delayMs * attempt);
    }
  }
}
