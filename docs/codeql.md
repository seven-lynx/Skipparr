# Code scanning: the first analysis, and what each alert means

CodeQL 2.27.7, `security-extended`, the first run on `main` after `.github/workflows/codeql.yml`
landed. Thirteen alerts. Four are in code this repository owns and are fixed here; the rest are the
same check-then-use shape in a script that runs as the person on their own machine, and this page is
where each verdict is written down so a dismissal is a sentence a reader can disagree with.

Nothing here dismisses an alert in GitHub. A row that says `dismiss` carries the reason code the
owner approves, and the alert is closed by a person, not by a commit.

## The four the branch fixed

| # | rule | where | verdict | what it was |
|---|---|---|---|---|
| 12 | `js/regex/missing-regexp-anchor` | `test/docs.test.js:41` | fixed | the releases-page pattern matched any host that carried the path as a substring |
| 13 | `js/regex/missing-regexp-anchor` | `test/docs.test.js:42` | fixed | the issues-page pattern, the same |
| 1 | `js/bad-tag-filter` | `test/wiring-readback.test.js:344` | fixed | the tag filter read `<script>` and not `<SCRIPT>`, and `escapeText` preserves case |
| 2 | `js/file-access-to-http` | `app/services/flaresolverr.mjs:336` | fixed | the release URL was built from the pin's `asset` without refusing a separator in it |
| 15 | `js/regex/missing-regexp-anchor` | `test/codeql.test.js:147` | fixed | a guard for alerts 12 and 13 spelled the URL as a literal, so the check carried the defect it forbids |
| 16 | `js/double-escaping` | `test/codeql.test.js:160` | fixed | the guard that replaced 15 built its pattern with `replace(..., '\\$&')` on an already-escaped string |
| 17 | `js/incomplete-sanitization` | `test/codeql.test.js:148` | fixed | the same guard escaped `/` and `.` but not `\\`, so the replacement was not a complete escape |

`fixed` here means a commit changed the code, not that a scanner agreed. For that, the number the
next analysis of `main` reports is the only evidence, and it is in "What the merge proved" below.
After 23-codeql-ledger-miss, alerts 12, 13 and 1 (as 14) are fixed again; whether that analysis
agrees is the same open question, and the answer goes here when the run lands, not before.

Alerts 12 and 13 were real: a README whose links rode on `https://attacker.example/?to=...releases`
passed a test that claimed the install path links the releases page. It now anchors at the scheme and
the end of the line, and a look-alike host fails it.

Alert 1 was real in the narrow sense that matters: `escapeText` maps `& < > "` and leaves the case
alone, so the string a renderer would leak is spelled as the service sent it, and a filter for one
spelling misses the other. It reads `<\/?script\b` and `<\/?img\b` with `i` now.

Alert 2 was not exploitable as filed: `assetUrl` spells `https://github.com/` as a literal, so the
file could not choose the host. It could still move the path it asked for - `../evil.zip`, a space, an
encoded scheme - and a pin is a file a person edits, so `validatePin` now refuses an `asset` that is
not a plain file name, and `assetUrl` parses its own result back and refuses an origin that is not
`https://github.com`. Same URL for the same pin; nothing about a release changed.

## What the merge proved

After #54 merged, the analysis of `main` at `abc8a05` (run 52864660244, success) printed
`gh api repos/seven-lynx/Skipparr/code-scanning/alerts?state=open --jq length` as **12**. Only one of
the four rows above held: alert 2 is gone, and its sibling `js/file-system-race` at the same
function moved with the line it sits on (alert 4, now `app/services/flaresolverr.mjs:186`), which is
the same finding and not a new one.

Alerts 12 and 13 came back because the old unanchored patterns were left in `test/docs.test.js` as a
red-first witness. Alert 1 came back as alert 14 for the same reason: `<script>` without `i` is the
defect, and keeping it as "the spelling the old assertions carried" shipped a second copy of it.
That is the mistake this page records instead of making: a witness that carries the defect is the
defect, and the red-first proof belongs in the message, never in a second pattern.

After #55 merged (`c2a59df`, run 52865420207, success) the same command printed **10**: alerts 12,
13 and 14 gone, and alert **15** filed - the guard that keeps them gone spelled the URL as a string
literal, and a scanner reads that as the pattern it forbids. After #56 merged (`243fc41`, run
52865990294, success) the command printed **11**: 15 closed, and **16** (`js/double-escaping`) and
**17** (`js/incomplete-sanitization`) opened on the replacement that replaced it. Three files on one
test is the answer: a guard has no business composing escaped text by hand, and
`25-codeql-guard-escapes` builds the escaped spelling by splitting instead. After #57 merged
(`08814e1`, run 52866501635, success) the command printed **9**, and what is left is the nine rows
below and nothing else: eight `js/file-system-race` findings and the loopback status read. They wait
for the owner's dismissal decision, not for a fix.

## The eight that are check-then-use in a script the person runs

`js/file-system-race` fires on `stat`/`exists`-then-`open`/`write` wherever the two are separate
calls. Fixing it means one call that checks and uses at once - `O_EXCL`, a file handle carried from
the stat to the read, or `rename` over a temporary. Every site below is a script the owner runs in
their own checkout, over files the owner put there, and the fix that would satisfy the checker would
rewrite the release pipeline's restore path. So the verdict is `dismiss` where the race cannot move a
decision a person relies on, and the reason is written out rather than waved at.

| # | rule | where | verdict | reason |
|---|---|---|---|---|
| 3 | `js/file-access-to-http` | `app/services/status.mjs:49` | dismiss - `false positive` | the URL is built from `baseUrl(port)` (loopback, a port this process allocated) and the service's own `ApiKey` read from its `config.xml`; the file data is a credential sent to the service that wrote it, never a destination |
| 4 | `js/file-system-race` | `app/services/flaresolverr.mjs:160` | dismiss - `false positive` | `statSync` sizes our own scratch download and `openSync` reads it back after `sha256File` agreed with the pin; a concurrent writer in a directory this process just created is the threat model of a hostile local account, which already owns the binary this installs |
| 5 | `js/file-system-race` | `scripts/notices.mjs:77` | dismiss - `won't fix` | the `existsSync` read only decides whether the command reports `write` or `update`; it rewrites the file in full either way, so a file that changed between the two calls costs a printed word, not a wrong file |
| 6 | `js/file-system-race` | `scripts/badges.mjs:275` | dismiss - `won't fix` | the `readFileSync` only classifies the write as `write` or `update` in the console line; the bytes written are the renderer's, not the file's |
| 7 | `js/file-system-race` | `scripts/fetch.mjs:233` | dismiss - `false positive` | `statSync` sizes the archive this function just downloaded and `openSync` reads the same path in the same function; the digest the caller checks afterwards is what decides the bytes are ours, not the size |
| 8 | `js/file-system-race` | `scripts/release.mjs:324` | dismiss - `won't fix` | the `existsSync(changelogFile)` in `release.mjs:246` decided whether a backup was taken; the write is of computed text, and a changelog that appeared mid-run would have been absent at 246 too - a release runs alone on the owner's machine by design |
| 9 | `js/file-system-race` | `scripts/release.mjs:329-333` | dismiss - `won't fix` | the same `changelogBefore === null` guard, read once at 246; the value is held in a `const`, so this is the checker reading through the guard, not a second decision |
| 10 | `js/file-system-race` | `scripts/release.mjs:339` | dismiss - `won't fix` | the restore path on failure writes back the `changelogBefore` bytes taken at 246; that is precisely the point of a restore - the bytes a concurrent edit would have wanted are not the ones this run must put back |
| 11 | `js/file-system-race` | `scripts/release.mjs:341` | dismiss - `won't fix` | the same restore, for `THIRD-PARTY-NOTICES.md`; `pinBefore` and `shellBefore` are read the same way and are not alerted, which is the checker's shape rather than a difference in the code |

The `release.mjs` rows are the ones to weigh before dismissing. They are real TOCTOU in the literal
sense and they are not a vulnerability here: the script runs as the owner, in the owner's checkout,
with no service and no other writer, and its restore path is exactly the code that has to put the
bytes it saw back. Making each write atomic would not change a decision; it would change a restore.

## What is open after this

`scripts/fetch.mjs:93` built the same release URL as `app/services/flaresolverr.mjs` did, from
`upstream.json`, which `scripts/upstream.mjs` writes from a GitHub API payload. That was the same
reading and was not among the thirteen, so CodeQL never filed it. It is closed now, in the file both
scripts already share rather than in a third copy: `scripts/upstream.mjs` refuses an `asset` that is
not a plain file name and an `repo` that is not GitHub's `owner/name`, and exports the one `assetUrl`
that `flaresolverr.mjs` and `fetch.mjs` both call, which proves the origin by parsing its own result
back. The pipeline URL for the pin on disk is byte-identical to what it built before.

The nine rows below wait for the owner's dismissal decision and nothing else; none of them is a URL
built from the pin.

## The test that holds this page

`test/codeql.test.js` reads the tables above: sixteen rows, each with a rule, a `path:line` and a
verdict, and a `dismiss` row carries one of the three code-scanning reason codes. A row that loses
its verdict, or an alert that is not written down, fails the suite.
