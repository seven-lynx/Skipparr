/**
 * The FlareSolverr toggle's formatting: the window's snapshot turned into the words the page
 * paints and the state the checkbox shows.
 *
 * The settings controller decides what is on, installing, running or failed; this module only
 * formats what it is handed. It imports nothing, so the page may load it beside the rest of the
 * renderer tree and a test reads the labels without a DOM.
 */

export const FLARE_LABELS = Object.freeze({
  off: 'off',
  installing: 'installing',
  running: 'running',
  error: 'error',
});

/** One snapshot, as the label, checkbox value and error line the page shows. */
export function flarePane(snapshot = {}) {
  const state = Object.hasOwn(FLARE_LABELS, snapshot?.state) ? snapshot.state : 'off';
  const problem = typeof snapshot?.problem === 'string' ? snapshot.problem.trim() : '';

  return {
    enabled: snapshot?.enabled === true,
    state,
    label: FLARE_LABELS[state],
    problem,
  };
}
