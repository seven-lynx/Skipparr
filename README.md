# Skipparr

Skipparr is a Windows desktop application that bundles three server applications - Radarr, Sonarr and Prowlarr - into one product with one window and a tab per service, and that rebuilds and republishes itself whenever any of the three upstreams publishes a new version. The services are shipped unmodified. Skipparr is the supervisor, the window, and the wiring between them.

## Status

![progress](docs/badges/progress.svg)

The count is rendered from `docs/platforms.json` and folded from the plan's segment pages; CI refuses a stale image. The plan and the record are local to this clone and never committed; the record opens with `node rundown.mjs brief`, which reads the show in `.rundown/`.

## What a person needs

- Windows 10 22H2 or Windows 11, x64. Nothing else: no .NET install to find, no Node on the PATH, no console.
- A download client they already run - qBittorrent, SABnzbd, NZBGet, Transmission or Deluge - reachable from this machine, with its URL, port and credentials to hand. Skipparr configures that client once; it never installs or manages one.
- A media root on a local or network drive, or the appetite to pick one on the first run.
- Optionally, indexer accounts. Without them Radarr and Sonarr run and find nothing, which is a state the status bar names rather than hides.

The latest tagged release publishes the NSIS installer and the portable zip, which is the install path - see the [releases page](https://github.com/seven-lynx/skipparr/releases). To build from a clone, use the commands below. Windows installers are unsigned: no certificate or signing job is used, and Skipparr ships that way until the repository has enough GitHub stars for a SignPath approval (owner ruling, 2026-12-31). SmartScreen may show a warning; choose **More info**, then **Run anyway**.

## Working on it

Node 22 or newer (`package.json` asks for `>=22`), then:

```powershell
npm ci                    # electron and electron-builder, the only dependencies, and neither ships
node scripts/fetch.mjs    # download the three pinned assets into vendor/, verifying each digest
npm start                 # the shell, a tab per service
npm test                  # the suite: node:test, no network, no real service, no window
```

`vendor/` is gitignored and rebuilt from the pin. `upstream.json` is the only place a version lives - the release, the Windows archive, its sha256 and the upstream commit it was built from, per service - and a download whose bytes disagree with it is refused before it reaches the tree.

`node scripts/release.mjs --dry-run` walks the release pipeline and prints what a release would download, build and publish. `--publish` is what `.github/workflows/release.yml` runs when a feed moved, in that same order.

The one release a movement cannot start is the first, because the pin is current and nothing was ever published. It is dispatched with the version it publishes at: `gh workflow run release.yml -f version=0.1.0`, or `node scripts/release.mjs --publish --first 0.1.0` on a checkout that holds `GH_TOKEN`. The version must be newer than `package.json`'s, and a tag the remote already carries is refused before anything is downloaded.

Moving one app to a version the watcher has not reached - or proving a pin by hand when the schedule cannot run - is `docs/hand-pin.md`: the four facts read off the release, the one entry edited in `upstream.json`, and the suite and the selftest that prove the build.

The user guide is `docs/user-guide.md`: install, first run, the command reference, troubleshooting and the proof appendix. The privacy policy is `docs/PRIVACY.md`.

## Troubleshooting

Something not working? [The troubleshooting section of the user guide](docs/user-guide.md#9-errors-and-troubleshooting) lists the refusals Skipparr, the installer and the bundled services print, what each one means and what to do about it. If your problem is not there, the guide's [upgrading, rolling back and backup section](docs/user-guide.md#12-upgrading-and-rolling-back) says what an install replaces and what it leaves alone.

The launch plan for the next release - audience, channel, date, assets, the measure and the rollback - is docs/launch.md.

## Support

Questions, bug reports and feature requests: open an issue at
https://github.com/seven-lynx/skipparr/issues. Security findings go through the private
route in `SECURITY.md`; do not open a public issue for them.

## Licensing

Skipparr is GPL-3.0: `LICENSE` carries the text and `package.json` says `GPL-3.0-only`. It redistributes three GPL-3.0 programs unmodified, so every release carries each program's own licence file and `THIRD-PARTY-NOTICES.md` names each program's repository, the exact source commit and its licence. That commit is also the answer to the source offer: the corresponding source of each bundled program is the commit its release was built from.

The notices are rendered from the pin rather than typed by hand. `node scripts/notices.mjs` writes the file and `node scripts/notices.mjs --check` exits non-zero when it disagrees with `upstream.json`; the suite makes the same comparison, so a republish that forgets the file is red before it is published.

Skipparr is not affiliated with, endorsed by, or supported by the Radarr, Sonarr or Prowlarr projects.
