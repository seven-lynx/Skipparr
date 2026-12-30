/**
 * The strip's navigation controls: which service is on screen and what its own history allows.
 *
 * The window measures this - only it holds the service's `WebContentsView` - and pushes it on the
 * nav-state channel. This module only decides what a button shows: hidden on Skipparr's own page,
 * where there is no service history at all, and disabled on a service whose history has nowhere
 * to go. A flag that is not `true` is not a button a person can press.
 *
 * Pure and DOM-free, so the suite reads the buttons' state without a window.
 */

/** One pushed state, as the visibility and the enabled state of the three buttons. */
export function navPane(state = {}) {
  const service = typeof state?.service === 'string' && state.service.trim() !== '' ? state.service.trim() : null;
  const visible = service !== null;

  return {
    service,
    visible,
    back: visible && state.back === true,
    forward: visible && state.forward === true,
    refresh: visible,
  };
}
