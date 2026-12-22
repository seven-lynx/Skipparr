# Moving a pin by hand

`upstream.json` is the only place an upstream version lives. The watcher moves it when a feed
moves - `node scripts/upstream.mjs --watch`, exit 0 naming what moved and 3 when nothing did - but
the watcher is not always the thing that decides. A version can be chosen before the feed offers
it, the schedule can be unable to run, or a republish can need a pin this repository has to carry
by hand. This is that procedure. It moves one app, it leaves the other two where they are, and it
ends with two commands that prove the build rather than a claim that it ought to work.

A hand pin is the pin and nothing else. The release pipeline still owns the
version bump, the tag and the published asset; a commit that carries this edit is a commit a
person made, not a release.

## What the procedure touches

- `upstream.json` - one app's five fields, and `generated`.
- `THIRD-PARTY-NOTICES.md` - re-rendered from the pin, never edited by hand.

Nothing else. The version is in the pin and nowhere else: `README.md` does not
carry one, and `package.json` carries Skipparr's own version, which is a different number and a
different decision.

## Before you start

- A checkout of this repository on Windows, with Node 22 (`package.json` asks for `>=22`).
- The release page of the version being pinned, or the archive already downloaded.
- For the last step, the network once: the three archives are about 300 MB together. The suite
  itself needs none.

## Step 1 - the four facts, read off the release

| Field | What it is | Where it comes from |
|---|---|---|
| `version` | four dotted numbers | the tag without its `v`: `v7.0.3.10919` is `7.0.3.10919` |
| `asset` | the Windows x64 `.zip` | the release's asset list, and it must name the version |
| `sha256` | 64 lowercase hex characters | the asset's own `digest` (`sha256:<hex>`), or the download hashed |
| `commit` | 40 lowercase hex characters | the release's `target_commitish` |

`repo` does not move with a version: it is the same upstream, so leave it as it is.

All three feeds also publish a macOS zip and a Windows x86 zip, so "the .zip with x64 in its name"
is two assets, not one. Take the one whose name carries `windows` (or `win-`) and `x64` and no
`installer` - `Radarr.master.7.0.3.10919.windows-core-x64.zip` - and read a release that offers two
candidates as a stop, not a coin toss.

The digest is the archive's bytes, and both routes to it lead to the same string. GitHub's API
carries it per asset as `digest: "sha256:<hex>"`, and a file already on disk is hashed in
PowerShell:

```powershell
Get-FileHash -Algorithm SHA256 .\Radarr.master.7.0.3.10919.windows-core-x64.zip
```

`Get-FileHash` prints uppercase and the pin takes lowercase, so lowercase it before it is written
down. A digest that differs in case is refused rather than folded, and a digest that differs in
value is refused before the archive reaches `vendor/` at all: the downloader compares the hash it
computed to the pin's and stops there.

The commit is the release's `target_commitish`, and it is also the answer to the source offer:
the corresponding source of each bundled program is the commit its release was built from. A
release whose commit cannot be read is a release this pin does not carry.

## Step 2 - write one entry

The pin holds the three apps under `apps`, and one entry looks like this. The numbers below are
the shape rather than a release: replace every one of them with the release's own, and keep
`repo`.

```json
{
  "radarr": {
    "repo": "Radarr/Radarr",
    "version": "7.0.3.10919",
    "asset": "Radarr.master.7.0.3.10919.windows-core-x64.zip",
    "sha256": "e5b0c1d2f3a4b5c6d7e8f90112233445566778899aabbccddeeff00122334455",
    "commit": "3a7f9c2e15b8d04a6c9e2f718a4b0d53e7c1f926"
  }
}
```

Replace that app's entry with it and set `generated` to today's date as `YYYY-MM-DD`. The asset
has to name the version: the pin refuses an entry whose `asset` and `version` disagree, because an
archive of the previous release under the new version's name is the wrong bytes under the right
label - worse than a refusal, because the digest would match the wrong file.

The other two entries are not touched. Their versions, assets, digests and commits stay exactly
as they were.

## Step 3 - prove the pin reads

```powershell
node scripts/upstream.mjs --check
```

It prints `ok - 3 pins, generated <date>` and exits 0, or it names the field that is short and
exits 1. Without `--check` the same command prints the whole pin, one app at a time, which is the
fastest way to read back what was written; each app's line names the `/api` prefix its current
service advertises.

## Step 4 - re-render the notices

`THIRD-PARTY-NOTICES.md` is rendered from the pin rather than typed, so the edit above made the
committed file stale by construction: it still names the version and commit that were replaced.
The suite compares the two byte for byte and goes red until they agree, and the command that
writes the answer is:

```powershell
node scripts/notices.mjs
node scripts/notices.mjs --check
```

The first rewrites the file from the pin and says `wrote` or `unchanged`; the second prints
`THIRD-PARTY-NOTICES.md is the pin's own rendering` and exits 0. Read the diff before it is
committed: a section naming a version nobody pinned is the one way this step goes wrong.

## Step 5 - prove the build

Two commands, in this order.

The suite first. It reads the pin, the notices and the tree's own claims, and it reaches no
network, starts no service and opens no window:

```powershell
npm test
```

Then the packaged tree. The selftest starts the three services from the packaged directory, asks
each one its version through its own API, and compares the answer to the pin. It reads
`build\Skipparr` by default, which is where the package step assembles the tree, so the run is:

```powershell
node scripts/fetch.mjs
node scripts/package.mjs
node scripts/selftest.mjs
```

`fetch` downloads the three pinned archives into `vendor/` and refuses any bytes that disagree
with the pin; `package` assembles `build\Skipparr` from them, its licences and the notices; the
selftest's last line is:

```text
selftest ok - 3 services, versions equal the pin
```

A build of the installer proves the same thing through the application itself, which is the gate
the release job runs: `node scripts/package.mjs --artifacts` leaves the unpacked application under
`build\artifacts\win-unpacked\`, and

```powershell
build\artifacts\win-unpacked\Skipparr.exe --selftest
```

starts the three services out of that build's own `resources\` tree and prints the same three rows
and the same last line. That is the run that proves what a person downloads, because it is that
executable: the asar, the preload and the vendor tree it finds by itself.

Any other exit is a build that is not proven. A row that answers a version other than the pin's
is the failure this procedure exists to catch: it means the archive is not the version that was
pinned, or the service updated itself out from under the pin.

## When it refuses

| What it says | What it means |
|---|---|
| `radarr: sha256 … does not match the pin's …` | the download is not the pinned bytes - a redirect, a partial file, or the wrong asset. Re-read the digest from the release. |
| `radarr: asset does not name version …` | the asset and the version were taken from two different releases. |
| `release is a prerelease, and a pin only carries a stable release` | the feed answered a prerelease. Wait for a stable release; no pin is written. |
| `digest is missing, so the asset was never hashed` | the asset carries no `sha256:<hex>` digest. Pick a release whose asset names one, or hash the downloaded bytes. |
| `THIRD-PARTY-NOTICES.md disagrees with the pin from line N` | the notices were not re-rendered after the edit. |
| a selftest row that `does not match the pin's` | the running service reports a version the pin does not carry. |

## Rollback

Both files are tracked, so the edit is one checkout away:

```powershell
git checkout -- upstream.json THIRD-PARTY-NOTICES.md
node scripts/notices.mjs --check
```

## What this is not

- **Not a release.** The release pipeline owns it: it reads the pin, builds, runs the
  selftest, commits the pin, bumps Skipparr's version and tags the result. A hand pin stops at a
  pin a person has proved.
- **Not a second copy of the version.** If a number has to change anywhere but the pin, the pin
  is wrong, not the file beside it.
- **Not a `vendor/` commit.** `vendor/` is built from the pin and gitignored; the pin is the
  thing that travels.

