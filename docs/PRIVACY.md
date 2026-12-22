# Privacy policy

Skipparr is a Windows desktop application that runs three bundled services - Radarr, Sonarr and
Prowlarr - on your own computer. It is not a hosted service. The Skipparr project has no account
system, no analytics, no telemetry and no server of its own.

## What is stored, and where

- Skipparr's own settings and state live in `%LOCALAPPDATA%\Skipparr`.
- The bundled Radarr, Sonarr and Prowlarr keep their databases and settings in their own
  `%APPDATA%` folders, as the unmodified upstream programs do.
- Download client addresses and credentials, API keys, indexer accounts and paths you enter are
  stored there and used only to reach the servers you configured.

Nothing is sent to the Skipparr project.

## Network connections

- **No telemetry, no tracking, no account.** Skipparr does not phone home.
- **Update check.** The About tab asks GitHub for `latest.yml` from this repository's latest
  release (one GET request to `github.com`) to report whether a newer version exists. It downloads
  and installs nothing by itself; a newer build is installed by running the installer from that
  release.
- **The services you configure.** Radarr, Sonarr and Prowlarr contact the download clients,
  indexers, metadata sources and update feeds configured in their own settings. Those programs are
  redistributed unmodified from their projects, and their own privacy behavior is theirs.
- **This application's downloads.** Links on the releases page open GitHub in your browser.

## Children's privacy

Skipparr is a desktop utility with no user accounts and does not knowingly collect data from
anyone.

## Changes and contact

This policy lives in the repository at `docs/PRIVACY.md`; changes appear in its git history. For
security reports see `SECURITY.md`; for anything else open an issue on the repository.
