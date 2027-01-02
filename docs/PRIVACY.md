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
- **Update check.** Skipparr asks GitHub for `latest.yml` from this repository's latest release (one
  GET request to `github.com`) when you press **Check for updates**, once at launch for the panel,
  and - only if you turned **install updates automatically** on - every 24 hours after. With that
  setting off, the only request is the one a launch makes for the panel.
- **Update download.** With **install updates automatically** on, a newer release's installer is
  fetched from that same release into `%LOCALAPPDATA%\skipparr-updater` and checked against the size
  and sha512 `latest.yml` publishes. It is not sent anywhere, it runs only on your machine, and a
  file that does not match those two facts is deleted. Nothing else is fetched, and no request
  carries anything about you: it is a plain GET of a public file.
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
