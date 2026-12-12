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

## Goals

- One installer, one window, one tray icon and one updater, for the three applications a
  person would otherwise install and maintain separately.
- Every feature each service already has, because a tab shows that service and not a
  reimplementation of it.
- The three wired to each other on first run: Prowlarr pushes indexers into Radarr and
  Sonarr, and both point at one download client the user already runs.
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
- Multi-user hosting, remote access, or any bind address other than loopback.
- Code signing for the first release. Recorded as an open item, not silently skipped.
- Linux and macOS. The Windows x64 build is the product.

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
  and the updater.
- `app/services/layout.mjs`: data directories, port allocation and `config.xml` seeding.
  Takes the app data directory as an argument.
- `app/services/supervisor.mjs`: spawn, health, stop, and restart with backoff. Takes the
  spawn function and a clock as arguments.
- `app/services/wiring.mjs`: the HTTP calls that provision Prowlarr apps, root folders, a
  quality profile and the download client.
- `app/renderer/`: our own chrome only - tab strip, status bar, wizard, settings. Plain
  HTML, CSS and JavaScript, no framework.
- `scripts/`: the pipeline - `upstream.mjs`, `fetch.mjs`, `runtime.mjs`, `package.mjs`,
  `selftest.mjs`. Node, no dependencies.
- `vendor/`: extracted upstream binaries. Gitignored, rebuilt from the pin, never
  committed.

Every module takes its collaborators as arguments, the way rundown takes git and run, so
the suite never launches a service, opens a window, or touches the network.

Each service runs as its own process on its own loopback port, with its own data
directory, and is stopped when Skipparr exits. A tab is a view onto that process, created
the first time the tab is activated, so an unused tab costs nothing.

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

A digest that does not match is a refusal, not a warning. Which of the three need a
bundled .NET runtime is read from each asset's own `runtimeconfig.json` and never assumed
or hardcoded, so the next upstream .NET bump is a build that follows the data rather than
a build that breaks silently.

## The release pipeline

One workflow, two jobs, on a schedule and on demand.

- The watcher asks each repository for its latest release, compares it to the pin, and
  exits `3` when nothing moved. Nothing moved is a green run with no output and no commit.
- When something moved, the release job downloads the three assets, verifies each digest,
  extracts them, reads the runtime band, packages the tree, and then runs the gate.
- The gate is `--selftest`: the packaged application starts all three services headless,
  reads each one's version, compares it to the pin, and exits `0` without opening a window.
  A build whose services do not start is never published, and the gate has been seen to
  fail before it was trusted.
- Only then does the job commit the new pin, bump Skipparr's version, and create the
  release at that commit, so a tag never points at a tree that disagrees with its own
  asset.
- Release notes name the three versions and the upstream commit behind each, which is also
  how the source offer required by the licence is answered.

The installed build updates itself from the same feed. The portable zip cannot replace its
own files while running, and its About tab says so rather than pretending.

## Licensing and attribution

Radarr, Sonarr and Prowlarr are each GPL-3.0. Skipparr redistributes their binaries, so:

- Skipparr is GPL-3.0, and the repository says so in `LICENSE` and in `package.json`.
- Every release carries each upstream's own licence file, unmodified, plus a notices file
  naming the repository, the exact commit and the licence of each bundled program.
- No upstream binary is patched. What we ship is what they published.
- The source offer is answered by the commit named in the release notes: the corresponding
  source of each bundled program is the tag it was built from.
- The name carries the `-arr` convention of that family, and the README, the notices file
  and the installer's first screen each say plainly that Skipparr is not affiliated with,
  endorsed by, or supported by the Radarr, Sonarr or Prowlarr projects.

## Risks and open questions

- **Two of the three assets may be framework-dependent.** The pinned zips are read, not
  guessed at: the runtime band comes from their `runtimeconfig.json`. If a band is needed,
  it is bundled and shipped, because a user may have no .NET runtime at all.
- **An existing install.** A user may already run these services on the default ports. The
  answer is to detect it and attach to it where that is safe, or to move Skipparr's own
  ports, and never to fight it for a port or a database.
- **Unsigned installers.** SmartScreen will warn. Recorded, not hidden.
- **Memory.** Three services plus three Chromium views is a real resident cost. The About
  tab reports measured bytes rather than an estimate, and services can keep running when
  the window closes if the owner prefers that.
- **The interface is theirs.** An upstream redesign changes our tabs without warning, which
  is the cost of the choice above and is also why a tab is a view and not a port.

## Where the record lives

The plan is this document. The record is `node rundown.mjs brief`, and every verb reads the
show in `.rundown/`, which is local to the clone and is excluded from git by
`.git/info/exclude`. Nothing in `.rundown/`, `.clinerules/` or `.github/skills/` is ever
committed. A step page carries a title, what it owns, what done means and one `Verify:`
command; the fold over the log is the only thing that says whether a step is done.

## Roadmap

### Phase 1: Foundation and the upstream pin

The pin, the downloader that refuses bad bytes, the runtime band read from the artefact,
the vendor layout, and the licence the redistribution requires.

- upstream.json pins the three Windows assets with version, digest and source commit
  - a recorded release payload keeps the parser honest without a network call in the suite
- A download whose digest disagrees with the pin is refused before it reaches vendor
- Each service's runtimeconfig names the .NET band it needs, so a band is bundled not guessed
- The pinned zips extract into vendor in the layout the supervisor reads
- The repository is GPL-3.0 in LICENSE and package.json, and CI runs the suite on every push

### Phase 2: One service, owned

One real service, started and stopped by us, on a port we chose, with a data directory we
own, answering a health check we did not invent.

- The supervisor starts Radarr from vendor against a private data directory and waits for ping
- config.xml is seeded with a loopback bind, an allocated port and a generated API key
- A port another process owns is skipped, and an existing install is attached to not fought
- Stopping a service takes its children with it, and a crash becomes a status line
- system status is read for version and health, so the shell never states a version it guessed
- The supervisor is proven against a fake service binary, with no network and no window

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

### Phase 4: Wiring the three together

The reason this is one product and not three installers: a person adds an indexer once,
points at a download client once, and the three agree with each other.

- Radarr and Sonarr are provisioned as Prowlarr apps with fullSync, so an indexer is added once
- Root folders and a default quality profile exist in Radarr and Sonarr
- Radarr and Sonarr are pointed at the download client the wizard configured
- A wiring screen reads all three configurations back, which is the proof the chain is real

### Phase 5: Package and self-update

The tree a user downloads, the gate that decides it may be downloaded, and the updater
that replaces it next time.

- The packaged tree holds the shell, vendor, the named runtime, three licences and notices
- One command produces the NSIS installer and the portable zip from the same tree
- The packaged app passes selftest: three services, versions equal to the pin, no window
- The installed app checks its own latest release and restarts into it

### Phase 6: The upstream watcher

The part that makes the promise true: nobody watches the three repositories by hand, and a
release happens while nobody is looking.

- The watcher compares the three release feeds to the pin and exits 3 when nothing moved
- A six-hour schedule runs the watcher and starts the release job only when it moved
- The release job builds, smoke-tests, commits the pin and bumps the version before publishing
- The release notes name the three versions and the source commit behind each
- A local dry run prints the artefact names and publishes nothing

### Phase 7: Hardening and docs

What a driver for other people needs that a driver for one person does not.

- A security pass: no credential in a tracked file, loopback only, no remote content in our chrome
- A service that dies restarts with backoff and says so instead of leaving a white tab
- README is the tour, THIRD-PARTY-NOTICES names sources and commits, and the notices are exact
- A hand-pin procedure: move one app to a chosen version and prove the build




