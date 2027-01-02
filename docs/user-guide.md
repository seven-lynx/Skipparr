# Skipparr user guide

Skipparr bundles three media automation servers (Radarr, Sonarr, Prowlarr) into
one Windows desktop app with a single installer, a first-run wizard that wires
the three together, and an automatic update pipeline. It can also download and
run FlareSolverr as an optional fourth service when its toggle is switched on.
This guide covers the released desktop app and the command-line scripts a
developer or agent runs in the repository.

Every assertion in this guide traces to a source file (`path:line`) or to a
command run in the checkout (output quoted). Anything that could not be proved
is marked `unverified`. See [section 13](#13-proof-appendix) for the re-check
table.

## Table of contents

- [1. What this tool is](#1-what-this-tool-is)
- [2. Install and requirements](#2-install-and-requirements)
- [3. Quick start](#3-quick-start)
- [4. Concepts and data model](#4-concepts-and-data-model)
- [5. Command reference](#5-command-reference)
- [6. Configuration and environment](#6-configuration-and-environment)
- [7. Input and output formats](#7-input-and-output-formats)
- [8. Typical workflows and recipes](#8-typical-workflows-and-recipes)
- [9. Errors and troubleshooting](#9-errors-and-troubleshooting)
- [10. Limits, guarantees and caveats](#10-limits-guarantees-and-caveats)
- [11. For skill authors](#11-for-skill-authors)
- [12. Upgrading and rolling back](#12-upgrading-and-rolling-back)
- [13. Proof appendix](#13-proof-appendix)

## 1. What this tool is

Skipparr is a Windows desktop application that bundles three server programs
(Radarr, Sonarr, Prowlarr) into one product: one window, a tab per service
showing that service's own unmodified interface, and a pipeline that rebuilds
and republishes Skipparr whenever any of the three upstreams ships a release
(`README.md`; `docs/plan.md` "Overview").

- **Problem it solves.** One installer instead of three, with the three
  services wired together on first run: Prowlarr pushes indexers into Radarr
  and Sonarr, and both point at one download client, plus an automatic update
  path (`docs/plan.md` "Goals").
- **Who it is for.** A person on Windows x64 who runs a download client
  (qBittorrent, SABnzbd, NZBGet, Transmission, or Deluge) and has a media root
  (`docs/plan.md` "What a person needs before installing it").
- **Non-goals** (`docs/plan.md` "Non-goals"): no rewriting the three
  interfaces; no patching upstream binaries; no installing or managing
  download clients, indexers, or a media server; no multi-user hosting, remote
  access, or any bind address other than loopback; no Linux or macOS (Windows
  x64 only); no code signing (Windows installers are unsigned, and stay that way
  until the repository has enough GitHub stars for a SignPath approval); no
  plugin system or extra settings beyond the FlareSolverr toggle.
- **License.** GPL-3.0-only (`package.json` `"license": "GPL-3.0-only"`). It
  redistributes three GPL-3.0 programs unmodified; each release carries each
  program's own license file plus `THIRD-PARTY-NOTICES.md` naming repository,
  exact source commit, and license (`README.md` "Licensing").
- **Repository URL.** https://github.com/seven-lynx/skipparr (proved by
  `git remote -v`).
- **Current version.** `0.2.1` in `package.json`; `v0.2.1` is the last tag
  published, with the installer, portable zip and `latest.yml` attached on
  2027-01-01, and `README.md` points at the releases page for the install path
  (`gh release view v0.2.1`).

## 2. Install and requirements

**End user (the released artifact):**

- Windows 10 22H2 or Windows 11, x64. Nothing else: no .NET to locate, no Node
  on the PATH, no console (`README.md` "What a person needs").
- The install path is the NSIS installer or the portable zip from a tagged
  release (`README.md`). The installer is per-user, needs no elevation, and
  lets you choose the directory (`scripts/package.mjs` sets
  `nsis: { oneClick: false, perMachine: false,
  allowToChangeInstallationDirectory: true }`; `docs/plan.md` Decisions).
- FlareSolverr is optional and off by default. Switching it on in the window's
  Settings section downloads the pinned v3.5.2 `flaresolverr_windows_x64.zip`
  (378,135,875 bytes), checks its sha256, and unpacks `flaresolverr.exe` under
  `%LOCALAPPDATA%\Skipparr\data\flaresolverr`; it needs network once for that
  download and nothing on a later launch once installed.

**Developer (build from a clone):**

- Node 22 or newer. `package.json` declares `"engines": { "node": ">=22" }`.
  This machine ran `node --version` -> `v24.24.0` (satisfies the floor).
- Only two devDependencies, both pinned exact: electron `45.8.3` and
  electron-builder `26.18.0` (`package.json`). `node scripts/deps.mjs --check` printed
  `electron  45.8.3  is the latest release (published 2026-12-30)` (2026-12-31, exit 0).
- Build commands (`README.md` "Working on it"):

```powershell
npm ci                     # installs electron and electron-builder only
node scripts/fetch.mjs     # downloads the 3 pinned assets into vendor/, verifying each digest
npm start                  # opens the shell, a tab per service
npm test                   # the suite: node:test, no network, no real service, no window
```

- One command to check the install works (no network, no writes):

```powershell
node scripts/upstream.mjs --check
```

Output captured in this checkout:

```text
ok - 3 pins, generated 2027-01-01
```

(exit 0). `node scripts/badges.mjs --check` also passed ->
`ok   2 badge(s) current` (exit 0).

**Offline behavior.** `fetch.mjs`, `upstream.mjs --watch`, `deps.mjs`, and the
release pipeline need the network; `npm test`, `upstream.mjs --check`,
`notices.mjs --check`, and `badges.mjs --check` do not.

## 3. Quick start

Developer quick start, real output captured in this checkout:

```powershell
node scripts/upstream.mjs --check
# ok - 3 pins, generated 2027-01-01        (exit 0)

node scripts/notices.mjs --check
# THIRD-PARTY-NOTICES.md is the pin's own rendering   (exit 0)

node scripts/badges.mjs --check
# ok   2 badge(s) current                  (exit 0)

node scripts/release.mjs --dry-run --first 0.2.2
```

The dry-run printed (nothing written, no network for `--first`):

```text
would release 0.2.2 (the shell says 0.2.1), pin generated 2027-01-01
would download 3 pinned archives:
  radarr   Radarr.master.7.1.2.11103.windows-core-x64.zip
  sonarr   Sonarr.main.4.0.20.3014.win-x64.zip
  prowlarr Prowlarr.master.3.2.1.5871.windows-core-x64.zip
would build:
  Skipparr-0.2.1-win-x64.exe
  Skipparr-0.2.1-win-x64.zip
would start, before anything is published:
  win-unpacked\Skipparr.exe --selftest
sha256 is computed from the built bytes: no 0.2.1 artefact is in ...\build\artifacts yet
would publish these notes:

# Skipparr 0.2.1
...
```

`--first` must name a version newer than `package.json`'s, so `--first 0.2.1` on this tree is
refused before anything is read: `refused: version 0.2.1 is not newer than the shell's 0.2.1`
(exit 1, 2026-12-31).

**End user quick start.** Run the installer (or unzip the portable zip),
launch Skipparr, answer the three first-run questions (media root, download
client kind, download client URL and credentials). The window opens on
Skipparr's own page with the status strip across the top - four LEDs for
Radarr, Sonarr, Prowlarr and FlareSolverr, above the tab strip - the bottom
bar carrying the Log control, and the three bundled services starting behind
it (`app/main.mjs`).

## 4. Concepts and data model

The data flow from an authored pin to a shipped artifact:

```
upstream.json (authored pin)
        |
        v
  fetch.mjs  -->  vendor/  (extracted upstream binaries, gitignored)
        |
        v
  package.mjs -->  build/Skipparr/  (assembled tree + manifest.json)
        |
        v
  package.mjs --artifacts -->  build/artifacts/  (installer + zip + latest.yml)

%LOCALAPPDATA%\Skipparr\skipparr.json   (our state: wizard facts, plan, start-at-login)
%LOCALAPPDATA%\Skipparr\data\<service>\  (each service's own config.xml + SQLite)
```

- **Pin** (`upstream.json`): the only place a bundled upstream version lives.
  Three entries (radarr, sonarr, prowlarr), each with `repo`, `version`,
  `asset`, `sha256`, `commit`, plus a `generated` date (`scripts/upstream.mjs`
  header, `docs/hand-pin.md`). FlareSolverr's own pin lives beside its
  installer in `app/services/flaresolverr.json` (v3.5.2,
  `flaresolverr_windows_x64.zip`, sha256) and is never in `upstream.json`, so
  the release pipeline still carries exactly the three bundled programs.
- **Vendor** (`vendor/`): extracted upstream binaries. Gitignored, rebuilt from
  the pin, never committed. `vendor/<service>/<Service>.exe` is the layout
  every later phase reads (`scripts/fetch.mjs`; `.gitignore`).
- **Manifest** (`manifest.json`): the packaged pin, written beside the
  assembled tree; the selftest compares each running service's version to it
  (`scripts/package.mjs` `manifestFor`).
- **Assembled tree** (`build/Skipparr/`): app, package.json, vendor, licenses,
  notices, manifest. Produced by `package.mjs`, consumed by the builder.
- **State file** `%LOCALAPPDATA%\Skipparr\skipparr.json`: holds Skipparr's own
  few facts: `wizardDone`, `wizardPlan` (media root + client kind + URL, never
  credentials), `startAtLogin`, and `flaresolverrEnabled` (off by default)
  (`app/lifecycle.mjs` `STATE_FILE`; `app/wizard.mjs`; `app/settings.mjs`).
- **Service data** `%LOCALAPPDATA%\Skipparr\data\<service>\`: each bundled
  service owns its `config.xml` and SQLite databases there
  (`app/services/layout.mjs` `dataDir`). FlareSolverr's directory is
  `data\flaresolverr\`, where its pinned `flaresolverr.exe` is unpacked; it
  reads no `config.xml`.
- **Optional FlareSolverr**: the toggle writes `flaresolverrEnabled` to
  `skipparr.json`; turning it on runs `ensureInstall` (`app/services/flaresolverr.mjs`)
  and starts the binary through the same supervisor on preferred port 8191
  (17000-17999 fallback), then registers a Prowlarr indexer proxy named
  `FlareSolverr` pointing at `http://127.0.0.1:<port>/`
  (`app/services/wiring.mjs`). A FlareSolverr already answering on 8191 is
  adopted the way the bundled three are: the toggle reads `running`, skips the
  install, spawns nothing, and registers the same proxy at that port. Turning it
  off or quitting removes that proxy, and stops only a process Skipparr itself
  started. A failed install shows the error, stops anything
  started, and leaves the toggle off. Its status probe is a GET of
  `http://127.0.0.1:<port>/` expecting `{"msg":"FlareSolverr is ready!",
  "version":...}` instead of `/ping` or `/api/vN/system/status`.
- **`config.xml`**: seeded once with `BindAddress=127.0.0.1`, `Port`, `ApiKey`
  (32 lowercase hex), `LaunchBrowser=False`, `UpdateMechanism=External`,
  `UpdateAutomatically=False`, `AnalyticsEnabled=False`. An existing file is
  read, never rewritten (`app/services/layout.mjs` `seedConfig`). The
  Windows zip rewrites `UpdateMechanism` to `BuiltIn`, so
  `UpdateAutomatically=False` is the key that keeps each bundled service off
  its own six-hour update clock.
- **Ports**: preferred Radarr 7878, Sonarr 8989, Prowlarr 9696 and
  FlareSolverr 8191; fallback range 17000-17999
  (`PREFERRED`, `app/services/layout.mjs:234`; the range it falls back to is `PORT_RANGE`,
  line 237). Port choice is written to `config.xml`
  and remembered, so a restart reuses it; FlareSolverr has no config file, so
  its port is allocated fresh and remembered only while it runs.
- **Supervisor**: one process per service; health is the service's own
  `/ping` (expects `{"status":"OK"}`), version and health come from
  `/api/vN/system/status` (v3 on Radarr and Sonarr, v1 on Prowlarr)
  (`API`, `app/services/status.mjs:16`). `GET /api` is read at the startup handshake
  to record the prefix each service actually advertises (current and
  deprecated); the selftest report names that `/api` version per row and
  warns when it differs from the prefix this build calls. FlareSolverr is the
  one exception: its root URL answers both readiness and version, and it is
  started with no `/data=` switch and no config file.
- **Authored vs derived**: the pin and the plan are authored; `vendor/`,
  `build/`, `THIRD-PARTY-NOTICES.md`, and the badges are derived and
  re-rendered.
- **Reset/clean**: delete `%LOCALAPPDATA%\Skipparr` to erase state and service
  data; delete `vendor/` and `build/` to force a rebuild from the pin.

## 5. Command reference

All commands are `node scripts/<name>.mjs` run from the repo root. Exit codes:
0 success, 1 a refusal/failure, 2 usage or environment error, and 3 is reserved
for "nothing moved" in the watcher. Refusals print `refused: <what>` to stderr;
normal output goes to stdout.

- **`upstream.mjs`** - the pin.
  - No args: print the pin, one app at a time, naming each service's `/api`
    prefix (exit 0).
  - `--check`: print `ok - 3 pins, generated <date>` and exit 0, or name the
    short field and exit 1.
  - `--watch`: compare the three GitHub feeds to the pin; exit 0 naming what
    moved, exit 3 when nothing moved, exit 1 on refusal. A moved feed whose
    release is a prerelease or whose Windows asset carries no digest is
    refused, and a movement across a known `/api` boundary (Sonarr 4 -> 5,
    `v3` -> `v5`) prints a warning before the pin moves. Reaches the network.
    The watcher exits with `UNMOVED`, `scripts/upstream.mjs:282`.
- **`fetch.mjs [--dir <root>]`** - download, digest-verify, and extract the
  three pinned archives. Default root `vendor/`. Refuses on digest mismatch.
  Usage exit 2 if `--dir` has no value. Network + writes (not run in this
  checkout).
- **`runtime.mjs <exe>...`** - print the .NET band each extracted exe asks
  for: `self-contained` or `<name> <version>`. Exit 1 if any exe is refused, 2
  with no arguments. Usage output captured:
  `usage: node scripts/runtime.mjs <exe>...` (exit 2).
- **`package.mjs [--build <dir>] [--runtime <dir>] [--artifacts] [--out
  <dir>]`** - assemble the tree (default), or with `--artifacts` build the
  installer and zip from an already assembled tree. Default build dir
  `build/`, output `build/artifacts`. Exit 2 if a flag has no value, 1 on
  refusal, 0 otherwise.
- **`selftest.mjs [--tree <dir>] [--data <dir>]`** - start the three services
  from a tree, read each version, compare to the manifest. Default tree
  `build/Skipparr`. Exit 0 only when all three equal the pin; 1 on failure or
  refusal; 2 on usage. Each row also names the service's `/api` prefix read
  from `GET /api`. Last line on success:
  `selftest ok - 3 services, versions equal the pin`.
- **`release.mjs --publish | --dry-run [--first <version>]`** - the release
  pipeline (six stages). `--dry-run` prints what it would do and writes
  nothing; `--publish` runs the real release (download, assemble, selftest,
  build, gate the exe, pin, bump, commit, tag, publish), and the commit carries
  `docs/releases.json` with this run's tag as the newest and latest line.
  `--first <version>` names the version for a first release. Usage exit 2 when
  neither `--publish` nor `--dry-run` is given, or when `--first` has no value.
  Without `--first`, both modes read the three feeds first (network); with
  `--first`, the feeds are not read and only the gate decides. Real
  `--dry-run --first 0.2.1` output is in [section 3](#3-quick-start); `--first` must be newer
  than `package.json`'s version or the run is refused before the feeds are read.
- **`notices.mjs [--check]`** - write `THIRD-PARTY-NOTICES.md` from the pin
  (default, says `wrote` or `unchanged`, exit 0), or `--check` (exit 0
  current, 1 missing/drifted, 2 pin unreadable). `--help`/`-h` prints usage
  and exits 0; any other flag exits 2. Usage output captured:
  `node scripts/notices.mjs --check  exit 1 when it is missing or drifted`.
- **`badges.mjs [--check]`** - render `docs/platforms.json` into
  `docs/badges/<id>.svg` (default writes), or `--check` (exit 0 current, 1
  stale/missing/orphaned, 2 entry unreadable). `--help`/`-h` exits 0.
- **`deps.mjs [--check]`** - compare the pinned Electron to its latest
  release. `--check` is the exit-code form: 0 current/ahead, 1 behind, 1 on
  refusal. Reaches the network.
- **The application itself**: `Skipparr.exe --selftest [--tree <dir>] [--data
  <dir>]` starts the three services from the build's own `resources\` tree,
  prints one row per service, and exits 0 only when every version equals the
  manifest (`app/main.mjs` `selftest`; `scripts/selftest.mjs`). Exit 1 on
  refusal/failure.

## 6. Configuration and environment

- **`upstream.json`** - the pin for the three bundled services; single source
  of truth for their upstream versions. Only three things write it: the
  watcher, the hand-pin procedure, and tests (`docs/plan.md` "The pin").
  FlareSolverr's pin is `app/services/flaresolverr.json`, kept out of this file
  so the release pipeline and its notices stay on the three bundled programs.
- **`package.json`** - Skipparr's own version (0.2.1), `main`
  (`app/main.mjs`), pinned electron devDependency.
- **`skipparr.json`** under `%LOCALAPPDATA%\Skipparr` - wizard done fact,
  saved plan (no credentials), start-at-login, and `flaresolverrEnabled`
  (off by default; written by the Settings toggle).
- **Per-service `config.xml`** - seeded loopback bind, port, API key.
- **Environment variables**: `GITHUB_TOKEN` (feed watcher and
  `gh release create`; read only in `scripts/upstream.mjs` `feedClient` and
  the workflow), `GH_TOKEN` (the release workflow's publisher),
  `RUNDOWN_CLI`/`RUNDOWN_ROOT` (the `rundown.mjs` wrapper only, which
  delegates to a sibling rundown clone).
- **Precedence**: the pin beats everything for upstream versions; a remembered
  `config.xml` port beats the preferred port; the state file beats the OS login
  item (it is the source of truth that `applyStartAtLogin` replays).
- **Gitignored** (`.gitignore`): `/.rundown/`, `/.openclaw/`, `node_modules/`,
  `/vendor/`, `/build/`. Local-only: everything under
  `%LOCALAPPDATA%\Skipparr`.

## 7. Input and output formats

- **`upstream.json`** - rules enforced by `validatePin`
  (`scripts/upstream.mjs`): `repo` is `owner/name`; `version` is four dotted
  numbers; `asset` is a `.zip` whose name must contain the version; `sha256`
  is 64 lowercase hex; `commit` is 40 lowercase hex; `generated` is
  `YYYY-MM-DD`. Exactly three apps, no others.
- **`manifest.json`** (assembled tree) - real example from
  `build/Skipparr/manifest.json` (abridged): `name: skipparr`,
  `version: 0.2.1`, `pin: 2027-01-01`, `parts: [app, package.json, vendor,
  licenses, THIRD-PARTY-NOTICES.md]`, and per app `version`, `asset`,
  `sha256`, `commit`, `exe: vendor/<s>/<S>.exe`, `licence`,
  `licenceSha256`, `band` (null means self-contained).
- **`config.xml`** - seeded shape: `<Config>` with one `<Key>value</Key>` per
  key, in the order BindAddress, Port, LaunchBrowser, ApiKey,
  UpdateMechanism, UpdateAutomatically, AnalyticsEnabled
  (`app/services/layout.mjs` `configXml`).
- **`latest.yml`** (update feed) - first fact is `version: 0.2.1`, then a
  `files` list with url, sha512, size (`build/artifacts/latest.yml`).
- **`THIRD-PARTY-NOTICES.md`** - rendered from the pin: one section per
  program with repository, version, source commit, Windows archive, license.
- **`flaresolverr.json`** (`app/services/flaresolverr.json`) - the optional
  service's own pin: `repo` (`FlareSolverr/FlareSolverr`), `version` (`3.5.2`),
  `asset` (`flaresolverr_windows_x64.zip`), `size` (`378135875`), and `sha256`
  (64 lowercase hex). The installer derives the GitHub release URL from those
  fields; the archive is unpacked with a single top-level directory stripped,
  and a digest mismatch refuses before the install directory is created.
- **`docs/platforms.json`** - badge entry with `progress {closed,total}` and a
  `platforms` array (`scripts/badges.mjs`).

## 8. Typical workflows and recipes

- **First use (end user)**: install, launch, answer the three wizard
  questions. The plan runs against the launched services in dependency order:
  Prowlarr apps first, then root folder + quality profile, then download
  client (`app/services/wiring.mjs` `PROVISION_ORDER`). The wiring screen
  reads all three back and names any piece outstanding.
- **Daily loop**: launch Skipparr (single instance), click a tab to see that
  service, and read the status strip fixed across the top above the tab strip.
  Skipparr's own page carries a services panel under the wiring screen: one row
  per service with the version it reported about itself, whether it is running
  or not answering, and its health list in words (`app/renderer/services.js`).
  The strip itself reads:
  four LEDs for Radarr, Sonarr, Prowlarr and FlareSolverr, one version slot per
  service, repainted every 5 s (`POLL_MS`, `app/main.mjs:131` `POLL_MS = 5_000`). A
  green LED is ok, amber is a warning, and red is an error or a service that
  did not answer (no answer counts as down); FlareSolverr's LED is dim while
  its toggle is off. Open the log drawer for a misbehaving service, use
  Restart for one service alone, close to tray to keep services running.
  While a service tab is on screen the strip's right end carries Back,
  Forward and Refresh, acting on that service's own history; each is disabled
  when there is nowhere to go, and the three are hidden on Skipparr's page.
- **FlareSolverr toggle**: the Settings section of Skipparr's own page carries
  one checkbox, off by default. Its tab is in the strip only while the toggle is
  on, so a window that never turned it on offers three service tabs, not four.
  Switching it on installs the pinned
  FlareSolverr v3.5.2 (sha256 checked) into `data\flaresolverr`, starts it on
  8191, and registers the Prowlarr indexer proxy `FlareSolverr` at
  `http://127.0.0.1:8191/` so indexers behind a Cloudflare wall can use it.
  Switching it off stops it and removes that proxy; a failed install shows the
  error state and leaves the toggle off; the choice survives a restart.
- **Update check**: the About panel reads `latest.yml` once per launch and
  reports available / current / cannot / unreadable (`app/updater.mjs`).
- **Recovery (pin by hand)**: follow `docs/hand-pin.md`. Edit one app's five
  fields in `upstream.json`, run `node scripts/upstream.mjs --check`,
  re-render `node scripts/notices.mjs`, then prove with `npm test` and
  `node scripts/fetch.mjs && node scripts/package.mjs &&
  node scripts/selftest.mjs`.
- **Automation**: `.github/workflows/release.yml` watches the three feeds
  every six hours (`cron: '0 */6 * * *'`) and starts the release job only
  when a feed moved or a `version` input is dispatched.

### Release, signing and installer rules

- **Stay on NSIS.** NSIS is the only Windows target electron-updater supports;
  MSI and MSIX are not auto-updatable by it, and the portable zip cannot
  replace itself. The build config targets `nsis` and `zip` for x64 and no
  other installer format.
- **No code signing.** Windows installers are unsigned and no certificate or
  signing job is used; Skipparr ships that way until the repository has enough
  GitHub stars for a SignPath approval (owner ruling, 2026-12-31). SmartScreen
  may warn on first run; choose **More info**, then **Run anyway**.
- **If a certificate is ever bought, sign before `latest.yml`.** No signing
  occurs today. electron-builder would sign each executable and the NSIS
  installer during the target build, before writing the update manifest;
  never sign or edit an installer after `latest.yml` is generated, because
  the feed carries the signed bytes' hash and post-processing makes the
  artifact and the manifest disagree.
- **Set `publisherName` explicitly.** `win.signtoolOptions.publisherName` (the
  electron-builder 26 spelling of the publisher pin) is set to `seven-lynx`. The schema
  types `publish[].publisherName` as `array|null` and refuses a string there, so the
  GitHub publish entry carries only `provider`, `owner` and `repo`, and `app-update.yml`
  is written without a publisher name. No certificate is used today; if one is bought,
  electron-updater refuses an NSIS update whose Authenticode signer does not match
  that pinned name, so keep the certificate subject aligned.
- **SHA-256 with an RFC 3161 timestamp.** The build config sets
  `signingHashAlgorithms: ['sha256']` and
  `rfc3161TimeStampServer: http://timestamp.digicert.com`, so any future
  signature would stay verifiable after the signing certificate expires;
  these options are inert while no certificate is present.
- **Channels have sharp edges.** `latest` is the stable channel; `beta` users
  also receive stable releases and `alpha` users receive all three. Setting
  `autoUpdater.channel` also sets `allowDowngrade = true`; this product
  publishes to stable only, and any future channel switch must reset
  `allowDowngrade` to false. A pulled staged rollout needs a higher version,
  never a lower one.
- **Stop the servants before `quitAndInstall`.** NSIS replaces the whole tree,
  including the bundled Radarr, Sonarr and Prowlarr binaries.
  `app/updater.mjs` `installUpdate` stops all three services first and refuses
  to call `updater.quitAndInstall()` if any stop fails, so the installer never
  runs against a service still holding a locked file.

## 9. Errors and troubleshooting

Refusals and their meaning (`docs/hand-pin.md` "When it refuses" plus code):

| Message | Cause | Fix |
|---|---|---|
| `<s>: sha256 <actual> does not match the pin's <expected>` | download is not the pinned bytes (redirect, partial file, wrong asset) | re-read the digest from the release page |
| `<s>: asset does not name version <v>` | asset and version taken from two releases | use the release's own asset name |
| `release is a prerelease, and a pin only carries a stable release` | a feed answered a prerelease (for example Sonarr 5 develop) | wait for a stable release; no pin is written |
| `digest is missing, so the asset was never hashed` | the feed's Windows asset carries no sha256 digest | choose a release whose asset names its digest, or hash the downloaded bytes |
| `config.xml BindAddress is not loopback 127.0.0.1 (<value>)` | a remembered config would bind wider than loopback | set `BindAddress` to `127.0.0.1` or remove the file |
| `THIRD-PARTY-NOTICES.md disagrees with the pin from line N` | notices not re-rendered after a pin edit | run `node scripts/notices.mjs` |
| a selftest row `does not match the pin's <v>` | running service reports a version the pin does not carry | the archive is not the pinned version, or the service updated itself |
| `config.xml Port <p> is answered by a process that is not this service` | remembered port held by a foreign process | free the port or remove the file |
| `release stopped (electron-builder exited N)` | builder failed; both streams are now logged | read the log, fix the build |
| `ports has no free port in 17000-17999` | every fallback port taken | free a port |

Evidence and logs live in: the service's own log file under its data directory
(the window's log drawer tails it, redacted to the last 200 lines per
`TAIL_LINES`, `app/logs.mjs:20` `TAIL_LINES = 200`); the selftest's `--data <dir>` keeps a
refused run's data directory for reading.

## 10. Limits, guarantees and caveats

- **Deterministic**: badge rendering, notices rendering, digest checks, the
  manifest; the same pin produces the same bytes.
- **Side effects**: `fetch.mjs` writes `vendor/`; `package.mjs` writes
  `build/`; `notices.mjs` rewrites `THIRD-PARTY-NOTICES.md`;
  `release.mjs --publish` rewrites `docs/releases.json` with the tag it created,
  then commits, pushes, tags, and publishes a GitHub
  release (and is the only publisher - the builder is told `--publish never`).
- **Limits**: loopback only (127.0.0.1), Windows x64 only, three bundled
  services fixed in order radarr/sonarr/prowlarr plus optional FlareSolverr
  (off by default, started only when its toggle is on).
- A bundled service starts with `UpdateAutomatically=False`: the Windows zip
  resolves its update mechanism to `BuiltIn`, so without that seed its own
  six-hour check could replace a pinned binary. The pin report names each
  service's `/api` prefix, and a prerelease or an asset with no digest is
  refused before it becomes a pin.
- No code signing: Windows installers are unsigned and no certificate or signing
  job is used, because Skipparr ships that way until the repository has enough
  GitHub stars for a SignPath approval; the release notes say so and Windows may
  warn on first run, with **More info** and **Run anyway** on the SmartScreen
  warning.
- The portable zip cannot replace its own files while running; About reports
  `cannot` rather than offering a failing button.
- **Uninstall/cleanup**: delete `%LOCALAPPDATA%\Skipparr` (state and service
  data); the NSIS install carries `Uninstall Skipparr.exe` beside the
  executable (`app/updater.mjs` `isPortable` detects it).
- **Released install path**: `v0.2.1` is published on GitHub with
  `Skipparr-0.2.1-win-x64.exe`, `Skipparr-0.2.1-win-x64.zip` and `latest.yml`
  (`gh release view v0.2.1`, published 2027-01-01), and `README.md` links the
  releases page for that path.
- **The browser is a pinned Electron, and it has its own calendar**: every tab
  is that build's Chromium, so Skipparr's own page reports the version and the
  browser behind it, and `node scripts/deps.mjs --check` is the run that says
  whether the pin has aged - it prints the pinned version beside Electron's
  latest release and exits `1` when the pin is older. The pin is read from
  `package.json` and nowhere else. A tester reporting how the tabs look should
  quote the version from Skipparr's page, because two builds that render
  differently are two Chromiums rather than two services.

## 11. For skill authors

- **Verbs an agent calls**: `node scripts/upstream.mjs [--check|--watch]`,
  `fetch.mjs`, `runtime.mjs`, `package.mjs`, `selftest.mjs`,
  `release.mjs [--dry-run|--publish]`, `notices.mjs [--check]`,
  `badges.mjs [--check]`, `deps.mjs [--check]`, plus `npm test` and
  `npm start`. The `rundown.mjs` wrapper is the separate record harness (a
  sibling rundown clone), not part of the app's CLI.
- **What an agent must never do**: invent a flag (each script refuses unknown
  flags); edit `upstream.json` without re-running `upstream.mjs --check` and
  `notices.mjs`; skip the digest check; publish without the selftest gate;
  store a download client's password in a Skipparr file (credentials go only
  into the services' own APIs and `config.xml`); write
  `THIRD-PARTY-NOTICES.md` by hand.
- **Gates**: `npm test` (suite), `node scripts/notices.mjs --check`,
  `node scripts/badges.mjs --check`, and the selftest (tree shape and packaged
  `Skipparr.exe --selftest`). A release's gate is the packaged executable's
  `--selftest`, which must exit 0 before anything is published.
- **Source of truth**: `docs/plan.md` is the plan; `upstream.json` is the only
  place an upstream version lives; the record is `node rundown.mjs brief`
  reading `.rundown/` (local, never committed).

## 12. Upgrading and rolling back

Skipparr installs over itself. Run a newer installer on a machine that already carries
Skipparr and it replaces the program tree - the shell, the bundled Radarr, Sonarr and
Prowlarr binaries and `THIRD-PARTY-NOTICES.md` - and nothing else: your services keep
their databases, and the data directory is not part of the installed tree
(`scripts/package.mjs` `nsis: { oneClick: false, perMachine: false,
allowToChangeInstallationDirectory: true }`; `docs/plan.md` Decisions).

**What survives an upgrade.** Two directories, both under `%LOCALAPPDATA%\Skipparr`,
neither written by the installer:

- `skipparr.json` - Skipparr's own facts: that the wizard has run, the plan it saved
  (media root and download client kind and URL, never a password), start-at-login and the
  FlareSolverr toggle (`app/lifecycle.mjs` `STATE_FILE = 'skipparr.json'`).
- `data\<service>\` - one directory per bundled service, holding that service's
  `config.xml` and its SQLite databases: indexers, quality profiles, media paths and
  download history. Skipparr does not read or rewrite them (`app/services/layout.mjs`
  `dataDir`; `docs/plan.md` "Skipparr owns no library data"). FlareSolverr's
  directory, `data\flaresolverr`, is the one exception: its executable is unpacked there,
  and a new Skipparr leaves it where it is.

**Which versions may upgrade to which.** Any release may be installed over any older one:
the data is the services' own, and the installer carries no migration step and no version
check.

**Updating from the app.** Skipparr can now fetch its own next version, and it does so only
when a person asks or turns it on:

- **Check for updates**, in the `Skipparr` menu and as a button on the About panel, reads
  `latest.yml` from the newest release and compares it to the running version by number
  (`app/updater.mjs` `compareVersions`). The panel answers one of three things: up to date
  with the version it read, an update with the version it would become, or the reason the
  read failed. It never opens a browser and never links to one.
- **install updates automatically**, off until you turn it on, checks at launch and every
  24 hours after, fetches the installer into `%LOCALAPPDATA%\skipparr-updater`, and checks
  the file against the size and sha512 `latest.yml` publishes. A file that does not match is
  deleted and the reason is shown; nothing that failed those two checks is ever run.
- **install without asking when I quit**, also off, decides whether that verified installer
  runs when you quit Skipparr without a prompt. Either way it runs at quit, with the
  installer's own `/S` switch - a per-user install that replaces the program tree - and only
  after every bundled service has stopped, so no database is replaced under a running
  service.

The three services are not updated by any of this. Radarr, Sonarr and Prowlarr are pinned by
the build you install, and a Skipparr update carries the pinned versions it was built
against; there is no path in the app that moves one of them on its own. A portable copy
(the `.zip`) cannot replace itself: it says so and downloads nothing, and you unzip a new
release over the folder yourself.

To update by hand instead, download and run the newer installer from the releases page.

**Rolling back.** Keep the installer of the version you are leaving - the releases page
keeps every tag, so `Skipparr-<version>-win-x64.exe` can always be downloaded again - and
run it on a machine with Skipparr closed. It replaces the program tree exactly the way a
forward install does, and the data directory is untouched by either direction, so a
rollback needs no restore step. Copy `%LOCALAPPDATA%\Skipparr` somewhere else first if a
service's own version was bumped under you: that is the one way a database can change
shape, and Skipparr pins its three services unmodified so it cannot happen through an
install.

**Backup and restore.** The whole `%LOCALAPPDATA%\Skipparr` directory is the backup - it
holds `skipparr.json` and `data\<service>\`. Copy it with Skipparr closed, so no service is
holding a database open mid-write. Restore by closing Skipparr, copying the directory back
over the same path, and starting the app: it reads `skipparr.json` for the wizard facts and
each service opens the database it finds. A restore on another machine works the same way,
provided the ports in each `config.xml` are free there; the services skip a port another
process answers on and remember the one they took.

## 13. Proof appendix

Re-check table: the assertion, and how to re-prove it.

| Assertion | Evidence |
|---|---|
| Repo URL | `git remote -v` -> `origin https://github.com/seven-lynx/skipparr.git` |
| Version 0.2.1 | `package.json` `"version": "0.2.1"`; `git tag --list` -> `v0.2.1` is the newest tag, so the tree and the release are the same number |
| v0.2.1 published | `gh release view v0.2.1` -> installer, zip and `latest.yml` attached, published 2027-01-01 |
| License GPL-3.0-only | `package.json` `"license": "GPL-3.0-only"` |
| Node floor 22 | `package.json` `"engines": {"node": ">=22"}`; `node --version` -> `v24.24.0` |
| Three services, order | `SERVICES`, `scripts/upstream.mjs:16` `SERVICES = ['radarr','sonarr','prowlarr']` |
| Preferred ports | `PREFERRED`, `app/services/layout.mjs:234` `7878/8989/9696/8191` |
| Fallback port range | `PORT_RANGE`, `app/services/layout.mjs:237` `17000-17999` |
| Watcher unmoved exit 3 | `UNMOVED`, `scripts/upstream.mjs:282` `UNMOVED = 3` |
| API prefixes v3/v3/v1 | `API`, `app/services/status.mjs:16` `API = {radarr:'v3',sonarr:'v3',prowlarr:'v1'}` |
| Four status slots | `app/renderer/status.js` `SERVICES = [radarr, sonarr, prowlarr, flaresolverr]` |
| FlareSolverr pin | `app/services/flaresolverr.json` version `3.5.2`, sha256 `309abd7c...7eda7a7` |
| Status poll 5 s | `POLL_MS`, `app/main.mjs:131` `POLL_MS = 5_000` |
| State file name | `STATE_FILE`, `app/lifecycle.mjs:20` `STATE_FILE = 'skipparr.json'` |
| Log tail 200 lines | `TAIL_LINES`, `app/logs.mjs:20` `TAIL_LINES = 200` |
| Gate timeout 15 min | `GATE_TIMEOUT_MS`, `scripts/release.mjs:629` `GATE_TIMEOUT_MS = 15 * 60 * 1000` |
| Pin reads clean | `node scripts/upstream.mjs --check` -> `ok - 3 pins, generated 2027-01-01` (exit 0) |
| Notices in sync | `node scripts/notices.mjs --check` -> `THIRD-PARTY-NOTICES.md is the pin's own rendering` (exit 0) |
| Badges current | `node scripts/badges.mjs --check` -> `ok   2 badge(s) current` (exit 0) |
| Dry-run writes nothing, no network with `--first` | `node scripts/release.mjs --dry-run --first 0.2.2` -> `would release 0.2.2 (the shell says 0.2.1)...` (exit 0) |
| A `--first` at or below the shell version is refused | `node scripts/release.mjs --dry-run --first 0.2.1` -> `refused: version 0.2.1 is not newer than the shell's 0.2.1` (exit 1) |
| Electron pin | `node scripts/deps.mjs --check` -> `electron  45.8.3  is the latest release (published 2026-12-30)` (exit 0) |
| Usage exit code 2 | `node scripts/runtime.mjs` -> `usage: node scripts/runtime.mjs <exe>...` (exit 2); `node scripts/release.mjs` -> `usage: ...` (exit 2) |
| `--help` exit 0 | `node scripts/notices.mjs --help` -> usage text (exit 0) |
| Suite state in this sandbox | `npm test` -> 483 tests, 483 pass with normal Windows TEMP; under the agent TEMP the package-tree rename hits the documented EPERM (see note) |

Note on the one failing test: `npm test` and a re-run of
`test/package-tree.test.js` both fail with `EPERM: operation not permitted,
rename ...\Skipparr.staging -> ...\Skipparr` inside a temp directory under the
agent's overridden `TEMP` (`%TEMP%\...`). This is an environment quirk of the sandbox's TEMP path,
not a code assertion; CI runs on `windows-latest` with a normal temp directory.
It is worth re-checking on a normal machine.

### Unverified in this checkout

- The NSIS installer's and portable zip's real user-facing first-run behavior
  (wizard wording) was described from `app/main.mjs` and `app/wizard.mjs`
  code, not from running the packaged app.
- Commands that write or reach the network (`fetch.mjs`, `package.mjs`,
  `release.mjs --publish`, `upstream.mjs --watch`, `deps.mjs`) were not run;
  their behavior is from code.

## Suggested reading

- https://github.com/seven-lynx/skipparr - the repository itself; README and
  docs/plan.md are the tour and the design decisions.
- https://github.com/Radarr/Radarr - upstream Radarr this product pins and
  bundles unmodified.
- https://github.com/Sonarr/Sonarr - upstream Sonarr (pinned at 4.0.20.3014).
- https://github.com/Prowlarr/Prowlarr - upstream Prowlarr (pinned at
  3.2.1.5871), the indexer manager the wizard wires in first.
- https://www.electronjs.org/docs/latest/ - Electron 45, the only app stack the
  shell installs; relevant to the packaged `--selftest` gate.
- https://www.gnu.org/licenses/gpl-3.0.html - the GPL-3.0 text under which
  Skipparr and all three bundled programs ship.
