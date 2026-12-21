# Skipparr

Skipparr runs Radarr, Sonarr and Prowlarr as one Windows desktop application: one
installer, one window, a tab per service showing that service's own interface, and a
pipeline that republishes Skipparr whenever any of the three upstreams ships a release.

## Overview

Skipparr is a Windows desktop application that bundles three server applications -
Radarr, Sonarr and Prowlarr - into one product with one window and a tab per service, and
that rebuilds and republishes itself whenever any of the three upstreams publishes a new
version. The services are shipped unmodified. Skipparr is the supervisor, the window, and
the wiring between them.

## What a person needs before installing it

- Windows 10 22H2 or Windows 11, x64. Nothing else: no .NET install to find, no Node on the
  PATH, no console. If the pinned assets need a runtime band, the installer carries it.
- A download client they already run - qBittorrent, SABnzbd, NZBGet, Transmission or
  Deluge - reachable from this machine, with its URL, port and credentials to hand.
  Skipparr configures that client once; it never installs or manages one.
- A media root on a local or network drive, or the appetite to pick one in the wizard.
- Optionally, indexer accounts. Without them Radarr and Sonarr run and find nothing, which
  is a state the status bar names rather than hides.

## Goals

- One installer, one window, one tray icon and one updater, for the three applications a
  person would otherwise install and maintain separately.
- Every feature each service already has, because a tab shows that service and not a
  reimplementation of it.
- The three wired to each other on first run: Prowlarr pushes indexers into Radarr and
  Sonarr, and both point at one download client the user already runs.
- A first run that asks three questions, and a second run that asks none.
- A visible account of what is running: three health dots, the three versions the services
  report about themselves, and the log of whichever one is misbehaving.
- A new Skipparr release within hours of any upstream release, with no human step between
  the upstream tag and our published asset.
- A download whose bytes disagree with the pin never reaches a user.

## Non-goals

- Rewriting any of the three interfaces. The tab is their interface.
- Patching, forking or modifying an upstream binary. We distribute them exactly as their
  maintainers published them, and that is also what keeps the GPL obligations simple.
- Installing or managing download clients, indexers or a media server. We configure a
  client the user already runs, and we stop there.
- Choosing a media server for the user, or presenting a library of our own. Radarr and
  Sonarr serve their own pages to whatever plays the files.
- Multi-user hosting, remote access, or any bind address other than loopback.
- Code signing for the first release. Recorded as an open item, not silently skipped.
- Linux and macOS. The Windows x64 build is the product.
- A plugin system, a theme, or settings of our own beyond the three the wizard needs.

## What "all the features" means here

The requirement is every feature of all three applications, and there is exactly one way
to arrive there: ship the applications. A wrapper that reimplements an interface starts
behind its upstream on the day it is written and falls further behind every release, and
this product's own auto-rebuild would then deliver upstream changes into a tree that
cannot keep up with them. So the tab is a Chromium view onto the service's real page,
served by the service's real process, talking to its real SQLite database. Skipparr owns
the process lifecycle, the ports, the data directories, the wiring between the three, and
the update path. It does not own the interface.

Skipparr is therefore a desktop app whose three tabs are Chromium views, and each service
exposes its own REST API on loopback: the wizard, the health checks, the version reads and
the wiring screen all go through that API rather than through a database or a config file
we would have to keep in step with their schema.

## Architecture

- `app/main.mjs`: the Electron main process. Window, tab host, tray, single-instance lock,
  and the updater's entry point.
- `app/tabs.mjs`: the tab model - which views exist, what each one loads, and the order the
  strip shows. Pure, with the view constructor passed in.
- `app/chrome.mjs`: the strip's buttons, the three heights and the rectangles a service view and
  the log drawer may fill, the channels our page and the window share, and the one activation that
  presents a view - or hides them all for our own page.
- `app/preload.cjs`: our own page's one bridge - what the page asks for, and the answers the
  window pushes to it. Sandboxed, so CommonJS, and no service view is given it.
- `app/policy.mjs`: the loopback allowlist, the scheme our own page is served over and the
  `webPreferences` every view gets, as data, so a test reads them instead of a review trusting
  them.
- `app/boot.mjs`: what a launch starts - the three services prepared from the vendor tree,
  started in pin order and handed to the quit path, with a refusal kept as a row.
- `app/logs.mjs`: the log tail - a ring buffer over a service's own log file, redacted.
- `app/memory.mjs`: the bytes Electron reports about this build's own processes, summed - what
  About states, and `null` when nothing was measured.
- `app/selftest.mjs`: the application's own gate - `--selftest` starts the three services from the
  vendor tree the build carries, reads each one's version and exits 0 only when all three equal the
  manifest beside that tree.
- `app/lifecycle.mjs`: single instance, tray, start at login, and the quit path that stops
  every child.
- `app/wizard.mjs`: the first-run state machine, from three answers to a provisioning plan.
- `app/updater.mjs`: the feed's answer about a newer release - read once per launch, answered rather
  than thrown, and `cannot` for a build that cannot replace itself.
- `app/services/layout.mjs`: data directories, port allocation and `config.xml` seeding.
  Takes the app data directory and the port probe as arguments.
- `app/services/supervisor.mjs`: spawn, health, stop, and restart with backoff, capped at a
  fixed number of attempts whose count the status carries. Takes the spawn function and a clock
  as arguments.
- `app/services/status.mjs`: the loopback HTTP calls - ping and system status - and the one
  JSON error shape every caller sees.
- `app/services/poll.mjs`: one read per prepared service, answering the bar's shape - the version
  and health it reported, or `null` for a service that did not answer.
- `app/services/wiring.mjs`: the HTTP calls that provision Prowlarr apps, root folders, a
  quality profile and the download client.
- `app/renderer/`: our own chrome only - tab strip, status bar, About page, log drawer, wizard.
  Plain HTML, CSS and JavaScript, no framework.
- `scripts/`: the pipeline - `upstream.mjs`, `fetch.mjs`, `runtime.mjs`, `package.mjs`,
  `release.mjs`, `selftest.mjs`. Node, no dependencies.
- `vendor/`: extracted upstream binaries. Gitignored, rebuilt from the pin, never
  committed.
- `test/`: one file per module, `node:test`, plus `test/fixtures/` for the recorded release
  payload and the fake service binary.

Every module takes its collaborators as arguments, the way rundown takes git and run, so
the suite never launches a service, opens a window, or touches the network.

Each service runs as its own process on its own loopback port, with its own data
directory, and is stopped when Skipparr exits. A tab is a view onto that process, created
the first time the tab is activated, so an unused tab costs nothing.

## Decisions

Settled, and written here so it is not re-litigated at turn six. Reopening one is a change
to this document first.

- **The tab is a view, not a port.** A `WebContentsView` onto the service's own loopback
  URL: no iframe, no reverse proxy, no reimplementation.
- **One process, one data directory, one port per service.** Nothing is shared between the
  three but the window and our state file, so a service that dies takes nothing else with
  it.
- **Skipparr owns no library data.** Media paths, indexers, quality profiles and download
  history live in each service's own SQLite database, written through its API. We never
  read that database.
- **State lives under `%LOCALAPPDATA%\Skipparr`.** `data\<service>\` per service, and
  `skipparr.json` for our own handful of facts. The checkout holds none of it.
- **Ports are preferred, never stolen.** Radarr 7878, Sonarr 8989, Prowlarr 9696, then the
  first free port in 17000-17999. A port another process answers on is skipped, and the
  choice is written to `config.xml` and remembered, so a restart reuses it.
- **`config.xml` is seeded once.** `BindAddress=127.0.0.1`, `Port`, `ApiKey` (32 lowercase
  hex), `LaunchBrowser=False`, `UpdateMechanism=External`, `AnalyticsEnabled=False`. An
  existing file is read, never rewritten. Measured on 2026-12-12 against the pinned Radarr:
  every key but `UpdateMechanism` survives the first start, and the build rewrites that one
  to `BuiltIn`, so the seeded value states the intent and enforces nothing on its own.
- **Health is the service's own answer.** `/ping` returning 200 and `{"status":"OK"}`; the
  version and the health detail come from `/api/vN/system/status` - v3 on Radarr and
  Sonarr, v1 on Prowlarr.
- **The shell states nothing it did not read.** No version, no health and no port comes
  from a constant or a guess.
- **Our chrome is a page we load, and one preload bridge is how it asks.** The strip, the bar,
  the panes and the wizard are one document under `app/renderer/`, loaded into a view of our own
  whose preload exposes the answers the window already holds - a status report, a log tail, a
  restart, the update answer. No service view is given that bridge, and no script is injected
  into a service's page. It is the surface Skipparr opens on, with the three services as tabs
  beside it, and it is served over a scheme this product registers as privileged rather than from
  `file://`: Chromium refuses a module `import` from an opaque origin, the bar is a module, and a
  bar that never paints is exactly the failure the surface exists to prevent.
- **Closing is not quitting.** Closing the window hides to the tray and leaves the three
  running; Quit, an OS shutdown, and a second launch of a running Skipparr all stop them.
- **Skipparr's version is semver from 0.** A patch for each upstream republish, a minor for
  a feature of our own, a tag `v<version>`. The pin is not the version.
- **The feed is this repository's releases.** The installed build reads `latest.yml`; the
  portable zip is published beside it and cannot replace itself while running.
- **Credentials stay in the service that owns them.** The wizard writes a download client's
  password into Radarr and Sonarr through their APIs. It is never in a Skipparr file, and
  the log tail redacts what the services print.
- **The first run's questions are the window's, and the page only paints them.** `app/wizard.mjs`
  owns the questions and refuses an answer it cannot use, and our page imports nothing outside
  `app/renderer/` - so the questions arrive over the preload bridge and an answer leaves the same
  way. A refused answer travels back as the refusal and no done fact is written, which keeps every
  check in the one module that can make it.
- **The install is per-user and asks for no elevation.** `scripts/package.mjs` fixes
  `perMachine: false` and lets a person choose the folder; the data already lives under
  `%LOCALAPPDATA%`, so a machine-wide install would buy a UAC prompt and nothing else.
- **A pinned service is never allowed to move itself.** The seed states `UpdateMechanism=External` and
  the build rewrites it to `BuiltIn`, so the release selftest holds the line instead: it compares each
  running version to the pin, and a disagreement fails the build rather than publishing a version this
  repository did not choose.
- **A newer release is reported, not installed.** The About panel reads `latest.yml` once per launch
  and states what it found; our chrome downloads nothing, runs no installer and restarts into nothing.
  The portable zip cannot replace its files while it runs, and says that instead of offering a button
  that would fail halfway.
- **A first run that cannot reach the download client still keeps the answer.** That one provisioning
  call is skipped and the readback names it outstanding, so a half-built chain is visible on the screen
  rather than hidden behind a retry nobody asked for.

## Assumptions the pinned build settles

Where this document commits to a behavior and the binary is the authority, the phase that
needs the answer reads it from the pinned asset rather than guessing, and a disagreement
changes this section instead of being worked around:

- The argument or environment variable that moves a service's data directory. Read on
  2026-12-12 from the pinned Radarr and its own bytes: `/data=<dir>` on Windows, which
  `Radarr.Host` lists as the switch `data` beside `nobrowser`, and no environment variable
  does the same job. A throwaway start with that argument wrote its `config.xml` into the
  named directory and left `%APPDATA%\Radarr` empty, so the directory we hand over is the one
  the service reads and writes.
- The runtime band each asset needs, read from its own `runtimeconfig.json`. Read on
  2026-12-12 from the pinned assets: all three are self-contained, so no band is bundled for
  them. An upstream that ships a framework-dependent asset is read the same way, and the
  answer changes this line.
- Whether an API key written into `config.xml` is accepted on the first start. Read on
  2026-12-12 from the pinned Radarr: yes. A 32-hex key seeded into a fresh directory answered
  `/api/v3/system/status` with `version=7.0.3.10918`, and the same call without a key
  answered `401`, so the key is the only thing standing between a tab and the API.
- Prowlarr's application schema, and whether `syncLevel` `fullSync` is what makes an indexer
  land in Radarr and Sonarr without a manual sync.
- Whether a throwaway start on an allocated port leaves a database behind that a later
  start refuses. Read on 2026-12-12 from the pinned Radarr: it leaves `radarr.db`, `-shm`,
  `-wal` and `logs.db`, and a second start on that directory came up in a second and answered
  with the same key, so a leftover database is not a refusal - which is also what makes
  attaching to an existing directory safe.

## The pin

`upstream.json` is the only place a version lives. It names, for each service, the release
version, the exact Windows asset, the digest of that asset, and the upstream commit it was
built from. Three hundred megabytes of binaries are never committed: the pin is the
guarantee and `vendor/` is rebuilt from it.

```json
{
  "generated": "2026-12-12",
  "apps": {
    "radarr": {
      "repo": "Radarr/Radarr",
      "version": "7.0.3.10918",
      "asset": "Radarr.master.7.0.3.10918.windows-core-x64.zip",
      "sha256": "0000",
      "commit": "0000"
    }
  }
}
```

Three things write it, and nothing else does: the watcher when an upstream moves, a person
following the hand-pin procedure, and a test that writes its own copy and never touches
the real file.

A digest that does not match is a refusal, not a warning. Which of the three need a
bundled .NET runtime is read from each asset's own `runtimeconfig.json` and never assumed
or hardcoded, so the next upstream .NET bump is a build that follows the data rather than
a build that breaks silently.

## The release pipeline

One workflow, two jobs, on a schedule and on demand.

- The watcher asks each repository for its latest release, compares it to the pin, and
  exits `3` when nothing moved. Nothing moved is a green run with no output and no commit.
- When something moved, the release job downloads the three assets, verifies each digest,
  extracts them, reads the runtime band, packages the tree, gates the tree, and builds.
- The gate is `--selftest`, twice: the tree the assembly step made, whose binaries are started
  and read back, and then the application the build produced - `build\artifacts\win-unpacked\Skipparr.exe`
  - which starts the same three services out of its own `resources\` tree, reads each one's
  version, compares it to the manifest beside that tree, and exits `0` without opening a window.
  A build whose services do not start is never published, and the gate has been seen to fail
  before it was trusted.
- Only then does the job commit the new pin, bump Skipparr's version, and create the
  release at that commit, so a tag never points at a tree that disagrees with its own
  asset. The order is verify, selftest, build, gate, commit, bump, tag, publish, and a failure
  above any of those lines leaves the pin alone. The version is written before the tree rather
  than after the gate, because the tree's own `package.json` and both artefact names carry it; a
  stage that refuses restores those bytes, which is what leaves the pin and the version
  alone.
- Release notes name the three versions and the upstream commit behind each, which is also
  how the source offer required by the license is answered.

The one release a movement cannot start is the first: the pin is current because nothing was
ever published, so `--first <version>` names the version it publishes at, keeps the pin as it
stands, and refuses a tag the remote already carries. The order above is unchanged and the
selftest still decides, but the version is a person's number, because the walk only ever takes
a patch.

The installed build updates itself from the same feed: `latest.yml` on this repository's
latest release. The portable zip cannot replace its own files while running, and its About
tab says so rather than pretending.

Nothing in the pipeline is a judgement. Each step is a command whose exit code decides
whether the next one runs, which is why the selftest exists at all.

## Testing and the gates

- The suite is `node:test`, run by `npm test`, and every module takes its collaborators -
  the spawn function, the clock, the fetch, the directory root - as arguments. No test
  launches a real service, opens a window, or reaches the network; the fake service binary
  binds loopback and nothing else, and does nothing at all unless it is handed a data
  directory, because `npm test` loads it as a test file too.
- One test file per module, named after it; a module whose lifecycle outgrew one file keeps
  one file per behavior, named the same way (`supervisor-start`, `supervisor-stop`). A
  recorded release payload in the test fixtures stands in for GitHub's JSON, and a fake
  service binary stands in for Radarr.
- A step's `Verify:` is one command that fails while the work is missing. A step whose
  `Verify:` already passed before the work existed proves nothing, and is amended before it
  is recorded.
- A segment's gate is `node rundown.mjs guard && npm test`. A release's gate is the
  packaged application's `--selftest`. A gate that cannot decide does not pass.
- Anything that needs a real port, a real service binary or a real release belongs in the
  selftest and says so in its step. That is the only place the real binaries run.
- `.github/workflows/test.yml` runs `npm test` on every push and pull request, on a Windows
  runner, so a red suite is known before it merges.

## Licensing and attribution

Radarr, Sonarr and Prowlarr are each GPL-3.0. Skipparr redistributes their binaries, so:

- Skipparr is GPL-3.0: `LICENSE` carries the text, `package.json` says `GPL-3.0-only`, and
  `test/license.test.js` reads both so the field cannot drift back to MIT.
- Every release carries each upstream's own license file, unmodified, plus a notices file
  naming the repository, the exact commit and the license of each bundled program.
- No upstream binary is patched. What we ship is what they published.
- The source offer is answered by the commit named in the release notes: the corresponding
  source of each bundled program is the tag it was built from.
- The name carries the `-arr` convention of that family, and the README, the notices file
  and the installer's first screen each say plainly that Skipparr is not affiliated with,
  endorsed by, or supported by the Radarr, Sonarr or Prowlarr projects.

## Where the record lives

The plan is this document. The record is `node rundown.mjs brief`, and every verb reads the
show in `.rundown/`, which is local to the clone and is excluded from git by
`.git/info/exclude`. Nothing in `.rundown/`, `.clinerules/` or `.github/skills/` is ever
committed. A step page carries a title, what it owns, what done means and one `Verify:`
command; the fold over the log is the only thing that says whether a step is done.

## Risks and open questions

Each of these is a question with a rule and a place the answer lands, not a worry.

- **A framework-dependent asset would need a bundled .NET band.** *Cost:* a user with no
  .NET gets a build whose services do not start. *Rule:* the band is read from the pinned
  `runtimeconfig.json` and never assumed, and a band that is needed is bundled, because a
  user may have no runtime at all. *Answer:* all three assets on the current pin are
  self-contained - their configs list `includedFrameworks` and no `frameworks` - so nothing
  is bundled, and `test/runtime.test.js` reads the recorded configs so a change is a red
  suite rather than a silent one. *Lands in:* the runtime step.
- **An existing install.** *Cost:* a user may already run these services on the default
  ports, and a fight over a port or a database corrupts one of the two. *Rule:* detect,
  attach where that is safe, otherwise allocate from 17000, and never take a port another
  process answers on. *Lands in:* the port step.
- **Memory.** *Cost:* three services plus up to three Chromium views is a real resident
  cost on an 8 GB machine. *Rule:* About reports measured bytes rather than an estimate,
  views are created on first activation, and closing the window can leave the services
  running. *Lands in:* the tab step.
- **The interface is theirs.** *Cost:* an upstream redesign changes our tabs without
  warning. *Rule:* that is the price of the choice above, and it is why a tab is a view and
  not a port. *Lands in:* nothing; this one is accepted.
- **Electron is a Chromium with CVEs.** *Cost:* a pinned Electron is a pinned browser.
  *Rule:* Electron is bumped on a monthly cadence whether or not an upstream moved, and a
  published remote-code-execution CVE is a release of its own. *Lands in:* `scripts/deps.mjs`,
  which reads Electron's own latest release against the pin, and `.github/workflows/electron.yml`,
  the monthly run that turns a pin older than that feed into a red build - Phase 13.
- **The log tail renders what the services print.** *Cost:* a service may print an API key,
  a password or an indexer URL, and the tail would put it in the window. *Rule:* keys and
  password fields are redacted before display, and the tail reads a file rather than
  becoming a second log sink. *Lands in:* the log step.
- **An upstream .NET band this tree does not ship.** *Cost:* the watcher publishes a build
  whose services cannot start on a machine without that band. *Rule:* a band the runtime
  step cannot account for fails the release job instead of shipping. *Lands in:* the
  release workflow.
- **Open: code signing for the first release.** *Cost:* SmartScreen warns on first run, which is the
  worst moment for a warning, and the warning is what a person sees before anything works. *Default
  until decided:* publish the first release unsigned and say so in its notes, because a certificate is
  a purchase rather than a step. *Lands in:* this section until a decision moves it, and the first
  release that carries one.

## Roadmap

The phases are a dependency order, not a priority list: a phase's gate passes before the
next phase's first step starts. The one exception is the watcher, which needs only the
first phase's pin and the fifth phase's command, so it can run while the middle is worked.

### Phase 1: Foundation and the upstream pin

The pin, the downloader that refuses bad bytes, the runtime band read from the artefact,
the vendor layout, and the license the redistribution requires.

- upstream.json pins the three Windows assets with version, digest and source commit
  - a recorded release payload keeps the parser honest without a network call in the suite
- A download whose digest disagrees with the pin is refused before it reaches vendor
- Each service's runtimeconfig names the .NET band it needs, so a band is bundled not guessed
- The pinned zips extract into vendor in the layout the supervisor reads
- The repository is GPL-3.0 in LICENSE and package.json, and CI runs the suite on every push

Out of scope: spawning a service, any HTTP call, and the window. The recorded payload is
the only release JSON this phase reads, and `vendor/` is the only thing it writes that git
ignores.

### Phase 2: One service, owned

One real service, started and stopped by us, on a port we chose, with a data directory we
own, answering a health check we did not invent.

- The supervisor starts Radarr from vendor against a private data directory and waits for ping
- config.xml is seeded with a loopback bind, an allocated port and a generated API key
- A port another process owns is skipped, and an existing install is attached to not fought
- Stopping a service takes its children with it, and a crash becomes a status line
- system status is read for version and health, so the shell never states a version it guessed
- The supervisor is proven against a fake service binary, with no network and no window

Out of scope: the window, provisioning, and the other two services' own behavior. Radarr
proves the supervisor, and the two that follow are configuration once it is proven.

### Phase 3: The window

The shell itself: one window, a tab per service, a status bar that tells the truth, and a
lifecycle that leaves nothing running behind it.

- Electron is the one new stack, pinned, and a fresh clone installs it with one command
- An Electron window carries one tab per service, each a WebContentsView on its loopback URL
- The shell is hardened: context isolation on, no node in remote content, loopback navigation
- The status bar shows three health dots and the three versions the services report
- Each tab carries a log tail and a restart that leaves the other two running
- Single-instance lock, tray, start at login, and a quit that stops every child
- First run is a wizard: media root, download client, then provisioning

Out of scope: provisioning itself, packaging, and the updater. Our chrome gets no design
system: a tab that shows the service's own page correctly is the whole goal of the phase.

### Phase 4: Wiring the three together

The reason this is one product and not three installers: a person adds an indexer once,
points at a download client once, and the three agree with each other.

- Radarr and Sonarr are provisioned as Prowlarr apps with fullSync, so an indexer is added once
- Root folders and a default quality profile exist in Radarr and Sonarr
- Radarr and Sonarr are pointed at the download client the wizard configured
- A wiring screen reads all three configurations back, which is the proof the chain is real

Out of scope: settings screens of our own beyond the wizard's three answers, and any retry
beyond running the wiring again. A half-built chain is reported by the readback, not hidden
by a retry loop.

### Phase 5: Package and self-update

The tree a user downloads, the gate that decides it may be downloaded, and the updater
that replaces it next time.

- The packaged tree holds the shell, vendor, the named runtime, three licenses and notices
- One command produces the NSIS installer and the portable zip from the same tree, through one
  exact-pinned build tool that is a devDependency and never ships
- The packaged app passes selftest: three services, versions equal to the pin, no window
- The installed app checks its own latest release and restarts into it

Out of scope: code signing, delta patches, an updater for the portable zip, and any
installer telemetry. The portable zip says it cannot update itself, and that is the answer
rather than a gap.

### Phase 6: The upstream watcher

The part that makes the promise true: nobody watches the three repositories by hand, and a
release happens while nobody is looking.

- The watcher compares the three release feeds to the pin and exits 3 when nothing moved
- A six-hour schedule runs the watcher and starts the release job only when it moved
- The release job builds, smoke-tests, commits the pin and bumps the version before publishing
- The release notes name the three versions and the source commit behind each
- A local dry run prints the artefact names and publishes nothing

Out of scope: shipping a feature of our own down this path - a minor bump is a person's
call - and watching anything but the three release feeds.

### Phase 7: Hardening and docs

What a driver for other people needs that a driver for one person does not.

- A security pass: no credential in a tracked file, loopback only, no remote content in our chrome
- A service that dies restarts with backoff and says so instead of leaving a white tab
- README is the tour, THIRD-PARTY-NOTICES names sources and commits, and the notices are exact
- A hand-pin procedure: move one app to a chosen version and prove the build

Out of scope: any new capability. This phase hardens and documents what exists, and a
finding that needs a feature becomes a step in the phase that owns it.

### Phase 8: What never landed

Three steps of the window phase were recorded done and their commits never reached the main
branch: the log tail and its redaction, the lifecycle, and the first-run wizard. The fold
counts a step's `done` and reads no delivery, so the boxes stayed ticked while the files were
absent from the tree. This phase is those modules landed with the tests that prove them.

- The log tail keeps the last lines of a service's log, and the supervisor redacts a line before it enters the tail it returns
- The lifecycle decisions land: a second launch raises the first window, closing hides to the tray, and Quit stops every child
- The first-run wizard asks three questions, refuses a media root that is not a directory, and ends in a provisioning plan
- The roadmap names this phase, so a reader is not sent looking for a file this tree had not got

Out of scope: any new capability, or a caller invented for a recovered module. Each module lands
with its own tests and the interface it was written against; wiring the wizard to the services it
provisions belongs to the phase that composes the shell.

### Phase 9: The shell that never composed

Every module the window needs is in the tree and proved on its own, and the main process calls none
of them. This phase is the composition, and it is the one the eighth phase's out-of-scope line handed
to "the phase that composes the shell".

- The main process starts the three services from vendor, and the quit path stops what it started
- The window opens on its own page - the strip naming Skipparr and then each service - with the
  service views under the strip and the bar beneath them
- The status bar's three slots carry reports read from the services, and a silent one reads unknown
- About reports the memory it measured, and a tab carries its own log tail and a restart of that
  service alone

Out of scope: the first run. The wizard's answers, the provisioning calls and the readback screen that
proves the chain are the next phase's steps; this one ends when the window shows three running
services honestly, and a panel that has nothing to show says so.

### Phase 10: The first run that never asked

Every module a first run needs is in the tree and proved on its own - the wizard's state machine and its
form, the provisioning calls, the readback - and nothing calls them. A person who installs Skipparr gets
three services with no root folder, no quality profile and no download client, and a page that shows About.
This phase is the questions, the calls they become, and the screen that says what landed.

- A first launch asks for a media root and a download client, and a launch already answered asks nothing
- An answer the state machine refuses is shown to the person, and no fact is written for it
- The plan is executed against the three services the launch started, on the ports it allocated
- The readback screen draws each promised piece, and a missing one is outstanding with its reason

Out of scope: the update row, indexer accounts, any settings screen of our own beyond the wizard's answers,
and a retry beyond running the wiring again. A half-built chain is reported by the readback, not hidden by a
retry loop.

### Phase 11: The update that never checked

`app/updater.mjs` answers whether this build is behind the feed, the suite proves every answer it can give,
and no file in the app imports it: the About panel's Updates row therefore ships painting `unknown` for the
life of every install, and a person is told nothing about a newer release. This phase is the handover, the
one read per launch it needs, and the register that still called settled decisions open.

- A feed that cannot be read is an answer with its reason, not a throw the window has to catch
- The window reads the feed once per launch, decides a portable build before asking, and carries the answer on the panel's own message
- About states what the feed said - available, current, cannot, or unreadable with its reason - and offers no control
- The register settles the per-user install, a self-updating service and an unreachable client, each with the line of code that decided it

Out of scope: downloading or running an installer, a restart into a newer release, delta updates, and any
check while a service tab covers our page. A newer release is reported; replacing this build is the
installer's job, and the portable zip says it cannot do that at all.

### Phase 12: The release that never shipped

Nine phases are in the tree, the pin is current, and no Skipparr has ever been released: the pipeline
answers "nothing moved" and stops before a version is bumped, `package.json` still says 0.0.0, and no tag
exists. This phase is the gate run on the tree that would ship, the path a pin that has not moved still
takes to a published asset, and the notes the signing decision already defaulted to.

- The selftest passes on a tree assembled from the pin: three services, versions equal the pin, no window
- A first release keeps the pin and takes a version a person names, and a tag that already exists is refused
- The notes name the three versions and the source commit behind each, and say the build is unsigned
- README and this document say how the first release is cut, and the published count matches the fold

Out of scope: buying the certificate the register still holds open, delta updates, an updater for the
portable zip, and any installer run from our chrome. The publish is the owner's dispatch - this phase ends
at a green gate and the one command a person runs.

### Phase 13: The browser that never aged

The register says the Electron pin is bumped on a monthly cadence whether or not an upstream moved, and
names the release workflow as where that lands. It does not:
`.github/workflows/release.yml` has two jobs, `watch` and `release`, and both read the three service
feeds, so a month in which Radarr, Sonarr and Prowlarr all stand still is a month this repository ships
a pinned Chromium with nothing watching it. `test/electron.test.js` proves the pin is exact and says
nothing about whether it is current - measured while this phase was carved, Electron's own latest
release is `v45.8.2` and `package.json` pins `45.8.0`. This phase is the read that answers that
question and the schedule that asks it when no upstream moved.

- Electron's own latest release is read against the pin, and a pin behind it is a red run naming both
- A month with no upstream movement still asks the question, on a schedule of its own
- The plan stops listing a renderer pane the tree has not got, and the register's row names this phase

Out of scope: swapping the Chromium without a person. A bump is a commit that clears the same selftest
as any other release, and a published remote-code-execution CVE stays a release of its own. This phase
makes the gap loud; taking the bump is the day's own commit.

### Phase 14: The build that never said why

The pipeline exists to publish a release hours after an upstream moves, and the first time it got as
far as the builder it went red without a word. The scheduled run of 2026-12-21 fetched, verified,
extracted and assembled all three archives, passed the selftest on the tree it had made, and then
stopped on `refused: release stopped (electron-builder exited 1)` - the builder's own output went into
a stream `scripts/package.mjs` had set to `ignore`, and the stage that threw was renamed after the run.
No Skipparr has ever been published, so nothing here has been proved past the point where it failed.
This phase is the sentence the next red will carry, and the build that stops reaching for what the
checkout already has.

- A builder that exits non-zero is refused with the line it printed, whichever stream it printed on
- The run names the stage that refused, and the pin and the version are still put back on a refusal
- The builder packs the electron the checkout installed, rebuilds nothing, and hands the run its whole
  log when it stops, and the suite reads that configuration instead of a review trusting it
- The builder is told not to publish, because this repository's one publisher is the release job's
  `gh release create`
- A movement the watcher reports publishes a release whose notes name the three pinned versions

Out of scope: a cause this tree has not seen. Keeping the builder's output is what makes the next red
name its own reason, and a refusal that turns out to be the machine rather than the tree becomes a step
of its own once the run says which it was. Signing stays the open item this document already carries,
and a version a person names is still the `--first` dispatch, never a walk.

### Phase 15: The application nobody started

Every gate this pipeline has run starts the three binaries out of an assembled folder. The release job's
`selftest` stage imports `app/services/*` and spawns `vendor/<service>/<Service>.exe` itself, while this
document has said since Phase 5 that a release's gate is the packaged application's `--selftest` - and
nothing in `app/` reads an argument at all. `v0.0.1` was published from a green run on that weaker gate,
so the executable a person downloads has never been started by anything here: the resources vendor
tree, the asar renderer, the preload and the privileged scheme are first exercised on a user's machine.
The tray has the same shape of gap, because the way back from a closed window is built from an empty
image. This phase is the mode the document already names, the gate moved onto the executable the build
produced, and the icon that makes a hidden window findable.

- The application answers `--selftest`, prints a row per service, and exits 0 only when every version equals its manifest
- That path opens no window, creates no tray, writes no state and claims no single-instance lock
- The release starts the executable the builder produced, and a refusal there leaves the pin and the version as found
- The tray is created from an image this tree ships

Out of scope: installing the artefact and launching the installed copy - proving the unpacked executable
is what this document calls the gate, and an end-to-end install is a slice of its own. A gate that runs
on a machine with no desktop session, and any change to what the three services do once they are up.

## Open items

- RR-01 goals lack per-goal proofs - opens when each goal names a command or dated run that passes at the release commit
- RR-02 end-to-end install slice is uncarved - opens when a phase owns the install slice
- RR-03 no CHANGELOG entry for the release - opens when CHANGELOG carries 0.0.1
- RR-07 v0.0.1 artifact was never gated by packaged --selftest - opens when a release is cut through the packaged executable gate
- RR-09 no by-hand install/first-run/uninstall proof - opens when a dated manual run on a clean Windows machine is recorded
- RR-10 no upgrade proof and no release rollback/withdraw path - opens when an upgrade run and rollback procedure are recorded
- RR-14 SECURITY.md names no private reporting route - opens when SECURITY.md gives a concrete private address or channel
- RR-16 no privacy policy/terms or user-facing telemetry statement - opens when docs state what leaves the machine and the telemetry answer
- RR-18 README has no troubleshooting section - opens when README carries troubleshooting steps
- RR-19 no user docs, FAQ or usage reference beyond README - opens when a user guide or FAQ exists
- RR-24 no multi-size .ico and no win.icon in builder config - opens when the build ships an app icon
- RR-25 branding images are untracked and non-transparent - opens when a transparent PNG or SVG logo and sources are committed under docs/branding/
- RR-26 no screenshots of the real UI - opens when current screenshots are committed
- RR-30 release publishes no checksums - opens when release assets include a checksum file or list
- RR-32 no backup/restore instructions and no crash reporting path or stated none - opens when user docs cover both
- RR-11 silent/unattended install flags undocumented - opens when NSIS flags are documented for users
- RR-23 no support or feedback channel named - opens when README names one
- RR-27 no wordmark, colour palette or favicon - opens when branding defines them
- RR-28 no social preview/OG image or product page - opens when both exist
- RR-29 About omits licence and no demo or announcement draft exists - opens when About shows the licence and demo/announcement are drafted
- RR-33 no announcement plan or named first-days support coverage - opens when an announcement plan names coverage

