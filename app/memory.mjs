/**
 * The bytes this application's own processes occupy, as Electron measures them.
 *
 * The plan's memory rule is that About reports measured bytes rather than an estimate, and a
 * figure this module computed from a guess would be exactly the decoration the rule refuses. So
 * the reading is Electron's own `app.getAppMetrics()` - one entry per process, main, renderers
 * and utility processes - and the sum of their working sets is the number the panel shows.
 *
 * Two silences are answered here rather than by the caller. A reading with nothing usable in it
 * is `null`, never `0`: a panel that printed `0 MB` would state a measurement nobody made. And a
 * metrics argument that is not the list Electron reports is a refusal, because a caller that
 * handed over the wrong thing would otherwise get a figure from arithmetic on `undefined`.
 *
 * Nothing here imports Electron: the reading arrives as an argument, so the suite hands in
 * canned numbers and never opens a window.
 */

/** A working set is reported in kibibytes, so one entry's figure is this many bytes. */
export const KIB = 1024;

/** Named after the reading that could not be summed, the way `LogsError` is. */
export class MemoryError extends Error {
  constructor(where, problem) {
    super(`${where} ${problem}`);
    this.name = 'MemoryError';
    this.where = where;
  }
}

/**
 * The working set of every process in one reading, in bytes - or `null` when it carries none.
 *
 * An entry with no `memory.workingSetSize` is skipped rather than counted as zero: a process
 * whose figure the platform did not report is one this sum knows nothing about, and answering
 * for it would be the same guess in a quieter form. A negative figure is skipped for the same
 * reason. What is returned is a rounded integer, because a fraction of a byte is not a reading.
 */
export function workingSetBytes(metrics) {
  if (!Array.isArray(metrics)) {
    throw new MemoryError('metrics', `was given ${JSON.stringify(metrics)} instead of the reading Electron reports`);
  }

  let total = 0;
  let seen = 0;

  for (const process of metrics) {
    const kib = process?.memory?.workingSetSize;
    if (typeof kib !== 'number' || !Number.isFinite(kib) || kib < 0) continue;

    total += kib * KIB;
    seen += 1;
  }

  return seen === 0 ? null : Math.round(total);
}
