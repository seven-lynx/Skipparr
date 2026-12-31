# PLAN.md

The product brief for Skipparr, one page. `docs/plan.md` is the execution record: the decisions, the
risks and the slices. This page is what a person reads before either.

User: A home-server operator on Windows 10 22H2 or Windows 11 x64 who already runs a download client
(qBittorrent, SABnzbd, NZBGet, Transmission or Deluge) and a media root, and who wants Radarr, Sonarr
and Prowlarr wired together without three installers, three start-at-login entries and three
bookmarks. Not a category: one person with a library and no patience for plumbing.

Problem: The three services each ship their own Windows installer and their own first-run wizard,
and wiring them - Prowlarr's indexers into Radarr and Sonarr, one download client across all three -
is a morning of documentation. Outcome test: this person stops keeping three browser tabs open and
starts the window instead, and a new pinned release reaches them through one installer rather than
three manual updates.

Appetite: proposed, owner to confirm - one fixed cycle per upstream movement, and no cycle opens
until the previous one's gate has closed. History: the first slice was adopted 2026-12-11 and the
thirty-two slices carved since closed on 2026-12-31 (`rundown board`: `32 segment(s), 129 step(s),
129 done`), which is twenty days for a product that builds, tests, packages and publishes.

## Non-goals

- No rewriting the three services' interfaces - reason: the tab is a view of each service's own page,
  and a second UI is a second bug tracker (`docs/plan.md` Non-goals).
- No patching upstream binaries - reason: they ship unmodified, so an upstream fix is one pin edit
  away (`docs/plan.md` "The pin").
- No installing or managing a download client, an indexer or a media server - reason: Skipparr
  configures a client once and never runs one (`docs/user-guide.md` section 1).
- No bind address other than loopback, no multi-user hosting, no remote access - reason: the services
  answer on 127.0.0.1 only, which is why a reverse proxy stays outside (`docs/plan.md` Decisions).
- No Linux or macOS build - reason: the installer, the tray and the update path are Windows-only work
  (`docs/plan.md` Non-goals).
- No code signing until the repository has enough GitHub stars for a SignPath approval - reason: the
  owner's ruling of 2026-12-31, and every release notes says the build is unsigned.

## Data

Entities, their owner, their retention and their deletion. All of it lives under one directory,
`%LOCALAPPDATA%\Skipparr`; the checkout holds none of it (`docs/plan.md` Decisions).

| Entity | Fields | Owner | Retention | Deletion |
| --- | --- | --- | --- | --- |
| skipparr.json | wizard done, wizard plan (media root, client kind, client URL), start-at-login, flaresolverrEnabled | Skipparr | until uninstalled | the data directory is deleted |
| data/service/config.xml | BindAddress, Port, ApiKey, LaunchBrowser, UpdateMechanism, AnalyticsEnabled | the service | until the service data is deleted | deleting the directory |
| data/service databases | indexers, quality profiles, media paths, download history | the service | until the operator deletes it | removing the service directory |
| data/flaresolverr/flaresolverr.exe | the pinned v3.5.2 executable | Skipparr | until the toggle is switched off | switching the toggle off |

## Interfaces

Each call Skipparr makes, with the promise and the shape of its error.

- req-1: A tab MUST render the service's own page over loopback at `http://127.0.0.1:<port>`, and a
  service that cannot be reached MUST show as `down` in the status strip rather than a blank tab.
- req-2: The health check MUST call `/ping` and read the version from `/api/v3/system/status`
  (Radarr, Sonarr) or `/api/v1/system/status` (Prowlarr) within five seconds; a refused socket or a
  non-200 MUST be the `down` state with the reason, never a stale `up`.
- req-3: The update check MUST read `latest.yml` from the newest release once per launch and MUST
  report a newer version without installing it (`docs/plan.md` Decisions).
- req-4: The installer path MUST stop all three services before `quitAndInstall` and MUST not start
  the installer if any stop refuses (`app/updater.mjs` `installUpdate`).

## Risks

| Risk | Impact if wrong | Cheapest test | Timebox | Owner |
| --- | --- | --- | --- | --- |
| A pinned upstream ships a Chromium with a known hole | the tab is a browser that carries it | `node scripts/deps.mjs --check` in CI | one check per cadence, monthly | Skipparr |
| A feed moves and the pin stops matching | a release refuses, or ships unnamed bytes | `node scripts/upstream.mjs --check` in CI | one check per run | the watcher |
| SmartScreen refuses an unsigned installer | nobody installs a build that never runs | a clean-VM install in the proof appendix | one run per release | the release |
| A service updates itself past the pin | the pin stops describing what runs | the selftest version row against the manifest | every package build | packaging |

## Done

The Definition of Done, for every slice: the step's `Verify:` exits 0 and the suite is green
(`npm test`); the docs the change made stale ride in the same commit; a behaviour change lands with
the test that fails without it; the tree is clean and the step is recorded.

Story acceptance, as this product's own users would state it:

- Given a Windows 11 x64 machine and an installer, when the person runs it, then one window opens
  with a tab per service and the first-run wizard asks three questions.
- Given a wired install, when Prowlarr receives an indexer, then Radarr and Sonarr see it without a
  second entry.
- Given a running install, when an upstream ships, then a new installer is published within one
  cycle and its notes name each bundled program's version and source commit.

## Verification

One row per requirement, with the command, the environment and the evidence.

| Requirement | Test or command | Environment | Evidence | Run |
| --- | --- | --- | --- | --- |
| req-1 | `node --test test\tabs.test.js test\statusbar.test.js` | Node 24.24.0, no window | 2026-12-31: pass 15, fail 0 | local |
| req-2 | `node --test test\status.test.js test\poll.test.js` | Node 24.24.0, fake services | 2026-12-31: pass 25, fail 0 | local |
| req-3 | `node --test test\updater.test.js test\updater-answer.test.js` | Node 24.24.0, a stubbed feed | 2026-12-31: pass 17, fail 0 | local |
| req-4 | `node --test test\updater-install.test.js` | Node 24.24.0, fake updater | 2026-12-31: pass 3, fail 0 | local |

## First slice

Segment 01, "Foundation and the upstream pin" (`docs/plan.md`): `upstream.json` pins the three
Windows assets with a version, a digest and a source commit, `scripts/fetch.mjs` refuses bytes that
disagree with the pin, and the suite proves both. It is the walking skeleton - one layer of every
part of the product - and every slice since has hung off it.
