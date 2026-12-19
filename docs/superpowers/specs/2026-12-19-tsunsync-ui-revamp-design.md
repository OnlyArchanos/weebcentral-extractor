# TsunSync UI Revamp — Design Specification

**Date:** 2026-12-19  
**Project:** `weebcentral-extractor` (sister app brand: **TsunSync**)  
**Scope:** Complete frontend UI/UX revamp with zero backend changes and zero new dependencies  
**Approach:** Clean rebuild of `public/index.html`, `public/styles.css`, and `public/app.js` (`type="module"`) + 1 pure zero-DOM helper module `public/helpers.js` + behavioral tests in `test/helpers.test.js` and expanded contract tests in `test/frontend.test.js`.

---

## 1. Visual System, Layout, Copy & `TsunSync` Branding

### 1.1 Exact File Changes
- **Modified:** `public/index.html`, `public/styles.css`, `public/app.js`, `test/frontend.test.js`
- **Added:** `public/helpers.js` (pure ES module, zero DOM/window/storage/network), `test/helpers.test.js`
- **Untouched:** all `src/*` backend files, `package.json`, `.env`, API routes, and response schemas.

### 1.2 Document `<head>` & Theme FOUC Prevention
- `<html lang="en" data-theme="dark">` (default dark before JS runs).
- `<title>TsunSync — WeebCentral List Extractor</title>`
- Preconnects:
  - `<link rel="preconnect" href="https://fonts.googleapis.com">`
  - `<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>`
- Google Fonts stylesheet (replaces `Inter`):
  - `Cormorant Garamond` (`ital,wght@0,300;0,400;0,600;1,300`)
  - `DM Mono` (`wght@300;400`)
  - `display=swap`
- Synchronous FOUC guard placed immediately before `<link rel="stylesheet" href="styles.css">`:
  ```html
  <script>
    try {
      const t = localStorage.getItem('tsun_sync_theme');
      if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
    } catch {}
  </script>
  ```
- **Removed:** the inline `<style>` block previously in `public/index.html` (all modal and `.hidden` styles move into `public/styles.css`).
- Bottom script tag: `<script type="module" src="app.js"></script>`.
- Note: `src/server.js` sets no CSP header blocking inline scripts, so the FOUC guard executes synchronously before first paint.

### 1.3 Design Token System (`public/styles.css`)
Every component consumes CSS custom properties only — **zero hardcoded hex colors** inside component, modal, review table, badge, banner, or toast rules.

| Token | Dark (`:root`) | Light (`[data-theme="light"]`) | Purpose |
|---|---|---|---|
| `--bg` | `#0a0a0a` | `#f5f0e8` | Page canvas |
| `--surface` | `#111111` | `#ede8df` | Panels, inputs, modals, header tint |
| `--surface2` | `#1a1a1a` | `#e5dfd4` | Hover surfaces, table header, `NO COVER` tile |
| `--border` | `#2a2a2a` | `#cfc8bc` | All `1px` structural hairlines |
| `--text` | `#e8e4dc` | `#1a1714` | Primary readable text |
| `--muted` | `#8a8278` | `#6a6258` | Secondary copy, hints, metadata, table headers (AA contrast on both backgrounds) |
| `--accent` | `#c9a96e` | `#8b5e2c` | Primary gold accent (CTA, active chips, focus ring, numerals) |
| `--accent2` | `#8b5e3c` | `#c9a96e` | Secondary warm bronze accent |
| `--accent-ink` | `#0a0a0a` | `#f5f0e8` | Text on solid `--accent` buttons |
| `--danger` | `#b84a4a` | `#9b2c2c` | Destructive/error stroke accent |
| `--blush` | `#c97070` | `#a44747` | Subtle tsundere micro-copy & disclaimers |
| `--ok-bg` | `rgba(46, 125, 84, 0.16)` | `rgba(46, 125, 84, 0.12)` | Verified button, success import banner, high score badge |
| `--ok-fg` | `#6ee7a8` | `#1b5e3a` | High score (`> 80%`) & success text |
| `--ok-border` | `#2e7d54` | `#2e7d54` | Verified/success border |
| `--warn-bg` | `rgba(180, 125, 36, 0.16)` | `rgba(180, 125, 36, 0.14)` | Medium score (`61%–80%`), `REVIEW` badge, warning import banner |
| `--warn-fg` | `#e8c06e` | `#7a4f0a` | Medium score & review text |
| `--warn-border` | `#8a611c` | `#9a6d1f` | Medium score & review border |
| `--err-bg` | `rgba(155, 64, 64, 0.16)` | `rgba(155, 44, 44, 0.10)` | Error banner, low score (`<= 60%`), error import banner |
| `--err-fg` | `#f2a0a0` | `#8b2020` | Error / low-score text |
| `--err-border` | `#9b4040` | `#9b2c2c` | Error / low-score border |
| `--overlay-bg` | `rgba(0, 0, 0, 0.85)` | `rgba(26, 23, 20, 0.65)` | Modal backdrop |
| `--card-shadow` | `0 4px 24px rgba(0, 0, 0, 0.6)` | `0 4px 24px rgba(26, 23, 20, 0.12)` | Hover lifts, modals, toasts |
| `--radius` | `3px` | `3px` | Sharp editorial geometry |
| `--font-serif` | `'Cormorant Garamond', Georgia, serif` | same | Brand, hero title, section/modal/guide headings, monogram |
| `--font-mono` | `'DM Mono', ui-monospace, SFMono-Regular, monospace` | same | Body, buttons, tags, inputs, stats, table rows |
| `--transition` | `0.2s cubic-bezier(0.4, 0, 0.2, 1)` | same | Hover/focus/theme transitions |
| `--header-h` | `56px` | same | Sticky header height & toast offset |

**Dead CSS removed:** `.export-grid`, `.guide-header.mangafire`, bright blue/orange left stripes on `.guide-header.comix` and `.guide-header.mal`. The `.guide-header.anilist` selector is **retained** in `public/styles.css` (monochrome hairline styling) to satisfy `test/frontend.test.js`.

### 1.4 Base Typography, Scrollbar & Motion Rules
- Reset: `*, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }`.
- `html { scroll-behavior: smooth; }`.
- `body`: `font-family: var(--font-mono); font-size: 13px; line-height: 1.6; background: var(--bg); color: var(--text); min-height: 100vh; -webkit-font-smoothing: antialiased; transition: background var(--transition), color var(--transition);`.
- `body.modal-open { overflow: hidden; }`.
- Utility: `.hidden { display: none !important; }`, `.sr-only` (visually hidden accessible label).
- Numeric counters (stats, progress, ETA, scores, import tallies) use `font-variant-numeric: tabular-nums;`.
- Custom `4px` scrollbar: transparent track, `--border` thumb, `--muted` thumb hover.
- `:focus-visible`: `outline: 1px solid var(--accent); outline-offset: 2px;`.
- `@media (prefers-reduced-motion: reduce)`: sets `html { scroll-behavior: auto; }` and disables all animations/transitions (`animation-duration: 0.01ms !important; animation-iteration-count: 1 !important; transition-duration: 0.01ms !important;`).

### 1.5 Copy Tone Calibration (Balanced `TsunSync`)
- **Playful `Tsun` micro-copy:** header blush tag, hero headline/sub/disclaimer, theme toggle (`"Too bright"` / `"Too dark"`), empty library/filter messages, footer micro-line, divider sub-tags (`"don't thank me"`), and mild success toasts.
- **100% literal & crystal clear:** Step 1/2 labels and sub-labels, import guides, Review Modal instructions/buttons, progress modal counts/ETA, OAuth redirect messages, and all error banners/toasts.

### 1.6 Sticky Header (`<header id="siteHeader">`)
- Sticky top `56px` (`position: sticky; top: 0; z-index: 100;`), `padding: 0 2rem;`, `border-bottom: 1px solid var(--border);`, `backdrop-filter: blur(12px);`, `background: color-mix(in srgb, var(--bg) 90%, transparent);`.
- Passive scroll listener toggles `.scrolled` when `window.scrollY > 8` (adds subtle drop shadow).
- **Left slot:** `<a class="logo" href="/">` with `Tsun` (`--accent`, `Cormorant Garamond`, `1.8rem`, `300`, `letter-spacing: 0.14em`), `<span>Sync</span>` (`--text`, italic), and `<span class="logo-blush">...it's not like I'm moving your list for you</span>` (`DM Mono`, `10px`, `--blush`, `opacity: 0.78`, hidden `<= 640px`).
- **Right slot (`.header-right`):**
  - `<a class="header-link" href="#guidesSection">Guides</a>` (`11px` uppercase mono, `1px solid var(--border)`).
  - `<button type="button" class="theme-toggle" id="themeToggle" aria-pressed="false">Too bright</button>`:
    - Dark mode: text `"Too bright"`, `aria-label="Switch to light theme"`, `aria-pressed="false"`.
    - Light mode: text `"Too dark"`, `aria-label="Switch to dark theme"`, `aria-pressed="true"`.
    - Persists `localStorage.setItem('tsun_sync_theme', next)` inside `try/catch`.

### 1.7 Hero Section (`<section class="hero">`)
- Centered (`max-width: 900px; margin: 0 auto; padding: 4.5rem 2rem 2.75rem; text-align: center;`), staggered `fadeUp` entrance (`0 / 50 / 100 / 150 / 200ms`).
- `<h1 class="hero-title">` (`Cormorant Garamond`, `clamp(2.4rem, 5.5vw, 4.6rem)`, `300`, `line-height: 1.02`, `letter-spacing: -0.02em`):
  - `It's not like I'm` / `<em>moving your list.</em>` (`--accent`, italic)
- `<p class="hero-sub">`: `Paste your public WeebCentral profile. I'll handle the tedious matching.`
- `<p class="hero-disclaimer">`: `...b-baka. Set it to Public first.`
- `<form id="extractForm" class="extract-form" novalidate>` (`max-width: 640px; margin: 0 auto;`):
  - `<label class="sr-only" for="profileUrl">WeebCentral Profile URL</label>`
  - `.input-wrapper` containing:
    - `.url-field`: `<input type="url" id="profileUrl" class="url-input" placeholder="https://weebcentral.com/users/YOUR_ID/profiles" autocomplete="off" spellcheck="false" aria-describedby="urlValidationHint">` + `<button type="button" id="clearUrlBtn" class="input-clear-btn hidden" aria-label="Clear URL">×</button>`.
    - `<button type="submit" class="btn-primary" id="extractBtn">Extract</button>` (solid `--accent` bg, `--accent-ink` text; hover inverts to transparent bg + `--accent` border & text).
  - `#urlValidationHint` (`class="input-hint"`, `role="alert"`, `aria-live="polite"`):
    - Default: `Format: https://weebcentral.com/users/{id}/profiles` (`--muted`, `11px`).
    - On invalid blur or submit attempt: shows exact literal `reason` from `isValidProfileUrlInput(raw)` in `--err-fg` and blocks POST `/api/extract`, focusing `#profileUrl`.
- `#progressContainer` (`class="progress-container hidden"`, `aria-live="polite"`): `2px` hairline `.progress-bar` (`#progressFill`) + centered `#progressText` (`tabular-nums`).
- `#errorBanner` (`class="error-banner hidden"`, `role="alert"`): flex row with `<span id="errorBannerText" class="error-banner-text"></span>` and `<button type="button" id="errorBannerClose" class="banner-close" aria-label="Dismiss error">×</button>`.

### 1.8 Section Order, Hairline Dividers & Always-Visible Guides (`#guidesSection`)
`<main class="main-content">` order:
1. `<section class="hero">`
2. `<section class="results-section hidden" id="resultsSection">` (directly below hero once extracted)
3. `<section class="guides-section" id="guidesSection">` (visible immediately pre-extract, pushed beneath `#resultsSection` post-extract)

Reusable `.section-divider`: `label` (`11px` uppercase, `0.22em`, `--muted`) | `1px` `--border` line | optional `sub` (`10px` italic `--blush`, hidden `<= 480px`).

Guides grid (`.guides-grid`): `repeat(3, minmax(0, 1fr))` desktop, `1fr` `<= 768px`, `gap: 1.25rem`. Three monochrome editorial cards (`--surface`, `1px solid var(--border)`, `3px` radius, hover `--accent` border + `translateY(-2px)`):
1. `01` **AniList** (`guide-header anilist`, tag `1-Click Direct Import`) — links `https://anilist.co`
2. `02` **MyAnimeList & Mangafire** (`guide-header mal`, tag `Direct MAL XML`) — links `https://myanimelist.net/import.php` and `https://mangafire.to/user/list/import`
3. `03` **Comix** (`guide-header comix`, tag `MangaUpdates .txt`) — links `https://comix.to/user/bookmarks?tab=import`

All external `target="_blank"` links in `public/index.html` carry `rel="noopener noreferrer"`.

### 1.9 Footer (`<footer class="footer">`)
- Primary: `TsunSync © 2026` (`11px` uppercase `--muted`, `letter-spacing: 0.14em`).
- Sub: `...not affiliated with WeebCentral, AniList, MAL, or MangaUpdates. I just organize things.` (`10px` italic `--blush`, `opacity: 0.78`).

### 1.10 Responsive Breakpoints
- **`>= 1400px`:** content `max-width: 1320px`; poster grid `minmax(156px, 1fr)`.
- **`769px – 1399px`:** content `max-width: 1280px`, `padding: 0 2rem`; 3-col guides, 2-col pipeline, poster grid `minmax(144px, 1fr)`.
- **`<= 768px`:** `padding: 0 1.25rem`; hero `padding: 3rem 1.25rem 2rem`; URL bar stacks (`#extractBtn` full-width); `.guides-grid` → `1fr`; `.pipeline-grid` → `1fr`; Review Modal reflows into 2-row cards (Section 3.3).
- **`<= 640px`:** `.logo-blush` hidden; `.header-link` tightens (`5px 9px`, `10px`); poster grid `minmax(105px, 1fr)`; toast container stretches `left: 1rem; right: 1rem; max-width: none`.
- **`<= 420px`:** `.divider-sub` hidden; compact 3-column poster grid (`repeat(3, minmax(0, 1fr))`, `gap: 8px`); tighter button/toggle padding (`6px 10px`, `10px`).

---

## 2. `public/helpers.js`, Workflow Pipeline, Stats, Library Browsing & Recovery

### 2.1 Pure Module API (`public/helpers.js`, zero DOM / zero `window` / zero network)
Constants:
- `PAGE_SIZE = 60`
- `REVIEW_SCORE_THRESHOLD = 0.9`
- `PROFILE_PATH_RE = /^\/users\/([A-Za-z0-9_-]+)\/profiles(?:\/.*)?$/`
- `VALID_TARGETS = Object.freeze(['anilist', 'mangaupdates'])`
- `VALID_FILTERS = Object.freeze(['all', 'matched', 'review', 'unmatched', 'mal'])`
- `VALID_SORTS = Object.freeze(['original', 'az', 'za', 'score-asc'])`

Named exports:
1. **`isValidProfileUrlInput(raw)`** — mirrors `src/utils/scraper.js` `normalizeProfileUrl`.
   - Returns `{ ok, userId, normalizedUrl, reason }`.
   - Prepends `https://` when scheme missing; accepts only `weebcentral.com` / `www.weebcentral.com` (case-insensitive) and `PROFILE_PATH_RE`.
2. **`getSubscriptionMatchState(sub, target)`** → `'pending' | 'matched' | 'review' | 'unmatched'`.
   - Invalid `target` or `sub[p + '_id'] === undefined` → `'pending'`.
   - Non-positive/non-integer `id` (incl. `null` from `rejectSessionMatches`) → `'unmatched'`.
   - `matchType !== 'exact' && score < REVIEW_SCORE_THRESHOLD` (where non-finite `score` defaults to `0`) → `'review'` (matches `0.85 / fuzzy` ambiguous-synonym entries).
   - Else → `'matched'`.
3. **`resolveActiveViewTarget(enrichment, currentTarget)`** → `'anilist' | 'mangaupdates' | null`.
   - Keeps `currentTarget` if still complete; else prefers `'anilist'`, then `'mangaupdates'`, else `null`.
4. **`computeLibraryStats(subscriptions = [], enrichment = {}, viewTarget = null)`**
   - Always computes over the full `subscriptions` array.
   - Returns `{ total, alComplete, muComplete, alMatchedIds, alMalUnique, alMalEntries, muMatchedIds, activeTarget, activeMatched, activeReview, activeUnmatched }`.
   - `alMalUnique` counts distinct positive integer `al_id_mal` values (matches `exportToMalXml` deduplication); `alMalEntries` counts total rows with positive integer `al_id_mal`.
   - Invariant when all rows processed for `activeTarget`: `activeMatched + activeReview + activeUnmatched === total` (stray `'pending'` rows excluded from those 3 counts).
5. **`filterAndSortSubscriptions(subscriptions = [], opts = {})`**
   - `opts = { query: '', filter: 'all', sort: 'original', viewTarget: null }` (invalid values fall back to `'all'` / `'original'`).
   - Tags `{ sub, index }` (never mutates input).
   - Query matches lowercased `title`, `al_title`, or `mu_title`.
   - Filters: `'all'`, `'mal'` (`Number.isInteger(sub?.al_id_mal) && sub.al_id_mal > 0`), `'matched'`, `'review'`, `'unmatched'` (scoped to `viewTarget` when non-null).
   - Sorts: `'original'` (index), `'az'` / `'za'` (`localeCompare` with `sensitivity: 'base'`, index tie-break), `'score-asc'` (matched/review `0..1` ascending; `unmatched`/`pending` grouped last via `Infinity`, index tie-break).
6. **`getCoverMonogram(title)`** — first `/[A-Za-z0-9]/` uppercased, else `'?'`.
7. **`truncateUserId(userId)`** — returns `''` if empty; verbatim if `<= 16` chars; else `${slice(0, 8)}…${slice(-4)}`.
8. **`formatMediaKind(raw)`** — `'MANGA' → 'Manga'`, `'ONE_SHOT' → 'One Shot'`, `'NOVEL' → 'Novel'`, `'MANHWA' → 'Manhwa'`, `'MANHUA' → 'Manhua'`; underscore title-case fallback; `'Manga'` if empty/null.
9. **`updateEtaSamples(samples, nowMs, current, total)` / `computeSmoothedEta(samples, current, total)` / `formatEta(seconds)`**
   - Rolling window capped to the last `6` strictly increasing `{ t, c }` samples (pure; returns new array).
   - `computeSmoothedEta` returns `null` when `total <= 0`, `current >= total`, `samples.length < 3`, `dtSec <= 0`, or `dc <= 0`.
   - `formatEta`: `null`/non-finite → `'Estimating...'`, `<= 0` → `'Almost done...'`, `< 15` → `'< 15s left'`, `< 60` → `'~${ceil(s/5)*5}s left'`, `>= 60` → `'~${m}m ${s}s left'` (omits `0s`).

### 2.2 Results Section Bands (`#resultsSection`)
1. **Top Bar (`.results-topbar`):** `Extracted Library` (`Cormorant Garamond`, `1.85rem`) + `#profileIdBadge` (`truncateUserId(state.userId)`, full `title`) + `#startOverBtn` (`New Profile`).
2. **Dynamic Clickable Stats Strip (`#statsStrip`, `role="group"`):**
   - `Total Found` (`id="totalCount"`, `data-stat="all"`, always shown) → `filter = 'all'`
   - `AniList Matched` (`data-stat="al-matched"`, `alComplete`) → `viewTarget = 'anilist'`, `filter = 'matched'`
   - `MAL IDs Ready` (`data-stat="mal"`, `alComplete`, value = `alMalUnique`, tooltip notes raw row count if `alMalEntries !== alMalUnique`) → `viewTarget = 'anilist'`, `filter = 'mal'`
   - `MU Matched` (`data-stat="mu-matched"`, `muComplete`) → `viewTarget = 'mangaupdates'`, `filter = 'matched'`
   - `Needs Review` (`data-stat="review"`, `alComplete || muComplete`, `--warn-fg` when `> 0`) → `filter = 'review'`
   - `Unmatched` (`data-stat="unmatched"`, `alComplete || muComplete`, `--blush` when `> 0`) → `filter = 'unmatched'`
   - Each stat card is a `<button type="button" class="stat-item">` with `.active` gold border matching current filter, resets `visibleLimit = 60`, and scrolls `#libraryControls` into view (`block: 'nearest'`).
3. **Horizontal Workflow Pipeline (`.pipeline-wrap`):**
   - Step indicator bar: `#pipeStepVerify` (`01 Verify`: `active` / `done`) — hairline — `#pipeStepExport` (`02 Import / Export`: `locked` / `active` / `done`).
   - `#pipelineGrid` (`repeat(2, minmax(0, 1fr))`; `.single-col` toggled in JS whenever `#step2Group` has `.hidden`).
   - `#step1Group` (`01 Step 1: Smart Verification`): `.verify-grid` containing `data-target="anilist"` and `data-target="mangaupdates"`.
   - `#step2Group` (`02 Step 2: Import or Download`, hidden until `alComplete || muComplete`): `#anilistImportBtn`, `#downloadMalXmlBtn` (`data-file="malXml"`), `#downloadMuTxtBtn` (`data-file="muTxt"`), Simple List (`data-file="plainTxt"`), and `#importBanner` (`role="status"`, `aria-live="polite"`).

### 2.3 `syncActionButtons()` Truth Matrix
| Control | Enabled When | Class / Label Behavior |
|---|---|---|
| `[data-target="anilist"]` | `subscriptions.length > 0 && !isImporting && !isOtherEnriching` | `alComplete` → `.verified`, title `✓ Verify with AniList (Verified)` |
| `[data-target="mangaupdates"]` | `subscriptions.length > 0 && !isImporting && !isOtherEnriching` | `muComplete` → `.verified`, title `✓ Verify with MangaUpdates (Verified)` |
| `#step2Group` | Shown iff `alComplete \|\| muComplete` | Toggles `.single-col` on `#pipelineGrid` |
| `#anilistImportBtn` | `anilistOAuthEnabled && alComplete && alMatchedIds > 0 && !isImporting && !isAnyEnriching` | Sub-label: `"OAuth not configured on this server"` / `"Run Verify with AniList first"` / `"0 matched AniList titles to import"` / `"Import running..."` / `"1-Click OAuth • ${alMatchedIds} ready (skip existing)"` |
| `#downloadMalXmlBtn` | `alComplete && alMalUnique > 0` | Sub-label: `"0 entries with MAL IDs"` when `alComplete && alMalUnique === 0`, else `"For MyAnimeList & Mangafire (.xml)"` |
| `#downloadMuTxtBtn` | `muComplete && muMatchedIds > 0` | Sub-label: `"0 matched MangaUpdates links"` when `muComplete && muMatchedIds === 0`, else `"For Comix (.txt file)"` |
| `.btn-export[data-file="plainTxt"]` | `subscriptions.length > 0` | Always enabled once results exist |
| `#librarySort option[value="score-asc"]` | `alComplete \|\| muComplete` | Disabled otherwise; resets `state.sort = 'original'` if disabled while selected |
| `#viewTargetToggle` | Shown iff `alComplete && muComplete` | Hidden otherwise; active target chosen via `resolveActiveViewTarget` |

### 2.4 Library Toolbar, State Transitions, Poster Cards & Pagination
- Divider: `LIBRARY` | `────────` | `<span id="libraryMetaCount">` (`tabular-nums`).
- **Empty profile (`subscriptions.length === 0`):** hide `#libraryControls`, `#loadMoreBar`, extra stat cards; disable Step 1 buttons; show `#libraryEmpty` with `"No subscriptions found."`, `"...this profile doesn't have any public manga subscriptions yet."`, and `"Try Another Profile"` button wired to `startOver()`.
- **Toolbar (`#libraryControls`):**
  - `#librarySearch` (`type="search"`, instant client-side filter across `title` / `al_title` / `mu_title`).
  - `.filter-chips`: `All (${total})`, plus when verified `Matched (${stats.activeMatched})`, `Needs Review (${stats.activeReview})`, `Unmatched (${stats.activeUnmatched})`, plus dynamic removable `MAL IDs (${stats.alMalEntries}) ×` chip while `filter === 'mal'`.
  - `#viewTargetToggle`: `AniList` | `MangaUpdates` buttons (shown iff both complete).
  - `#librarySort`: `original`, `az`, `za`, `score-asc`.
- **State Transition Table:**
  - Search / chip / sort change → `visibleLimit = 60`.
  - Remove `MAL IDs ×` chip → `filter = 'all'`, `visibleLimit = 60`.
  - Switch `viewTargetToggle` → updates `viewTarget` (resets `filter = 'all'` if switching to `'mangaupdates'` while `filter === 'mal'`), `visibleLimit = 60`.
  - `#loadMoreBtn` → `visibleLimit += 60` (`Show ${Math.min(60, remaining)} more (${remaining} remaining)`).
  - `#showAllBtn` → `visibleLimit = filtered.length` (`Show all (${filtered.length})`).
  - `Reset Filters` → `filter = 'all'`, `sort = 'original'`, `searchQuery = ''`, `visibleLimit = 60`.
  - Finish enrichment for `target` → `viewTarget = target`, `filter = 'all'`, `visibleLimit = 60`.
  - Confirm Review Modal rejections → preserves `viewTarget`, `filter`, `sort`, `searchQuery`, and `visibleLimit`.
- **Poster Card Anatomy (`#subscriptionsList`, `DocumentFragment`, zero `innerHTML`):**
  - `div.subscription-card` (`role="link"`, `tabIndex=0`, `aria-label` when `safeLink` exists; stagger capped at `Math.min(i, 18) * 20ms`).
  - `div.card-cover` (`aspect-ratio: 2/3`, `--surface2`): `<img class="subscription-image img-loading" loading="lazy">` → swaps to `.img-loaded` on load; on missing URL or `onerror`, swaps to `.cover-fallback` (`span.cover-monogram` serif letter + `span.cover-fallback-label` `"NO COVER"`).
  - `div.subscription-info`: `div.subscription-title` (2-line clamp, `title`) + `div.card-badges` (rendered iff `alComplete || muComplete`).
  - Badges:
    - AniList: `AL` (`.badge-ok`), `REVIEW` (`.badge-warn`), `MISS` (`.badge-err`), optional `MAL` (`.badge-muted`, non-link pill when `al_id_mal > 0`).
    - MangaUpdates: `MU` (`.badge-ok`), `MU?` (`.badge-warn`), `MU–` (`.badge-err`).
    - External URLs guarded by `safeHttpUrl`; invalid/missing URL renders `<span>` instead of `<a>`. Badge `<a>` stops `click` and `keydown` propagation so clicking a badge opens only that platform while card click / `Enter` / `Space` opens WeebCentral (`noopener,noreferrer`).
- **Empty filter result (`filtered.length === 0`):** `#libraryEmpty` shows `"Nothing here."`, `"...I checked all ${total} titles, okay? Try clearing your filters."`, and `"Reset Filters"` button.

### 2.5 `state`, `elements` Refs, `sessionStorage` Recovery & `"New Profile"`
- **`state`:** `{ sessionId, userId, subscriptions, enrichment, importStatus, anilistConnected, anilistOAuthEnabled, isExtracting, isImporting, viewTarget, searchQuery, filter, sort, visibleLimit, scrapePollTimer, enrichPollTimer, importPollTimer }`.
- **DOM `elements` map:** caches refs for `siteHeader`, `themeToggle`, `form`, `urlInput`, `clearUrlBtn`, `urlValidationHint`, `extractBtn`, `progressContainer`, `progressFill`, `progressText`, `errorBanner`, `errorBannerText`, `errorBannerClose`, `resultsSection`, `profileIdBadge`, `startOverBtn`, `statsStrip`, `totalCount`, `pipeStepVerify`, `pipeStepExport`, `pipelineGrid`, `step1Group`, `step2Group`, `anilistImportBtn`, `downloadMalXmlBtn`, `downloadMuTxtBtn`, `importBanner`, `libraryControls`, `librarySearch`, `filterChips`, `viewTargetToggle`, `librarySort`, `libraryMetaCount`, `subscriptionsList`, `libraryEmpty`, `loadMoreBar`, `loadMoreBtn`, `showAllBtn`, `enrichModal`, `enrichModalTitle`, `enrichModalDesc`, `enrichModalCaption`, `enrichmentFill`, `enrichmentCount`, `enrichmentEta`, `importModal`, `importModalTitle`, `importFill`, `importCount`, `importEta`, `importAdded`, `importSkipped`, `importFailed`, `reviewModal`, `reviewModalTitle`, `reviewModalClose`, `reviewSearch`, `reviewSelectAllBtn`, `reviewDeselectAllBtn`, `reviewUncheckLowBtn`, `reviewCounter`, `reviewList`, `confirmReviewBtn`, `toastContainer`.
- **`sessionStorage` key:** `'tsun_sync_session_id'` (all reads/writes/removes wrapped in `try/catch`).
  - Written when `POST /api/extract` returns `202` and when OAuth callback restores a valid session.
  - Startup precedence: (1) `syncThemeButton()`, (2) `loadConfig()`, (3) OAuth URL params (`?sessionId=...` / `?anilist=...`) cleared via `history.replaceState` take precedence over `sessionStorage`; else `restoreSavedSession(savedId)`.
  - `restoreSavedSession(savedId)`: `404` / `!res.ok` / `status === 'error'` / network throw silently deletes key (no banner). `queued`/`scraping` resumes `#progressContainer` + `startScrapePolling`. `ready`/`enriching`/`complete` hydrates with `skipScroll = true`, auto-selects `viewTarget`, and reopens `#enrichModal` or `#importModal` if a job is currently active.
  - `restoreSessionAfterOAuth`: hydrates, scrolls smoothly to `#resultsSection`, immediately calls `startAniListImport()` when `anilist === 'connected'`, or renders literal error message on `denied`/`expired`/`error`.
- **`startOver()` (`#startOverBtn`):** stops all 3 polling timers, removes `tsun_sync_session_id`, resets transient `state` (preserving `anilistOAuthEnabled` and theme), clears inputs/banners/list/empty state, hides `#resultsSection`, `#step2Group`, `#progressContainer`, `#loadMoreBar`, `#viewTargetToggle`, `#clearUrlBtn`, calls `updateUIState('idle')`, focuses `#profileUrl`, scrolls smoothly to top.

---

## 3. Modals, Focus/Scroll Locking, ETA, Review Table, Toasts, Errors, Security & Tests

### 3.1 Modal Infrastructure, Scroll Lock & Focus Trap
- Shared `.modal-overlay`: fixed inset `0`, `background: var(--overlay-bg)`, `backdrop-filter: blur(6px)`, `z-index: 600`. Backdrop clicks never close any modal.
- `syncBodyModalLock()`: toggles `body.modal-open` from live DOM state (`#enrichModal`, `#importModal`, `#reviewModal` visibility) so `#enrichModal → #reviewModal` transitions never flicker or double-lock.
- Every modal has `role="dialog" aria-modal="true" aria-labelledby="<titleId>"`; title headings have `tabindex="-1"` for initial focus announcement on progress modals.
- `trapFocusInModal(modalEl, event)` traps `Tab`/`Shift+Tab` across visible enabled focusable descendants inside `#reviewModal`.
- `lastFocusEl` captured before opening `#reviewModal`; restored on close if still connected and enabled (fallback: first enabled button in `#step2Group` or `#startOverBtn`).

### 3.2 Blocking Progress Modals & Resilient Polling
- Neither `#enrichModal` nor `#importModal` closes on `Esc` or backdrop click.
- `#enrichModal`: dynamic title (`"Verifying with AniList..."` / `"Verifying with MangaUpdates..."`), `#enrichModalDesc`, `2px` `#enrichmentFill`, `#enrichmentCount`, `#enrichmentEta`, and `#enrichModalCaption` (blush note shown only for `'anilist'`: `"Cached titles finish instantly; new AniList titles run ~28/min."`).
- `#importModal`: `#importModalTitle`, description, `2px` `#importFill`, `#importCount`, `#importEta`, and 3-column `.import-stats` (`#importAdded`, `#importSkipped`, `#importFailed` in `tabular-nums`).
- **Polling resilience (`1000ms` interval):**
  - Per-timer `inFlight` boolean prevents overlapping ticks.
  - Per-timer `consecutiveErrors` counter with `MAX_POLL_ERRORS = 3`: transient network errors retry silently up to 2 times and abort on the 3rd consecutive failure; HTTP `404` aborts immediately (clearing `tsun_sync_session_id`). Any `res.ok` resets `consecutiveErrors = 0`.
  - Fresh `etaSamples = []` per poll run, updated via `updateEtaSamples` → `computeSmoothedEta` → `formatEta` (`total === 0` in import modal sets width `100%` and `'Almost done...'`).
- **Enrichment completion transition:** calls `stopEnrichPolling()` before hiding `#enrichModal`, sets `state.viewTarget = target`, `state.filter = 'all'`, `state.visibleLimit = PAGE_SIZE`, runs `await checkReviewNeeded(target)` (falls back to `finalizeEnrichment(target)` with warning toast if refresh fails), hides `#enrichModal`, calls `syncBodyModalLock()`.
- **Import completion banner severity:**
  - `failed === 0` → `.import-banner` (`--ok-*`).
  - `failed > 0 && (added > 0 || skipped > 0)` → `.import-banner.warning` (`--warn-*`).
  - `failed > 0 && added === 0 && skipped === 0` → `.import-banner.error` (`--err-*`).

### 3.3 Upgraded Review Modal (`#reviewModal`)
- Pinned flex column (`.review-modal-content`, `max-width: 1000px; width: 95%; height: min(82vh, 800px); padding: 0; overflow: hidden;`):
  - `.review-top`: title + `#reviewModalClose` (`90deg` rotate hover) + description + `.review-toolbar` (`#reviewSearch`, `#reviewSelectAllBtn`, `#reviewDeselectAllBtn`, `#reviewUncheckLowBtn`, `#reviewCounter` `"Keeping X of Y"`).
  - `.review-header` (pinned above scrolling list): `44px minmax(0, 1fr) 28px minmax(0, 1fr) 110px`.
  - `#reviewList` (scrollable, rendered via `DocumentFragment`): `checkedState` `Map<index, boolean>` initialized `true` so `#reviewSearch` hides rows without losing hidden checkmarks.
  - Bulk actions update **all** entries in `checkedState` (`Select All` → all `true`; `Deselect All` → all `false`; `Uncheck < 70%` → sets `false` where numeric score `< 0.7`, leaves `>= 0.7` unchanged). Confirming with `0` kept is allowed.
  - Media meta displays `${year} • ${formatMediaKind(kind)}`.
  - Score badge: `> 0.8` `.score-high` (`--ok-*`), `> 0.6` `.score-med` (`--warn-*`), `<= 0.6` `.score-low` (`--err-*`). Adds `<span class="score-cue" title="Multiple AniList entries shared this synonym — verify this is the right series">check</span>` when `target === 'anilist' && al_match_type === 'fuzzy' && Math.abs(score - 0.85) < 0.001`.
  - Footer `.modal-actions`: `.hint-text` left, `#confirmReviewBtn` right (`"Confirm & Continue"` or `"Confirm (Reject N)"` when `N > 0`; `"Updating..."` while submitting).
- **Exact `Escape` conflict rule (Chromium `<input type="search">`):**
  - First `Escape` inside non-empty `#reviewSearch` clears `#reviewSearch.value`, re-renders `#reviewList`, `e.preventDefault()`, and keeps the modal open.
  - Second `Escape` (or `Escape` anywhere else, or clicking `#reviewModalClose`) calls `closeReviewModal()` **without** calling `/api/update` and runs `finalizeEnrichment(target)` so Step 2 unlocks cleanly.
  - `closeReviewModal()` hides modal, removes `keydown` listener unconditionally, clears temporary handlers so repeated opens never stack listeners, runs `syncBodyModalLock()`, and restores focus.
- **Mobile layout (`<= 768px`, clean at `375px`):** hides `.review-header`; `.review-item` switches to `grid-template-columns: 32px minmax(0, 1fr) auto; grid-template-areas: "check title score" "check match match";`, hides `.arrow-cell`, prefixes `.match-cell::before { content: "→ "; }`.

### 3.4 Top-Right Stacked Toast Queue (`#toastContainer`)
- Fixed top-right below sticky header (`top: calc(var(--header-h) + 12px); right: 1.5rem; z-index: 999; gap: 0.5rem; max-width: min(380px, calc(100vw - 2rem));`). Zero inline styles in `showNotification()`.
- Variants: `.toast-info` / `.toast-success` (`border-color: var(--accent)`), `.toast-warning` (`--warn-border` / `--warn-fg`), `.toast-error` (`--err-border` / `--err-fg`).
- Empty/whitespace messages ignored. Cap `MAX_TOASTS = 3` (oldest timer cancelled & evicted before appending).
- Lifetime: `4500ms` for `'error'`, `3000ms` otherwise. Click-to-dismiss cancels pending timers cleanly before animating `.leaving` (`220ms`, instant under `prefers-reduced-motion`).

### 3.5 Banner Clear Policy & Complete Error Matrix
| Event | `#errorBanner` | `#importBanner` |
|---|---|---|
| Submit `#extractForm` | Clear | Clear |
| Click Verify (`anilist` / `mangaupdates`) | Clear | Keep |
| Start `Import Directly to AniList` | Clear | Clear |
| Search / Filter / Sort / Toggle / Paginate | Keep | Keep |
| Click `#errorBannerClose` (`×`) | Clear | Keep |
| Click `New Profile` (`#startOverBtn`) | Clear | Clear |

All JSON responses pass through `readJsonSafe(res)`. Error handling:
- `GET /api/config` fail → `anilistOAuthEnabled = false`.
- `POST /api/extract` invalid client URL → inline `#urlValidationHint`, no API call.
- `POST /api/extract` `429`/`503`/`400`/network → `updateUIState('error')`, `#errorBanner` + toast.
- Scrape poll `404` → immediate stop, clear `sessionStorage`, `#errorBanner` + toast; network throw → retry up to 3 consecutive ticks.
- `F5` `restoreSavedSession` `404`/`!res.ok`/`error`/throw → silent `sessionStorage` clear.
- `POST /api/enrich` `409`/`429`/`!res.ok`/throw → hide `#enrichModal`, `syncBodyModalLock()`, `#errorBanner` + toast.
- Enrich poll `error` → stop, hide modal, refresh summary, `#errorBanner` + toast; `404` / 3 network throws → stop, hide modal, `#errorBanner` + toast.
- `POST /api/update` `!res.ok`/`409`/throw → keep `#reviewModal` open, preserve `checkedState`, re-enable `#confirmReviewBtn`, error toast.
- OAuth redirect `denied`/`expired`/`error` → strip query, restore valid session, literal `#errorBanner`.
- `POST /api/import/anilist` `200`/`202` → poll; `401` → clear `anilistConnected`, hide modal, error `#importBanner` + toast; `429`/`409`/`503`/`!res.ok`/throw → hide modal, `isImporting = false`, `syncActionButtons()`, error `#importBanner` + toast.
- Import poll `error` → stop, `isImporting = false`, refresh `anilistConnected`, hide modal, error `#importBanner` with partial `(Added X, Skipped Y, Failed Z)` + toast; `404` / 3 network throws → stop, hide modal, `#errorBanner` + toast.
- Downloads with expired session → error toast.
- Cover `onerror` / missing URL → `.cover-fallback` monogram + `NO COVER`.
- Storage exceptions (`localStorage`/`sessionStorage`) → caught safely.

### 3.6 Security & `test/frontend.test.js` Preservation Checklist
- Zero `innerHTML` in **both** `public/app.js` and `public/helpers.js`.
- Zero inline `Object.assign(toast.style` and zero `<style>` tags in `public/index.html`.
- `safeHttpUrl(raw)` guards every cover image, card click, badge link, and Review Modal link.
- Every `target="_blank"` link in `public/index.html` carries `rel="noopener noreferrer"`; every `window.open` passes `'noopener,noreferrer'`.
- Retained `public/app.js` symbols: `safeHttpUrl(`, `noopener,noreferrer`, `?summary=1`, `async function readJsonSafe(`, `readJsonSafe(response)`, `readJsonSafe(startRes)`, `/api/config`, `/api/auth/anilist/login`, `/api/import/anilist`, `history.replaceState`, `.btn-export[data-file]`, `syncActionButtons()`. Zero `/api/job/`, zero `await response.json()`, zero `await startRes.json()`.
- Retained `public/index.html` IDs: `errorBanner`, `step1Group`, `step2Group`, `anilistImportBtn`, `downloadMalXmlBtn`, `downloadMuTxtBtn`, `importModal`, `importFill`, `importCount`, `importAdded`, `importSkipped`, `importFailed`, `importBanner`, `enrichModalDesc`, plus the 4 external guide URLs.
- Retained `public/styles.css` selectors: `.error-banner`, `.verify-grid`, `.btn-export.verified`, `.import-banner`, `.import-stats`, `.guide-header.anilist`.

### 3.7 Testing & Live Verification Plan
1. **`test/helpers.test.js`:** full unit tests for `isValidProfileUrlInput`, `getSubscriptionMatchState`, `resolveActiveViewTarget`, `computeLibraryStats` (incl. `alMalUnique` vs `alMalEntries` and invariant), `filterAndSortSubscriptions` (all queries/filters/sorts/immutability/656-item timing `< 50ms`), `getCoverMonogram`, `truncateUserId`, `formatMediaKind`, `updateEtaSamples`, `computeSmoothedEta`, `formatEta`.
2. **`test/frontend.test.js`:** all existing assertions preserved + new assertions for FOUC `<script>` (`tsun_sync_theme` + `try/catch`), `<script type="module" src="app.js">`, Google Fonts `Cormorant Garamond` + `DM Mono`, zero `<style>` tags, all new IDs, `role="dialog"`/`aria-modal`/`aria-labelledby`, light/dark/semantic CSS tokens, `prefers-reduced-motion`, `:focus-visible`, `body.modal-open`, `.cover-fallback`, `.toast-container`, `.badge-ok`/`.badge-warn`/`.badge-err`, `.import-banner.warning`, mobile review grid areas, zero hardcoded `#1f1f1f`/`#222`/`#111` in review modal rules, `./helpers.js` import, `sessionStorage`/`localStorage` usage, zero `innerHTML` in `app.js` & `helpers.js`, zero `Object.assign(toast.style`, `DocumentFragment`, `MAX_POLL_ERRORS`, `trapFocusInModal`, `syncBodyModalLock`.
3. **Automated gate:** `npm test` (`0` failed, `0` skipped).
4. **Live smoke checklist (`npm start` on `http://localhost:6767`):** light-mode reload FOUC check; contrast check on dark & parchment; invalid URL inline hint + clear `×`; cached 136- & 656-title profiles (`60` initial, `Load more`, `Show all`, search across unloaded pages, chips, `MAL IDs` stat, `Lowest Score First`, `AL | MU` toggle, independent badge links, `NO COVER` fallback); `F5` session recovery & `New Profile` reset; Review Modal search-preserving checkmarks, bulk buttons, 2-step `Escape` inside `#reviewSearch`, `Tab` trap, `Confirm (Reject N)`, `375px` mobile layout; `prefers-reduced-motion`; 3-toast cap & click-to-dismiss.
