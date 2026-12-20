# Skipparr

Skipparr is a Windows desktop application that bundles three server applications - Radarr, Sonarr and Prowlarr - into one product with one window and a tab per service, and that rebuilds and republishes itself whenever any of the three upstreams publishes a new version. The services are shipped unmodified. Skipparr is the supervisor, the window, and the wiring between them.

The plan is `docs/plan.md`. The record is `node rundown.mjs brief`, and every verb reads
the show in `.rundown/`, which is local to this clone and never committed.

## Status

![progress](docs/badges/progress.svg)

The count is rendered from `docs/platforms.json` and folded from the plan's segment pages; CI refuses a stale image.

## Releasing

`node scripts/release.mjs --dry-run` walks the pipeline and prints what a release would download,
build and publish. `--publish` is what `.github/workflows/release.yml` runs when a feed moved, and
`docs/plan.md` owns the order.
