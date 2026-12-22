# Changelog

Notable changes to Skipparr, newest first.

## [Unreleased]

### Changed

- **Windows installers are unsigned.** The SignPath Foundation application was rejected on
  2026-12-22, so no SignPath certificate or signing job is used. `README.md` and
  `docs/user-guide.md` now state that Windows installers are unsigned and SmartScreen may
  show **More info** and **Run anyway**. Proved by `npm test`.
