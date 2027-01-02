/**
 * The application menu: three things, and nothing that belongs to a browser.
 *
 * Skipparr built no menu, so a Windows window showed Electron's default - Reload, Toggle Developer
 * Tools, Force Reload, and a Help submenu whose "Learn More" opens a page. On a product whose
 * promise is that it is not a browser, that is the promise contradicted in the second thing a
 * person looks at, and it is also the shortest way to lose the window a person is reading.
 *
 * What a menu on this product may carry is what the product does: ask the release feed, say what
 * this build is, and quit the way the tray's Quit does - which stops the three services first.
 *
 * The handlers are arguments and the template is data, so the suite reads the labels and clicks
 * every item without opening a window.
 */

/** The one item that reads the release feed, spelled here so a test and the page agree on the words. */
export const MENU_CHECK_LABEL = 'Check for updates';

/** What the second item says, which is also what a person calls this build when they report a bug. */
export const MENU_ABOUT_LABEL = 'About Skipparr';

/** The last item: the same quit the tray carries, so the services are stopped before the app goes. */
export const MENU_QUIT_LABEL = 'Quit';

/**
 * The one root and its items, built from the handlers the window passes.
 *
 * No accelerator carries Ctrl+R or F12: a reload shortcut is a second way to lose the window, and
 * the three services' own pages are where a person reloads anything. The separator is the only
 * `type` used, and it has no click, because it is a rule rather than an item.
 */
export function appMenuTemplate({ onCheck, onAbout, onQuit } = {}) {
  return [
    {
      label: 'Skipparr',
      submenu: [
        {
          label: MENU_CHECK_LABEL,
          click: () => onCheck?.(),
        },
        {
          label: MENU_ABOUT_LABEL,
          click: () => onAbout?.(),
        },
        { type: 'separator' },
        {
          label: MENU_QUIT_LABEL,
          click: () => onQuit?.(),
        },
      ],
    },
  ];
}
