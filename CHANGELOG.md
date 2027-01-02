# Changelog

Notable changes to Skipparr, newest first.

## [Unreleased]

### Added

- **The updater refuses an installer that did not come from this repository's releases.** The
  address an update is fetched from is built from the feed beside the file name the feed carries,
  and it is now checked before the request: https only, `github.com` or the objects host a release
  redirects to, no credentials and no port, and a path under this repository's releases. The body
  is read against the size the feed declares - a declared length that disagrees refuses the
  response without reading it, a body longer than that size is refused rather than kept - and the
  bytes are written to a `.part` file that verifies before it is renamed into place. Proved by
  `node --test test/updates-download.test.js`.

## [0.2.1] - 2026-12-31

### Added

- **Back, Forward and Refresh on every service tab.** The strip carries the three controls at its
  right end while a service is on screen; they act on that service's own `WebContentsView`
  (`navigationHistory.goBack`, `goForward`, `reload`), and each is disabled when its history has
  nowhere to go. On Skipparr's own page there is no service history, so the controls stay hidden.
  Proved by `node --test test/chrome.test.js`.
- **Skipparr's own page lists the services' versions and live state.** One row per service shows
  the version that service reported about itself, whether it is running or not answering, and
  its own health list in words (`no issues`, `1 warning`, `2 errors`); FlareSolverr reads `off`
  while its toggle is off. The rows are painted from the same status read the strip consumes, so
  the panel and the strip cannot disagree. Proved by `node --test test/chrome.test.js`.

### Fixed

- **The FlareSolverr tab shows only while FlareSolverr is on.** The strip names Skipparr and the
  three bundled services on a machine that never turned FlareSolverr on; the fourth tab appears
  with the toggle and leaves with it, and a window showing it comes back to Skipparr's own page
  rather than staying on a tab the strip no longer paints. Proved by
  `node --test test/chrome.test.js`.
- **The FlareSolverr toggle adopts an instance that is already running.** When something already
  answers on 8191, switching FlareSolverr on reads `running` and installs nothing; the Prowlarr
  `FlareSolverr` proxy points at that port, and switching it off removes the proxy without
  stopping a process Skipparr did not start. Proved by `node --test test/settings.test.js`.
- **A FlareSolverr toggle says why the Prowlarr proxy is missing.** A proxy Prowlarr refuses no
  longer leaves the reason in the console while the window reads `running` with nothing beside
  it: the refusal travels in the snapshot the FlareSolverr channel carries, and the settings row
  shows it under the state. Proved by `node --test test/settings.test.js`.

## [0.1.1] - 2026-12-29

### Fixed

- **A service that is already running is wired with its own key.** When Radarr, Sonarr or
  Prowlarr already answers on its port, `boot` adopts it; `prepareService` no longer seeds a
  config.xml and a made-up ApiKey for it, and the wiring reads the key from that install's own
  `config.xml`. A service whose key cannot be read is named in the wiring screen with what to do
  about it, and the other services are still wired. Nothing is written to, or restarted in, an
  adopted install. Proved by `node --test test/boot.test.js`.

## [0.1.0] - 2026-12-29

### Added

- **Optional FlareSolverr service with an in-app toggle.** FlareSolverr 3.5.2 is pinned in
  `app/services/flaresolverr.json`; switching it on in the window installs the verified
  `flaresolverr_windows_x64.zip` under `%LOCALAPPDATA%\Skipparr\data\flaresolverr`, starts it
  on 8191, and registers the Prowlarr `FlareSolverr` indexer proxy. Switching it off stops it and
  removes the proxy; a failed install shows the error and leaves the toggle off. Proved by
  `npm test`.
- **Status strip moved to the top with four LEDs.** The strip above the tab strip shows Radarr,
  Sonarr, Prowlarr and FlareSolverr with green ok, amber warn and red error/down states (no
  answer counts as down), FlareSolverr dim while its toggle is off, and a version per slot.
  Proved by `npm test`.

### Changed

- **Windows installers are unsigned.** The SignPath Foundation application was rejected on
  2026-12-22, so no SignPath certificate or signing job is used. `README.md` and
  `docs/user-guide.md` now state that Windows installers are unsigned and SmartScreen may
  show **More info** and **Run anyway**. Proved by `npm test`.

## [0.0.1] - 2026-12-21

### Added

- **First public release.** The NSIS installer and portable zip bundle Radarr 7.1.2.11103,
  Sonarr 4.0.20.3014 and Prowlarr 3.2.1.5871 unmodified, with the one-window shell, the
  first-run wizard, the wiring and the release pipeline. The 0.0.1 build is unsigned.
