# Launch plan: Skipparr 0.2.1

Draft. Audience and date are the owner's to set - the ask `R-20261231-06` is open - and every field
that is not the repository's to know says so rather than guessing. The publish itself is a separate
owner ruling; this page is what happens after it.

## Audience

owner to set

What the tree supports: a person on Windows 10 22H2 or Windows 11 x64 who already runs
a download client and a media root, and who would otherwise install Radarr, Sonarr and Prowlarr
separately and wire them by hand (`PLAN.md` User; `docs/plan.md` "What a person needs before
installing it"). The communities that person reads are the Radarr, Sonarr and Prowlarr subreddits and
their project discussions; naming which of them this announcement goes to is the owner's call.

## Channel

1. The GitHub release page for `v0.2.1`, written by `scripts/release.mjs` from the pin - its notes
   list each bundled program, its version, its source commit and its licence, and say the build is
   unsigned.
2. `README.md`, which the release page links and which carries the install path and the
   troubleshooting pointer.
3. The community post, once the owner names the community. It is a link to the release page, not a
   copy of it, so the notes have one home.

## Date

owner to set

`package.json` says `0.2.0` and `docs/releases.json` records `v0.1.1` as the newest
published release (2026-12-31), and the tag `v0.2.1` is the one the release run cuts from this tree,
so the date cannot be earlier than the day `gh release view v0.2.1` answers.

## Assets

- `docs/branding/social-card.png` (1200x630) - the social preview, uploaded in Settings by the owner.
- `docs/branding/logo.svg`, `docs/branding/mark.svg` - the mark in the README and the release page.
- `docs/screenshots/desktop.png` and `mobile.png` - committed 2026-12-23 and still showing 0.0.1;
  they are replaced by their own step before they are linked, and they are not linked today.
- The release artifacts themselves: `Skipparr-0.2.1-win-x64.exe`, the portable zip and `latest.yml`.

## Success measure

Downloads of the installer and stars on the repository, seven days after the announcement. Both are
`gh` reads rather than a dashboard:

```powershell
gh release view v0.2.1 --json assets --jq '.assets[] | select(.name | endswith(".exe")) | .downloadCount'
gh repo view seven-lynx/Skipparr --json stargazerCount --jq .stargazerCount
```

The target numbers are the owner's to set with the date. The reading is the same two commands on day
seven; a number that was not read with them is not a measurement.

## Rollback

Delete the release with `gh release delete v0.2.1 --yes` and say why on the page that announced it.
Deleting the release leaves the tag; `gh release delete --cleanup-tag` removes both, and that is the
form to use when the build itself is wrong rather than its notes. Nothing already installed breaks:
the update check reads `latest.yml` from the newest release, so once `v0.2.1` is gone the newest
release is `v0.1.1` again, and an installed build stays as it is until a newer release appears. A
person who already has the build keeps it, which is why the rollback is a decision about who
downloads next, not about who runs now.
