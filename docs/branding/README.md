# Skipparr Brand Guidelines

**Concept**: A right-facing flat-geometric mechanical Skipper Parrot profile on Deep Shell Charcoal (`#101014`), wearing a Navy (`#1E293B`) and Signal Gold (`#F5B82E`) captain's bicorne hat bearing three gold service pips (for Radarr, Sonarr, and Prowlarr), an Ivory (`#F1F5F9`) mechanical cheek plate, a curved Signal Gold (`#F5B82E` / `#D8A520`) parrot beak, a glowing Supervisor Cyan-Blue (`#38BDF8`) optical lens eye, and a Crimson (`#E5534B`) V-chevron collar kerchief.

## What Changed From Legacy Art (Vector Promotion & UI Token Alignment)

1. **Promoted `docs/branding/skipparr-logo.png` & `app/assets/icon.png` to Flat Vector SVG**: Previously, `Skipparr` carried only detailed raster illustrations (`skipparr-logo.png`, `skippar-logo.jpeg`) and had zero vector assets (`mark.svg`, `mark-mono.svg`, `logo.svg`, `favicon.svg`), no `README.md`, and no `social-card.png`. The new canonical mark distills the signature cybernetic captain parrot into clean geometric vector paths that scale cleanly from a `16px` tab/tray favicon to `512px`.
2. **Replaced Skull-and-Crossbones With Three Service Pips**: On the captain's bicorne hat, three Signal Gold (`#F5B82E`) status pips replace the raster skull detail, directly representing the three upstream services Skipparr supervises in its status bar (`Radarr · Sonarr · Prowlarr`) and remaining legible at small sizes.
3. **Aligned With `app/renderer/index.html` Shell Tokens**: Grounded the palette in Skipparr's actual Electron window chrome (`#101014` shell background, `#17171D` tab strip/status bar, `#D8D8DE` primary text, `#4A7DD8` focus blue, `#D8A520` warn gold, `#E5534B` error crimson, `#3FB95F` ok green).

## Palette

Anchored in `app/renderer/index.html` and the promoted Skipper Parrot emblem:

| Token | Hex | Role | Contrast / Notes |
| --- | --- | --- | --- |
| `--shell-bg` | `#101014` | Deep Shell Charcoal — icon tile background, window body, wordmark on light surfaces | 14.3:1 against `#D8D8DE` (WCAG AAA) |
| `--chrome-bar` | `#17171D` | Strip & Status Bar Slate — top tab strip, bottom status bar, social card frame | Structural dark surface (`border: #26262E`) |
| `--hat-navy` | `#1E293B` | Captain Bicorne Navy — bicorne hat crown and nape feather plates | Structural dark mid-tone |
| `--plate-ivory` | `#F1F5F9` | Mechanical Cheek Ivory — parrot face plate and optical specular dot | 17.1:1 against `#101014` (WCAG AAA) |
| `--text-main` | `#D8D8DE` | Shell Text Silver — primary UI text and dark-surface wordmark | 14.3:1 against `#101014` (WCAG AAA) |
| `--beak-gold` | `#F5B82E` | Signal Gold — bicorne hat brim, 3 service pips, upper parrot beak | 11.2:1 against `#101014` (WCAG AAA) |
| `--dot-warn` | `#D8A520` | Lower Beak / Status Warn Amber — lower mandible and `dot-warn` status indicator | 8.7:1 against `#101014` (WCAG AAA) |
| `--lens-cyan` | `#38BDF8` | Optical Lens Cyan — bionic eye iris and dark-surface wordmark accent | 9.6:1 against `#101014` (WCAG AAA) |
| `--focus-blue` | `#2563EB` | Supervisor Focus Blue — accessible wordmark accent on light `#F8FAFC` / `#FFFFFF` surfaces (`#4A7DD8` in dark UI focus ring) | 5.1:1 against `#FFFFFF` (WCAG AA) |
| `--collar-crimson` | `#E5534B` | Kerchief Crimson — V-chevron collar kerchief and `dot-error` status indicator | 5.4:1 against `#101014` (WCAG AA) |
| `--dot-ok` | `#3FB95F` | Service Ready Green — `dot-ok` healthy service indicator in `#statusbar` | 8.2:1 against `#101014` (WCAG AAA) |

## Typography

- **Wordmark**: `Inter Bold` / `Segoe UI Bold` (matching `system-ui, sans-serif` in `app/renderer/index.html`), set in Title Case (`Skipparr`, `-0.02em` tracking) with `Skipp` in `#101014` (`#F1F5F9` on dark) and `arr` accented in `#2563EB` on light surfaces or `#F5B82E` / `#38BDF8` on dark surfaces.
- **Versions & Digests**: `Cascadia Mono` / `Consolas` (`tabular-nums` in `app/renderer/index.html`) for `upstream.json` versions, SHA-256 digests, and service ports.

## Clear Space & Sizing

- Maintain clear space around the icon tile of at least `1/8` of the mark's width (`64px` on the `512px` master canvas).
- Use `favicon.svg` at `16px-24px` (where the three hat pips and feather notches are simplified so the gold-rimmed bicorne hat, ivory cheek, cyan eye, gold beak, and crimson collar read immediately at `16x16`).
- Use `mark.svg` from `24px` to `512px`.

## Do / Don't

- **Do** preserve the distinct silhouette of the right-facing Skipper Parrot: gold-trimmed bicorne hat, circular cyan optical eye, hooked gold parrot beak, and crimson collar chevron.
- **Do** use `mark-mono.svg` (`currentColor`, `fill-rule="evenodd"`) for single-ink stamps and monochrome badges.
- **Don't** flatten the hooked parrot beak into a horizontal duck bill (`duck-ai-api` owns the flat-billed mallard silhouette between API brackets).
- **Don't** replace the parrot with a feline lynx (`Roam`) or canine hound (`HoundMind`).

## Canonical Assets

- [`mark.svg`](mark.svg) — Primary vector mark (`512x512` viewBox, transparent outside tile)
- [`mark-mono.svg`](mark-mono.svg) — Single-ink (`currentColor`) vector mark
- [`logo.svg`](logo.svg) — Horizontal mark + wordmark lockup (`680x160` viewBox)
- [`favicon.svg`](favicon.svg) — Small-size `32x32` icon optimized for `16px` legibility
- [`icon-512.png`](icon-512.png) — `512x512` PNG product icon
- [`social-card.png`](social-card.png) — `1200x630` PNG link preview card (`social-card.svg` source)

## Legacy Assets

`skippar-logo.jpeg` and `skipparr-logo.png` remain in this directory as legacy raster logos. They are kept for reference and are not part of the canonical brand set; use the SVG assets above for new work.
