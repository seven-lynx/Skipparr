/**
 * The nudge a service view gets when it becomes the page on screen.
 *
 * A service's own list is drawn by a React lazy list: on mount it marks each picture loaded only
 * if the wrapper around it has a layout box and sits inside `window.innerHeight`, and after that
 * it re-checks only when the window scrolls or resizes. A view this product creates is laid out
 * before it is presented, so the list can mount against a viewport that is not the one the person
 * sees: every picture measures outside it, stays a placeholder, and stays that way until the
 * person scrolls - which is the report this exists to answer, a list of blank posters beside a
 * detail page that shows the same art.
 *
 * A resize is the smallest event that means "the viewport you measured is not this one": it is
 * what a browser sends when a window is shown or resized, every lazy list already listens for it,
 * and it moves no scroll position and touches no markup. It is sent with a user gesture so that a
 * page which gates work on one is not refused.
 *
 * The script is data and `remeasureViewport` takes its `webContents` as an argument, so the suite
 * drives both without launching Electron. A view that is gone, or a page that answers with a
 * rejection, is not an error the launch has to carry: the page is simply not nudged.
 */

/** What a service page is asked to do. One statement, so a page that logs it reads one line. */
export const REMEASURE_SCRIPT = 'window.dispatchEvent(new Event("resize")); 0';

/**
 * Asks one view's page to re-measure its viewport; answers whether the page took the script.
 *
 * `false` is every reason not to have asked: no `webContents`, a destroyed one, or a page that
 * refused. None of them may throw, because this runs on the path that presents a tab.
 */
export function remeasureViewport(webContents) {
  if (webContents == null || typeof webContents.executeJavaScript !== 'function') {
    return Promise.resolve(false);
  }
  if (typeof webContents.isDestroyed === 'function' && webContents.isDestroyed()) {
    return Promise.resolve(false);
  }

  return webContents.executeJavaScript(REMEASURE_SCRIPT, true).then(
    () => true,
    () => false,
  );
}
