# TsunSync UI Revamp — Complete Design Specification

**Date:** 2026-12-19  
**Project:** `weebcentral-extractor` (sister-app brand: **TsunSync**)  
**Scope:** Complete frontend UI/UX revamp with zero backend changes and zero new dependencies  
**Approach:** Clean rebuild of `public/index.html`, `public/styles.css`, and `public/app.js` (`<script type="module" src="app.js">`), plus one pure zero-DOM helper module (`public/helpers.js`), behavioral unit tests (`test/helpers.test.js`), and expanded contract tests (`test/frontend.test.js`).

---

## 0. Scope, Constraints & Non-Goals

### 0.1 Exact Files Changed / Added / Preserved
- **Modified:**
  - `public/index.html` — full semantic markup rebuild (no inline `<style>`, only 3-line synchronous theme FOUC guard `<script>`).
  - `public/styles.css` — full token-driven dark/light editorial stylesheet (`Cormorant Garamond` + `DM Mono`, `Tsun` aesthetic).
  - `public/app.js` — clean ES module orchestrating DOM, API calls, polling/ETA, focus trapping, `sessionStorage` recovery, and rendering via strict DOM APIs.
  - `test/frontend.test.js` — retains every existing contract assertion and adds new static/theming/accessibility assertions.
- **Added:**
  - `public/helpers.js` — pure ES module (zero DOM, zero `window`/`document`/`localStorage`/`sessionStorage`, zero network calls).
  - `test/helpers.test.js` — direct behavioral unit tests executed under `node --test`.
- **Untouched:**
  - All `src/*` backend files, `package.json`, `.env`, API routes, MongoDB/memory store behavior, and response shapes.

### 0.2 Design Decisions Summary
1. **Brand & Copy:** Full `Tsun` sister-app identity (`TsunSync`), balanced tsundere voice (playful in hero/toggle/empty/footer/mild success toasts; 100% literal in Step 1/2 controls, guides, Review Modal, progress modals, OAuth notices, and all errors).
2. **Theme:** Obsidian dark default (`#0a0a0a`), warm parchment light toggle (`#f5f0e8`), persisted in `localStorage` under `tsun_sync_theme`, synchronous FOUC guard in `<head>`.
3. **Layout:** Sticky blurred `56px` header (`Guides` + theme toggle), centered editorial hero with inline URL bar + clear `×` + inline validation, `#resultsSection` directly below hero once extracted, `#guidesSection` always visible immediately below hero pre-extract and below results post-extract.
4. **Browsing Upgrades (client-side only):** Clickable dynamic stats strip, horizontal workflow pipeline indicator (`01 Verify` → `02 Import / Export`), live search across `title`/`al_title`/`mu_title`, status filter chips (`All`, `Matched`, `Needs Review`, `Unmatched`, plus dynamic removable `MAL IDs ×`), `AniList | MangaUpdates` target toggle when both verified, sort dropdown (`Original Order`, `Title A → Z`, `Title Z → A`, `Lowest Score First`), `60`-per-page `Load more` + `Show all` pagination, sharp poster cards with clickable independent `AL`/`MU` badge links + `NO COVER` monogram fallback.
5. **Modals & Feedback:** Blocking `Tsun`-styled progress modals with smoothed rolling-rate ETA and `3`-strike transient poll retry; upgraded Review Modal with `#reviewSearch`, `Select All` / `Deselect All` / `Uncheck < 70%`, live `Keeping X of Y` counter, `ambiguous synonym` cue, `Tab` focus trap, 2-step `Escape` inside search, body scroll lock, and mobile 2-row card layout; top-right stacked toast queue (`max 3`, zero inline styles, click-to-dismiss); dismissible `#errorBanner`.
6. **Recovery:** Tab-scoped `sessionStorage` (`tsun_sync_session_id`) restores in-flight or completed sessions on `F5` (silently clearing stale `404`/error sessions); OAuth query params take precedence over `sessionStorage`; `New Profile` resets everything cleanly.
7. **Safety:** Strict XSS-safe `createElement`/`textContent` rendering — **zero `innerHTML`** anywhere in `public/app.js` or `public/helpers.js`.

### 0.3 Non-Goals
- No backend endpoint changes (e.g., `/api/update` only rejects indices — it cannot un-reject previously rejected matches, so no re-review un-reject flow is added).
- No bundler, CSS preprocessor, framework, or new `package.json` dependency.
- No changes to the `Tsun` cover archive app or `3×3 Builder` links (app stays self-contained).

---

## 1. Visual System, Layout, Copy & `TsunSync` Branding

### 1.1 Document `<head>` & Theme FOUC Prevention
- `<html lang="en" data-theme="dark">` (default dark before any script runs).
- `<meta charset="UTF-8">`
- `<meta name="viewport" content="width=device-width, initial-scale=1.0">`
- `<title>TsunSync — WeebCentral List Extractor</title>`
- Font preconnects:
  - `<link rel="preconnect" href="https://fonts.googleapis.com">`
  - `<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>`
- Google Fonts stylesheet (completely replaces `Inter`):
  - `https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,300;0,400;0,600;1,300&family=DM+Mono:wght@300;400&display=swap`
- Synchronous FOUC guard placed immediately before `<link rel="stylesheet" href="styles.css">` (wrapped in `try/catch` so blocked `localStorage` in private iframes never throws):
  ```html
  <script>
    try {
      const t = localStorage.getItem('tsun_sync_theme');
      if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
    } catch {}
  </script>
  ```
- `<link rel="stylesheet" href="styles.css">`
- **Removed:** the entire inline `<style>` block previously at `public/index.html:12-62` (modal overlay, modal content, modal title/description/stats, `.hidden` all move into `public/styles.css`).
- Script tag at bottom of `<body>`: `<script type="module" src="app.js"></script>`.
- CSP note: `src/server.js` sets `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and `Referrer-Policy: no-referrer`, with no CSP header blocking inline scripts, so the synchronous FOUC guard runs cleanly before first paint.

### 1.2 Complete Design Token Table (`public/styles.css`)
Every component, modal, badge, banner, review table row, and toast reads strictly from CSS custom properties — **zero hardcoded hex colors** inside component rules (eliminating the legacy `#111`, `#333`, `#0a0a0a`, `#1f1f1f`, `#222` leaks in Review Modal and inline hex colors in `showNotification()`).

| Token | Dark (`:root`) | Light (`[data-theme="light"]`) | Purpose |
|---|---|---|---|
| `--bg` | `#0a0a0a` | `#f5f0e8` | Page canvas |
| `--surface` | `#111111` | `#ede8df` | Primary panels, inputs, modals, header tint, toasts |
| `--surface2` | `#1a1a1a` | `#e5dfd4` | Hover surfaces, review table header, `NO COVER` tile |
| `--border` | `#2a2a2a` | `#cfc8bc` | All `1px` structural hairlines |
| `--text` | `#e8e4dc` | `#1a1714` | Primary readable text |
| `--muted` | `#8a8278` | `#6a6258` | Secondary copy, hints, metadata, table headers (AA contrast on obsidian & parchment; slightly adjusted vs `#6b6560` / `#8a8278` for `11px` mono legibility) |
| `--accent` | `#c9a96e` | `#8b5e2c` | Primary gold accent (CTA, active chips/stats, focus ring, numerals, progress fill) |
| `--accent2` | `#8b5e3c` | `#c9a96e` | Secondary warm bronze accent |
| `--accent-ink` | `#0a0a0a` | `#f5f0e8` | Foreground ink on solid `--accent` buttons |
| `--danger` | `#b84a4a` | `#9b2c2c` | Destructive/error stroke accent |
| `--blush` | `#c97070` | `#a44747` | Subtle tsundere micro-copy & disclaimers |
| `--ok-bg` | `rgba(46, 125, 84, 0.16)` | `rgba(46, 125, 84, 0.12)` | Verified button, success import banner, high score & matched badge |
| `--ok-fg` | `#6ee7a8` | `#1b5e3a` | High score (`> 80%`), added tally, verified/matched text |
| `--ok-border` | `#2e7d54` | `#2e7d54` | Verified/success border |
| `--warn-bg` | `rgba(180, 125, 36, 0.16)` | `rgba(180, 125, 36, 0.14)` | Medium score (`61%–80%`), `REVIEW` chip/badge, partial-error import banner |
| `--warn-fg` | `#e8c06e` | `#7a4f0a` | Medium score, review text, ambiguous cue, warning toast |
| `--warn-border` | `#8a611c` | `#9a6d1f` | Medium score, review badge, warning toast/banner border |
| `--err-bg` | `rgba(155, 64, 64, 0.16)` | `rgba(155, 44, 44, 0.10)` | Error banner, low score (`<= 60%`), error import banner, `MISS` badge |
| `--err-fg` | `#f2a0a0` | `#8b2020` | Error text, low-score badge, failed tally, error toast |
| `--err-border` | `#9b4040` | `#9b2c2c` | Error banner, low-score badge, error toast border |
| `--overlay-bg` | `rgba(0, 0, 0, 0.85)` | `rgba(26, 23, 20, 0.65)` | Modal backdrop overlay |
| `--card-shadow` | `0 4px 24px rgba(0, 0, 0, 0.6)` | `0 4px 24px rgba(26, 23, 20, 0.12)` | Hover lifts, modals, toasts |
| `--header-shadow` | `0 4px 20px rgba(0, 0, 0, 0.35)` | `0 4px 20px rgba(26, 23, 20, 0.08)` | Sticky header `.scrolled` shadow |
| `--radius` | `3px` | `3px` | Sharp editorial geometry |
| `--font-serif` | `'Cormorant Garamond', Georgia, serif` | same | Wordmark, hero title, modal/guide/section headings, monogram |
| `--font-mono` | `'DM Mono', ui-monospace, SFMono-Regular, monospace` | same | Body, buttons, tags, inputs, stats, table rows, badges |
| `--transition` | `0.2s cubic-bezier(0.4, 0, 0.2, 1)` | same | Hover, focus, border, theme transitions |
| `--header-h` | `56px` | same | Sticky header height & toast top offset |

**Dead / legacy CSS removed:**
- `.export-grid` (unused).
- `.guide-header.mangafire` (unused).
- Hardcoded `#3b82f6` / `#2e51a2` / `#f97316` / `#02a9ff` bright left stripes on `.guide-header.comix`, `.guide-header.mal`, `.guide-header.anilist` — replaced by monochrome hairline editorial cards + gold numerals.
- Note: `.guide-header.anilist` selector itself is **retained** in `public/styles.css` (using monochrome hairline styling) to satisfy `test/frontend.test.js`.

### 1.3 Base Typography, Utilities, Scrollbar & Motion Rules
- Box-sizing reset: `*, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }`.
- `html { scroll-behavior: smooth; }`.
- `body`: `font-family: var(--font-mono); font-size: 13px; line-height: 1.6; background: var(--bg); color: var(--text); min-height: 100vh; -webkit-font-smoothing: antialiased; transition: background var(--transition), color var(--transition);`.
- `body.modal-open { overflow: hidden; }`.
- Utilities:
  - `.hidden { display: none !important; }`
  - `.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }`
- `font-variant-numeric: tabular-nums;` applied to all dynamic numbers (`.stat-value`, `.modal-stats`, `.import-stats`, `.match-score`, `.review-counter`, `#libraryMetaCount`, `#progressText`).
- Scrollbar (`::-webkit-scrollbar`): `width: 4px; height: 4px;`, transparent track, `--border` thumb, `--muted` thumb hover.
- Focus ring: `:focus-visible { outline: 1px solid var(--accent); outline-offset: 2px; }` on inputs, buttons, links, checkboxes, selects, chips, stat cards, and focusable poster cards.
- Keyframes (ported from `Tsun` reference):
  - `fadeUp` (`opacity: 0; translateY(16px)` → `1; 0`)
  - `cardEnter` (`opacity: 0; translateY(12px)` → `1; 0`)
  - `pulse` (`0%/100% opacity: 0.4` ↔ `50% opacity: 1`) for `.img-loading`
  - `imgReveal` (`opacity: 0` → `1`) for `.img-loaded`
  - `modalPop` (`opacity: 0; scale(0.95) translateY(10px)` → `1; 1; 0`)
  - `slideInRight` (`opacity: 0; translateX(20px)` → `1; 0`)
  - `notifOut` (`translateX(120%); opacity: 0`)
- Reduced motion:
  ```css
  @media (prefers-reduced-motion: reduce) {
    html { scroll-behavior: auto; }
    *, *::before, *::after {
      animation-duration: 0.01ms !important;
      animation-iteration-count: 1 !important;
      transition-duration: 0.01ms !important;
    }
  }
  ```

### 1.4 Exact Copy Deck (Balanced `TsunSync` Voice)
- **Playful `Tsun` copy:**
  - Header blush tag: `...it's not like I'm moving your list for you`
  - Theme toggle (dark → light): `Too bright` | (light → dark): `Too dark`
  - Hero title: `It's not like I'm` / *`moving your list.`*
  - Hero sub: `Paste your public WeebCentral profile. I'll handle the tedious matching.`
  - Hero blush disclaimer: `...b-baka. Set it to Public first.`
  - Section divider sub-tags: Guides = `don't thank me`
  - Empty filter state: `Nothing here.` / `...I checked all ${total} titles, okay? Try clearing your filters.`
  - Empty profile state: `No subscriptions found.` / `...this profile doesn't have any public manga subscriptions yet.`
  - Footer micro-line: `...not affiliated with WeebCentral, AniList, MAL, or MangaUpdates. I just organize things.`
  - Mild success toasts (e.g., `"${count} subscriptions extracted. Happy now?"`, `"${label} verification complete. Ready when you are."`).
- **100% literal & crystal clear copy:**
  - URL validation messages, `#progressText`, Step 1 & Step 2 headings/buttons/sub-labels, Import Guides, Review Modal heading/instructions/bulk buttons/counter/`Confirm`, progress modal counts/ETA/captions, `#importBanner`, `#errorBanner`, all error toasts, all OAuth redirect notices.

### 1.5 Top-Level Page DOM Skeleton (`public/index.html`)
```html
<header id="siteHeader">
  <a class="logo" href="/">Tsun<span>Sync</span><span class="logo-blush">...it's not like I'm moving your list for you</span></a>
  <div class="header-right">
    <a class="header-link" href="#guidesSection">Guides</a>
    <button type="button" class="theme-toggle" id="themeToggle" aria-label="Switch to light theme" aria-pressed="false">Too bright</button>
  </div>
</header>

<main class="main-content">
  <section class="hero">...</section>
  <section class="results-section hidden" id="resultsSection">...</section>
  <section class="guides-section" id="guidesSection">...</section>
</main>

<footer class="footer">...</footer>

<div id="enrichModal" class="modal-overlay hidden" role="dialog" aria-modal="true" aria-labelledby="enrichModalTitle">...</div>
<div id="importModal" class="modal-overlay hidden" role="dialog" aria-modal="true" aria-labelledby="importModalTitle">...</div>
<div id="reviewModal" class="modal-overlay hidden" role="dialog" aria-modal="true" aria-labelledby="reviewModalTitle">...</div>
<div id="toastContainer" class="toast-container" aria-live="polite" aria-atomic="false"></div>
```

### 1.6 Sticky Header Details (`<header id="siteHeader">`)
- `position: sticky; top: 0; z-index: 100; height: var(--header-h); padding: 0 2rem; display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid var(--border); backdrop-filter: blur(12px); background: color-mix(in srgb, var(--bg) 90%, transparent); transition: box-shadow var(--transition), background var(--transition), border-color var(--transition);`.
- Scroll listener registered with `{ passive: true }`: toggles `.scrolled` when `window.scrollY > 8`, applying `box-shadow: var(--header-shadow)`.
- Wordmark: `Tsun` (`--accent`, `Cormorant Garamond`, `1.8rem`, `font-weight: 300`, `letter-spacing: 0.14em`), `<span>Sync</span>` (`--text`, italic), `.logo-blush` (`DM Mono`, `10px`, `--blush`, `opacity: 0.78`, `letter-spacing: 0.06em`, `margin-left: 8px`, hidden `<= 640px`).
- `.header-right`: `display: flex; align-items: center; gap: 0.75rem;`.
- `.header-link` and `.theme-toggle`: `font-family: var(--font-mono); font-size: 11px; letter-spacing: 0.1em; text-transform: uppercase; padding: 6px 12px; border: 1px solid var(--border); border-radius: var(--radius); background: none; color: var(--muted); text-decoration: none; cursor: pointer; transition: all var(--transition);` → hover: `border-color: var(--accent); color: var(--accent);`.
- Theme persistence: clicking `#themeToggle` flips `document.documentElement.dataset.theme` between `'dark'` and `'light'`, updates button text / `aria-label` / `aria-pressed` via `syncThemeButton()`, and saves `localStorage.setItem('tsun_sync_theme', next)` inside `try/catch`.

### 1.7 Hero Section Details (`<section class="hero">`)
- `max-width: 900px; margin: 0 auto; padding: 4.5rem 2rem 2.75rem; text-align: center;`.
- Staggered `fadeUp` (`0.45s ease both`): `.hero-title` (`0.05s`), `.hero-sub` (`0.1s`), `.hero-disclaimer` (`0.15s`), `.extract-form` (`0.2s`).
- `.hero-title`: `font-family: var(--font-serif); font-size: clamp(2.4rem, 5.5vw, 4.6rem); font-weight: 300; line-height: 1.02; letter-spacing: -0.02em; margin-bottom: 0.75rem;`. `em` is `font-style: italic; color: var(--accent);`.
- `.hero-sub`: `font-size: 11px; letter-spacing: 0.12em; text-transform: uppercase; color: var(--muted); margin-bottom: 0.5rem;`.
- `.hero-disclaimer`: `font-size: 10px; letter-spacing: 0.08em; font-style: italic; color: var(--blush); opacity: 0.85; margin-bottom: 2.25rem;`.
- `.extract-form`: `max-width: 640px; margin: 0 auto; text-align: left;`.
  - `.input-wrapper`: `display: flex; gap: 0.5rem;`.
  - `.url-field`: `position: relative; flex: 1; display: flex; align-items: center;`.
  - `.url-input`: `width: 100%; padding: 0.85rem 2.5rem 0.85rem 1rem; background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); color: var(--text); font-family: var(--font-mono); font-size: 13px; letter-spacing: 0.02em; transition: border-color var(--transition);`. Focus: `border-color: var(--accent); outline: none;`. Invalid state `.url-input.invalid`: `border-color: var(--err-border);`.
  - `.input-clear-btn`: `position: absolute; right: 0.5rem; width: 26px; height: 26px; background: none; border: none; color: var(--muted); font-size: 16px; cursor: pointer; display: flex; align-items: center; justify-content: center; border-radius: var(--radius);`. Hover: `color: var(--text);`. Shown only when `urlInput.value.trim().length > 0`. Clicking clears value, hides button, clears `.invalid`, resets `#urlValidationHint`, focuses `#profileUrl`.
  - `.btn-primary`: `padding: 0.85rem 1.75rem; background: var(--accent); border: 1px solid var(--accent); border-radius: var(--radius); color: var(--accent-ink); font-family: var(--font-mono); font-size: 11px; letter-spacing: 0.12em; text-transform: uppercase; cursor: pointer; white-space: nowrap; transition: all var(--transition);`. Hover (`:not(:disabled)`): `background: transparent; color: var(--accent);`. Disabled: `opacity: 0.45; cursor: not-allowed;`.
  - `#urlValidationHint` (`.input-hint`): `margin-top: 0.5rem; font-size: 11px; color: var(--muted); text-align: center;`. Default: `Format: https://weebcentral.com/users/{id}/profiles`. When `.input-hint.error`: `color: var(--err-fg);` showing exact `reason` from `isValidProfileUrlInput`.
  - Validation trigger rules:
    - On `input`: toggle `#clearUrlBtn`; if input is currently marked invalid, re-validate live so the error clears immediately once fixed!
    - On `blur`: if non-empty and invalid, mark `.invalid` and show `reason` (do NOT nag when user leaves empty field!).
    - On `submit`: always validate via `isValidProfileUrlInput(raw)`; if `!ok`, mark `.invalid`, show `reason`, focus `#profileUrl`, and abort before calling `/api/extract`.
- `#progressContainer`: `max-width: 640px; margin: 1.5rem auto 0;`. `2px` `.progress-bar` (`--border` track, `--accent` `#progressFill`, `transition: width 0.3s ease`) + `#progressText` (`margin-top: 0.5rem; text-align: center; font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); font-variant-numeric: tabular-nums;`).
- `#errorBanner`: `max-width: 640px; margin: 1.25rem auto 0; padding: 0.75rem 1rem; border: 1px solid var(--err-border); border-radius: var(--radius); background: var(--err-bg); color: var(--err-fg); font-size: 12px; display: flex; align-items: flex-start; justify-content: space-between; gap: 0.75rem; text-align: left;`. Contains `<span id="errorBannerText" class="error-banner-text"></span>` and `<button type="button" id="errorBannerClose" class="banner-close" aria-label="Dismiss error">×</button>`.

### 1.8 Labeled Section Dividers & Always-Visible Guides (`#guidesSection`)
- `.section-divider`: `max-width: 1280px; margin: 0 auto 1.5rem; display: flex; align-items: center; gap: 1.25rem;`.
  - `.divider-label`: `font-size: 11px; letter-spacing: 0.22em; text-transform: uppercase; color: var(--muted); white-space: nowrap;`.
  - `.divider-line`: `flex: 1; height: 1px; background: var(--border);`.
  - `.divider-sub`: `font-size: 10px; font-style: italic; color: var(--blush); white-space: nowrap;`.
- `#guidesSection`: `max-width: 1280px; margin: 3.5rem auto 0; padding: 0 2rem;`. Divider: `IMPORT GUIDES` | `────────` | `don't thank me`.
- `.guides-grid`: `display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 1.25rem;`.
- `.guide-card`: `background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); overflow: hidden; transition: border-color var(--transition), transform var(--transition), box-shadow var(--transition);`. Hover: `border-color: var(--accent); transform: translateY(-2px); box-shadow: var(--card-shadow);`.
- `.guide-header`: `padding: 1.25rem; background: var(--surface2); border-bottom: 1px solid var(--border); display: flex; align-items: baseline; gap: 0.85rem;` (classes `.anilist`, `.mal`, `.comix` kept monochrome — no loud colored left border!).
  - `.guide-num`: `font-family: var(--font-serif); font-size: 1.6rem; font-weight: 300; color: var(--accent); line-height: 1;`.
  - `h4`: `font-family: var(--font-serif); font-size: 1.35rem; font-weight: 400; color: var(--text); margin-bottom: 0.15rem;`.
  - `.guide-tag`: `font-size: 10px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--muted);`.
- `.guide-steps`: `padding: 1.25rem 1.25rem 1.25rem 2.25rem; font-size: 12px; color: var(--muted); line-height: 1.7;`. `strong` in `--text`. `.guide-link` in `--accent` with underline on hover.
- Exact 3 cards (all external `target="_blank"` links have `rel="noopener noreferrer"`):
  1. `01` **AniList** (`guide-header anilist`, `1-Click Direct Import`) — steps referencing `https://anilist.co`:
     1. Click **Verify with AniList** in Step 1.
     2. Click **Import Directly to AniList** in Step 2.
     3. Authorize your `AniList` account when prompted.
     4. Missing manga are added as **Reading**; existing entries are skipped.
  2. `02` **MyAnimeList & Mangafire** (`guide-header mal`, `Direct MAL XML`) — steps referencing `https://myanimelist.net/import.php` and `https://mangafire.to/user/list/import`:
     1. Click **Verify with AniList** in Step 1.
     2. Download the **MAL XML** file from Step 2.
     3. For MyAnimeList: open `MAL Import` and upload the XML.
     4. For Mangafire: open `Mangafire Import`, choose **MyAnimeList**, and upload the XML.
  3. `03` **Comix** (`guide-header comix`, `MangaUpdates .txt`) — steps referencing `https://comix.to/user/bookmarks?tab=import`:
     1. Click **Verify with MangaUpdates** in Step 1.
     2. Download **MangaUpdates Links** (`.txt`).
     3. Open `Comix Import`.
     4. Select **File**, upload the `.txt`, check **Merge**, and import.

### 1.9 Footer (`<footer class="footer">`)
- `max-width: 1280px; margin: 4rem auto 0; padding: 2rem; border-top: 1px solid var(--border); text-align: center;`.
- Line 1: `TsunSync © 2026` (`11px`, uppercase, `letter-spacing: 0.14em`, `--muted`).
- Line 2: `...not affiliated with WeebCentral, AniList, MAL, or MangaUpdates. I just organize things.` (`10px`, italic, `--blush`, `opacity: 0.78`, `margin-top: 0.35rem`).

### 1.10 Responsive Breakpoints
- **`>= 1400px`:** `.results-section`, `.guides-section`, `.section-divider`, `.footer` expand to `max-width: 1320px`; `.subscriptions-grid` uses `repeat(auto-fill, minmax(156px, 1fr))`.
- **`769px – 1399px`:** `max-width: 1280px`, `padding: 0 2rem`; 3-col `.guides-grid`, 2-col `.pipeline-grid`, `.subscriptions-grid` `minmax(144px, 1fr)`.
- **`<= 768px`:** `padding: 0 1.25rem`; `header` `padding: 0 1.25rem`; `.hero` `padding: 3rem 1.25rem 2rem`; `.input-wrapper` `flex-direction: column`; `#extractBtn` `width: 100%`; `.guides-grid` `1fr`; `.pipeline-grid` `1fr`; `.verify-grid` `1fr`; `.library-toolbar` stacks search full-width; Review Modal switches to 2-row cards (Section 3.3).
- **`<= 640px`:** `.logo` `font-size: 1.4rem`; `.logo-blush` `display: none`; `.header-link` / `.theme-toggle` `padding: 5px 9px; font-size: 10px;`; `.subscriptions-grid` `repeat(auto-fill, minmax(105px, 1fr))`; `.toast-container` `left: 1rem; right: 1rem; max-width: none;`.
- **`<= 420px`:** `.divider-sub` `display: none`; `.subscriptions-grid` `repeat(3, minmax(0, 1fr)); gap: 8px;`; `.subscription-info` `padding: 0.5rem;`; `.subscription-title` `font-size: 11px;`; `.stats` `grid-template-columns: repeat(2, minmax(0, 1fr));`.

---

## 2. `public/helpers.js`, Pipeline, Stats, Library Browsing & Recovery

### 2.1 Pure Module Contract (`public/helpers.js`)
Zero DOM, zero `window`/`document`/`localStorage`/`sessionStorage`, zero network calls.

#### Constants
- `export const PAGE_SIZE = 60;`
- `export const REVIEW_SCORE_THRESHOLD = 0.9;`
- `export const PROFILE_PATH_RE = /^\/users\/([A-Za-z0-9_-]+)\/profiles(?:\/.*)?$/;`
- `export const VALID_TARGETS = Object.freeze(['anilist', 'mangaupdates']);`
- `export const VALID_FILTERS = Object.freeze(['all', 'matched', 'review', 'unmatched', 'mal']);`
- `export const VALID_SORTS = Object.freeze(['original', 'az', 'za', 'score-asc']);`

#### 1. `isValidProfileUrlInput(raw)`
Mirrors `src/utils/scraper.js:33-62`.
- **Returns:** `{ ok: boolean, userId: string | null, normalizedUrl: string | null, reason: string | null }`
- **Exact cases:**
  - `typeof raw !== 'string'` or `!raw.trim()` → `{ ok: false, userId: null, normalizedUrl: null, reason: 'Profile URL is required.' }`
  - Trims input; if `!/^https?:\/\//i.test(trimmed)`, prepends `'https://'`.
  - `new URL(candidate)` throws → `{ ok: false, userId: null, normalizedUrl: null, reason: 'Enter a valid URL like https://weebcentral.com/users/{id}/profiles.' }`
  - `hostname.toLowerCase()` not in `['weebcentral.com', 'www.weebcentral.com']` → `{ ok: false, userId: null, normalizedUrl: null, reason: 'URL must be on weebcentral.com.' }`
  - `pathname` fails `PROFILE_PATH_RE` → `{ ok: false, userId: null, normalizedUrl: null, reason: 'Expected format: https://weebcentral.com/users/{id}/profiles.' }`
  - Valid → `{ ok: true, userId: match[1], normalizedUrl: 'https://weebcentral.com/users/' + match[1] + '/profiles', reason: null }`

#### 2. `getSubscriptionMatchState(sub, target)`
- **Returns:** `'pending' | 'matched' | 'review' | 'unmatched'`
- **Exact decision order:**
  1. `!VALID_TARGETS.includes(target)` → `'pending'`.
  2. `p = target === 'anilist' ? 'al' : 'mu'`.
  3. `id = sub?.[`${p}_id`]`.
  4. `id === undefined` → `'pending'`.
  5. `!Number.isInteger(id) || id <= 0` → `'unmatched'` (handles `null`, `0`, negatives, strings, and entries rejected via `store.rejectSessionMatches`, which sets both `al_id` and `al_id_mal` to `null` per `src/utils/store.js:499-506`).
  6. `matchType = sub?.[`${p}_match_type`]`.
  7. `rawScore = sub?.[`${p}_score`]`; `score = typeof rawScore === 'number' && Number.isFinite(rawScore) ? rawScore : 0`.
  8. `matchType !== 'exact' && score < REVIEW_SCORE_THRESHOLD` → `'review'` (matches `0.85 / fuzzy` ambiguous-synonym entries and legacy `< 0.9` threshold).
  9. Else → `'matched'` (covers `exact` and high-confidence `fuzzy >= 0.9`).

#### 3. `resolveActiveViewTarget(enrichment, currentTarget)`
- `alDone = enrichment?.anilist?.status === 'complete'`.
- `muDone = enrichment?.mangaupdates?.status === 'complete'`.
- If `currentTarget === 'anilist' && alDone` → `'anilist'`.
- If `currentTarget === 'mangaupdates' && muDone` → `'mangaupdates'`.
- Else if `alDone` → `'anilist'`.
- Else if `muDone` → `'mangaupdates'`.
- Else → `null`.

#### 4. `computeLibraryStats(subscriptions = [], enrichment = {}, viewTarget = null)`
Always evaluates the **full** `subscriptions` array (never filtered or paginated):
```js
{
  total: number,            // subscriptions.length
  alComplete: boolean,      // enrichment?.anilist?.status === 'complete'
  muComplete: boolean,      // enrichment?.mangaupdates?.status === 'complete'
  alMatchedIds: number,     // count with integer al_id > 0 (includes matched + review)
  alMalUnique: number,      // distinct positive integer al_id_mal (matches exportToMalXml deduplication!)
  alMalEntries: number,     // raw rows with positive integer al_id_mal
  muMatchedIds: number,     // count with integer mu_id > 0 (includes matched + review)
  activeTarget: 'anilist' | 'mangaupdates' | null, // via resolveActiveViewTarget
  activeMatched: number,    // state === 'matched' for activeTarget (strictly excludes review)
  activeReview: number,     // state === 'review' for activeTarget
  activeUnmatched: number   // state === 'unmatched' for activeTarget
}
```
- **Invariant** when all rows are enriched for `activeTarget`: `activeMatched + activeReview + activeUnmatched === total` (stray `'pending'` items are excluded from those 3 counts).
- **`alMalUnique` vs `alMalEntries`:** `MAL IDs Ready` stat card displays `alMalUnique` (matching the exact `<manga>` entry count in `MAL XML`). If `alMalEntries !== alMalUnique`, its tooltip appends ` (${alMalEntries} rows)` so users understand why clicking it shows more cards if two titles mapped to the same MAL ID.

#### 5. `filterAndSortSubscriptions(subscriptions = [], opts = {})`
- `opts = { query: '', filter: 'all', sort: 'original', viewTarget: null }` (invalid `filter`/`sort` fall back to `'all'`/`'original'`).
- Never mutates `subscriptions`.
- Step 1: map to `{ sub, index }` preserving original server order.
- Step 2 (Query): `q = String(opts.query ?? '').trim().toLowerCase()`; if non-empty, keep row if lowercased `sub.title`, `sub.al_title`, or `sub.mu_title` includes `q`.
- Step 3 (Filter):
  - `'all'` → keep all rows.
  - `'mal'` → keep rows with `Number.isInteger(sub?.al_id_mal) && sub.al_id_mal > 0`.
  - `'matched'` / `'review'` / `'unmatched'` → if `!opts.viewTarget`, keep all rows; else keep rows where `getSubscriptionMatchState(sub, opts.viewTarget) === opts.filter`.
- Step 4 (Sort):
  - `'original'` → `a.index - b.index`.
  - `'az'` → `String(a.sub?.title ?? '').localeCompare(String(b.sub?.title ?? ''), undefined, { sensitivity: 'base' }) || (a.index - b.index)`.
  - `'za'` → reverse `localeCompare`, tie-break `a.index - b.index`.
  - `'score-asc'` → if `!opts.viewTarget`, `a.index - b.index`; else key is numeric score `0..1` for `'review'`/`'matched'` (ascending so lowest-confidence matches surface first) and `Infinity` for `'unmatched'`/`'pending'` (grouped last), tie-break `a.index - b.index`.
- **Returns:** `Array<{ sub: object, index: number }>`.

#### 6. `getCoverMonogram(title)`
- Trims `String(title ?? '')`, returns first `/[A-Za-z0-9]/` match uppercased, else `'?'`.

#### 7. `truncateUserId(userId)`
- If `!userId || typeof userId !== 'string'` → `''`.
- If `userId.length <= 16` → `userId`.
- Else → `${userId.slice(0, 8)}…${userId.slice(-4)}`.

#### 8. `formatMediaKind(raw)`
- Maps `'MANGA' → 'Manga'`, `'ONE_SHOT' → 'One Shot'`, `'NOVEL' → 'Novel'`, `'MANHWA' → 'Manhwa'`, `'MANHUA' → 'Manhua'`.
- Empty / null / undefined / non-string → `'Manga'`.
- Any other string → `raw.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase())`.

#### 9. `updateEtaSamples(samples, nowMs, current, total)` / `computeSmoothedEta(samples, current, total)` / `formatEta(seconds)`
- `updateEtaSamples`: appends `{ t: nowMs, c: current }` **only** when `samples.length === 0 || current > samples[samples.length - 1].c` (and `Number.isFinite(nowMs)` and `Number.isFinite(current)`); returns a new array sliced to the last **6** samples.
- `computeSmoothedEta`: returns `null` if `!Number.isInteger(total) || total <= 0 || current >= total || samples.length < 3`; calculates `dtSec = (last.t - first.t) / 1000`, `dc = last.c - first.c`; returns `null` if `dtSec <= 0 || dc <= 0`; else `Math.max(0, Math.ceil((total - current) / (dc / dtSec)))`.
- `formatEta`:
  - `seconds === null || !Number.isFinite(seconds)` → `'Estimating...'`
  - `seconds <= 0` → `'Almost done...'`
  - `seconds < 15` → `'< 15s left'`
  - `seconds < 60` → `'~${Math.ceil(seconds / 5) * 5}s left'`
  - `seconds >= 60` → `m = Math.floor(seconds / 60)`, `s = seconds % 60`; returns `s > 0 ? '~' + m + 'm ' + s + 's left' : '~' + m + 'm left'`

---

### 2.2 Results Section Bands & DOM Skeleton (`#resultsSection`)
Container: `max-width: 1280px; margin: 0 auto; padding: 0 2rem;`.

1. **Top Bar (`.results-topbar`):**
   - Flex row (`justify-content: space-between; align-items: baseline; flex-wrap: wrap; gap: 0.75rem; margin-bottom: 1.5rem;`).
   - Left (`.results-identity`): `<h2 class="results-heading">Extracted Library</h2>` (`Cormorant Garamond`, `1.85rem`, `300`) + `<span id="profileIdBadge" class="profile-badge" title=""></span>` (`10px` mono, `1px solid var(--border)`, `padding: 2px 8px`, displays `truncateUserId(state.userId)`).
   - Right: `<button type="button" id="startOverBtn" class="btn-ghost">New Profile</button>` (hover: `--blush` border & text).

2. **Dynamic Clickable Stats Strip (`#statsStrip`, `role="group" aria-label="Library statistics"`):**
   - `display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 0.75rem; margin-bottom: 2.25rem;`.
   - Stat button styling: `background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 1rem 1.25rem; text-align: left; cursor: pointer; transition: all var(--transition);`. `.active` → `border-color: var(--accent); background: color-mix(in srgb, var(--accent) 8%, var(--surface));`.
   - `.stat-label`: `10px`, uppercase, `letter-spacing: 0.14em`, `--muted`. `.stat-value`: `Cormorant Garamond`, `2rem`, `font-weight: 300`, `line-height: 1.1`, `tabular-nums`.

   | Stat Card | ID / `data-stat` | Visible When | Value / Accent | Click Action |
   |---|---|---|---|---|
   | `Total Found` | `id="totalCount"` (`data-stat="all"`) | Always | `stats.total` | `filter = 'all'` |
   | `AniList Matched` | `data-stat="al-matched"` | `alComplete` | `stats.alMatchedIds` | `viewTarget = 'anilist'`, `filter = 'matched'` |
   | `MAL IDs Ready` | `data-stat="mal"` | `alComplete` | `stats.alMalUnique` (tooltip notes raw rows if `!==`) | `viewTarget = 'anilist'`, `filter = 'mal'` |
   | `MU Matched` | `data-stat="mu-matched"` | `muComplete` | `stats.muMatchedIds` | `viewTarget = 'mangaupdates'`, `filter = 'matched'` |
   | `Needs Review` | `data-stat="review"` | `alComplete \|\| muComplete` | `stats.activeReview` (`--warn-fg` when `> 0`) | `filter = 'review'` |
   | `Unmatched` | `data-stat="unmatched"` | `alComplete \|\| muComplete` | `stats.activeUnmatched` (`--blush` when `> 0`) | `filter = 'unmatched'` |

   - Click handler resets `visibleLimit = PAGE_SIZE`, re-renders library, and calls `elements.libraryControls?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })` only if scrolled above it.

3. **Horizontal Workflow Pipeline (`.pipeline-wrap`):**
   - **Step indicator bar (`.pipeline-steps`, `aria-label="Workflow steps"`):**
     - `display: flex; align-items: center; gap: 1rem; margin-bottom: 1rem;`.
     - `#pipeStepVerify`: `01 Verify` (`.active` when extracted and neither complete; `.done` with `✓ ` prefix and `--accent` text when `alComplete || muComplete`).
     - `.pipeline-connector`: `flex: 1; height: 1px; background: var(--border);`.
     - `#pipeStepExport`: `02 Import / Export` (`.locked` `--muted` until verified; `.active` `--text` once unlocked; `.done` `--accent` with `✓ ` prefix when `importStatus?.status === 'complete'`).
   - **Panels grid (`#pipelineGrid`, `.pipeline-grid.single-col`):**
     - `display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1.25rem; margin-bottom: 3rem;`.
     - `.single-col` (toggled in JS whenever `#step2Group.classList.contains('hidden')`): `grid-template-columns: 1fr;`.
     - **Step 1 (`#step1Group`, `.export-group`):**
       - Heading: `<span class="step-num">01</span> Step 1: Smart Verification` (`border-bottom: 1px solid var(--border); padding-bottom: 0.75rem; margin-bottom: 1rem;`).
       - `.verify-grid` (`repeat(2, minmax(0, 1fr))`, `gap: 0.75rem`):
         - `<button class="btn-export primary" type="button" data-target="anilist">` → `Verify with AniList` / `Needed for AniList, MAL XML & Mangafire`
         - `<button class="btn-export" type="button" data-target="mangaupdates">` → `Verify with MangaUpdates` / `Needed for Comix (.txt links)`
     - **Step 2 (`#step2Group`, `.export-group.hidden`):**
       - Heading: `<span class="step-num">02</span> Step 2: Import or Download`.
       - `.export-actions` (vertical flex, `gap: 0.65rem`):
         - `#anilistImportBtn` (`.btn-export.primary`)
         - `#downloadMalXmlBtn` (`.btn-export`, `data-file="malXml"`)
         - `#downloadMuTxtBtn` (`.btn-export`, `data-file="muTxt"`)
         - Simple List (`.btn-export`, `data-file="plainTxt"`)
       - `#importBanner` (`.import-banner.hidden`, `role="status"`, `aria-live="polite"`).

### 2.3 Complete `syncActionButtons()` Truth Matrix
Runs after `loadConfig`, `loadCompletedSession`, `restoreSavedSession`, `restoreSessionAfterOAuth`, `finalizeEnrichment`, `startAniListImport` start/end, `startEnrichment` start/error, and Review Modal confirm:

| Control | Enabled When | Class / Exact Label Behavior |
|---|---|---|
| `[data-target="anilist"]` | `subscriptions.length > 0 && !isImporting && !isOtherEnriching` | `alComplete` → `.verified` (`--ok-bg`/`--ok-border`/`--ok-fg`), title `✓ Verify with AniList (Verified)` |
| `[data-target="mangaupdates"]` | `subscriptions.length > 0 && !isImporting && !isOtherEnriching` | `muComplete` → `.verified`, title `✓ Verify with MangaUpdates (Verified)` |
| `#step2Group` | Visible iff `alComplete \|\| muComplete` | Also toggles `.single-col` on `#pipelineGrid` |
| `#anilistImportBtn` | `anilistOAuthEnabled && alComplete && alMatchedIds > 0 && !isImporting && !isAnyEnriching` | Sub-label:<br>• `!anilistOAuthEnabled` → `"OAuth not configured on this server"`<br>• `!alComplete` → `"Run Verify with AniList first"`<br>• `alMatchedIds === 0` → `"0 matched AniList titles to import"`<br>• `isImporting` → `"Import running..."`<br>• Ready → `"1-Click OAuth • ${alMatchedIds} ready (skip existing)"` |
| `#downloadMalXmlBtn` | `alComplete && alMalUnique > 0` | Sub-label: `alComplete && alMalUnique === 0 ? "0 entries with MAL IDs" : "For MyAnimeList & Mangafire (.xml)"` |
| `#downloadMuTxtBtn` | `muComplete && muMatchedIds > 0` | Sub-label: `muComplete && muMatchedIds === 0 ? "0 matched MangaUpdates links" : "For Comix (.txt file)"` |
| `.btn-export[data-file="plainTxt"]` | `subscriptions.length > 0` | Always enabled once results exist |
| `#librarySort option[value="score-asc"]` | `alComplete \|\| muComplete` | Disabled otherwise; resets `state.sort = 'original'` if disabled while selected |
| `#viewTargetToggle` | Visible iff `alComplete && muComplete` | Hidden otherwise; active target chosen via `resolveActiveViewTarget` |

*(Where `isAnyEnriching` = either target has `status === 'enriching'`; `isOtherEnriching` = opposite target has `status === 'enriching'`.)*

### 2.4 Library Toolbar, State Transitions, Poster Cards & Pagination
- **Divider:** `LIBRARY` | `────────` | `<span id="libraryMetaCount">Showing 0 of 0</span>` (`tabular-nums`). When filtered (`filtered.length < total`), displays `Showing ${shown.length} of ${filtered.length} (${total} total)`.
- **Empty profile (`subscriptions.length === 0`):** hides `#libraryControls`, `#loadMoreBar`, extra stats (keeps `Total Found: 0`); disables Step 1 buttons; renders `#libraryEmpty` with `"No subscriptions found."`, `"...this profile doesn't have any public manga subscriptions yet."`, and `"Try Another Profile"` button wired to `startOver()`.
- **Toolbar (`#libraryControls`, `.library-toolbar`):**
  - `display: flex; flex-wrap: wrap; gap: 0.75rem; align-items: center; justify-content: space-between; margin-bottom: 1.5rem;`.
  - `#librarySearch` (`type="search"`, `class="library-search"`, `placeholder="Filter titles..."`, `aria-label="Filter subscriptions by title"`): `min-width: 200px; flex: 1 1 220px; max-width: 320px;`, instant client-side filtering on `input`.
  - `#filterChips` (`.filter-chips`, `role="group"`, `aria-label="Filter by match status"`, `display: flex; flex-wrap: wrap; gap: 0.4rem;`):
    - Always: `All (${total})` (`data-filter="all"`).
    - When `alComplete || muComplete`: `Matched (${stats.activeMatched})`, `Needs Review (${stats.activeReview})`, `Unmatched (${stats.activeUnmatched})`.
    - When `state.filter === 'mal'`: adds active removable chip `MAL IDs (${stats.alMalEntries}) ×` (`data-filter="mal"`).
  - `#viewTargetToggle` (`.target-toggle.hidden`, `role="group"`, `aria-label="Badge and filter target"`): `AniList` | `MangaUpdates` buttons (shown iff both targets complete).
  - `#librarySort` (`.sort-select`, `aria-label="Sort subscriptions"`): `original` (`Original Order`), `az` (`Title A → Z`), `za` (`Title Z → A`), `score-asc` (`Lowest Score First`).

- **State Transition Table:**

  | Action | `viewTarget` | `filter` | `sort` | `searchQuery` | `visibleLimit` |
  |---|---|---|---|---|---|
  | Type in `#librarySearch` | unchanged | unchanged | unchanged | new value | reset to `60` |
  | Click chip (`all`/`matched`/`review`/`unmatched`) | unchanged | clicked | unchanged | unchanged | reset to `60` |
  | Click `MAL IDs ×` chip | unchanged | `'all'` | unchanged | unchanged | reset to `60` |
  | Change `#librarySort` | unchanged | unchanged | new value | unchanged | reset to `60` |
  | Switch `viewTargetToggle` | new target | unchanged (`'all'` if switching to `'mangaupdates'` while `'mal'`) | unchanged | unchanged | reset to `60` |
  | Click `#loadMoreBtn` | unchanged | unchanged | unchanged | unchanged | `+= 60` |
  | Click `#showAllBtn` | unchanged | unchanged | unchanged | unchanged | `filtered.length` |
  | Click `Reset Filters` | unchanged | `'all'` | `'original'` | `''` | reset to `60` |
  | Enrichment finishes on `target` | `target` | `'all'` | unchanged | unchanged | reset to `60` |
  | Confirm Review Modal rejections | unchanged | unchanged | unchanged | unchanged | unchanged |

- **Poster Grid (`#subscriptionsList`, `.subscriptions-grid`):**
  - Rendered via `DocumentFragment` (zero `innerHTML`).
  - Staggered entrance animation: `card.style.animationDelay = `${Math.min(i, 18) * 20}ms`` (capped at card index 18 so 656 items never stall).
  - Hover: `border-color: var(--accent); transform: translateY(-4px); box-shadow: var(--card-shadow);`.
  - **Card DOM anatomy:**
    ```text
    div.subscription-card[role="link" tabIndex="0" aria-label="<title>"]  (role/tabIndex iff safeLink exists)
      div.card-cover  (aspect-ratio: 2/3, background: var(--surface2))
        img.subscription-image.img-loading[loading="lazy" src=safeImg alt="<title>"]
          --on load: swap img-loading -> img-loaded
          --on missing URL or onerror: remove img, append div.cover-fallback:
            span.cover-monogram ("<getCoverMonogram(title)>", Cormorant Garamond 2.6rem --muted)
            span.cover-fallback-label ("NO COVER", DM Mono 9px uppercase 0.16em --muted)
      div.subscription-info  (padding: 0.65rem 0.7rem)
        div.subscription-title[title="<title>"]  (12px, 2-line clamp)
        div.card-badges  (rendered iff alComplete || muComplete)
          [AL badge] [MAL badge?] [MU badge]
    ```
  - **Exact badge rules** (external URLs guarded via `safeHttpUrl`; missing/invalid URL renders `<span>` instead of `<a>`; badge `<a>` stops `click` and `keydown` propagation so clicking a badge opens only that platform):
    - `alComplete`:
      - `'matched'` → `<a class="badge badge-ok" href=safeAlUrl target="_blank" rel="noopener noreferrer" title="AniList: ${al_title} (${pct}%)">AL</a>`
      - `'review'` → `<a class="badge badge-warn" ... title="Review: ${al_title} (${pct}%)">REVIEW</a>`
      - `'unmatched'` → `<span class="badge badge-err" title="No AniList match">MISS</span>`
      - `Number.isInteger(sub.al_id_mal) && sub.al_id_mal > 0` → `<span class="badge badge-muted" title="MAL ID ${sub.al_id_mal} (included in MAL XML)">MAL</span>`
    - `muComplete`:
      - `'matched'` → `<a class="badge badge-ok" href=safeMuUrl target="_blank" rel="noopener noreferrer" title="MangaUpdates: ${mu_title} (${pct}%)">MU</a>`
      - `'review'` → `<a class="badge badge-warn" ... title="Review: ${mu_title} (${pct}%)">MU?</a>`
      - `'unmatched'` → `<span class="badge badge-err" title="No MangaUpdates match">MU–</span>`
  - **Card keyboard rule:** on `keydown`, ignore if `e.target !== card`; on `Enter` or `Space` (`e.preventDefault()` on Space), open `safeLink` via `window.open(safeLink, '_blank', 'noopener,noreferrer')`.
- **Empty filter state (`filtered.length === 0`):** `#libraryEmpty` shows serif `"Nothing here."`, blush `"...I checked all ${total} titles, okay? Try clearing your filters."`, and `"Reset Filters"` button.
- **Pagination bar (`#loadMoreBar`):** hidden when `filtered.length <= state.visibleLimit`. Shows:
  - `#loadMoreBtn` (`.btn-outline`): `Show ${Math.min(60, remaining)} more (${remaining} remaining)`
  - `#showAllBtn` (`.btn-ghost`): `Show all (${filtered.length})`

### 2.5 `state`, `elements` Map, `sessionStorage` Recovery & `"New Profile"` Reset
- **`state`:**
  ```js
  const state = {
    sessionId: null,
    userId: null,
    subscriptions: [],
    enrichment: {},
    importStatus: null,
    anilistConnected: false,
    anilistOAuthEnabled: false,
    isExtracting: false,
    isImporting: false,
    viewTarget: null,
    searchQuery: '',
    filter: 'all',
    sort: 'original',
    visibleLimit: PAGE_SIZE,
    scrapePollTimer: null,
    enrichPollTimer: null,
    importPollTimer: null
  };
  ```
- **Cached DOM refs (`elements`):**
  `siteHeader`, `themeToggle`, `form`, `urlInput`, `clearUrlBtn`, `urlValidationHint`, `extractBtn`, `progressContainer`, `progressFill`, `progressText`, `errorBanner`, `errorBannerText`, `errorBannerClose`, `resultsSection`, `profileIdBadge`, `startOverBtn`, `statsStrip`, `totalCount`, `pipeStepVerify`, `pipeStepExport`, `pipelineGrid`, `step1Group`, `step2Group`, `anilistImportBtn`, `downloadMalXmlBtn`, `downloadMuTxtBtn`, `importBanner`, `libraryControls`, `librarySearch`, `filterChips`, `viewTargetToggle`, `librarySort`, `libraryMetaCount`, `subscriptionsList`, `libraryEmpty`, `loadMoreBar`, `loadMoreBtn`, `showAllBtn`, `enrichModal`, `enrichModalTitle`, `enrichModalDesc`, `enrichModalCaption`, `enrichmentFill`, `enrichmentCount`, `enrichmentEta`, `importModal`, `importModalTitle`, `importFill`, `importCount`, `importEta`, `importAdded`, `importSkipped`, `importFailed`, `reviewModal`, `reviewModalTitle`, `reviewModalClose`, `reviewSearch`, `reviewSelectAllBtn`, `reviewDeselectAllBtn`, `reviewUncheckLowBtn`, `reviewCounter`, `reviewList`, `confirmReviewBtn`, `toastContainer`.
- **`sessionStorage` key:** `'tsun_sync_session_id'` (every read/write/remove wrapped in `try/catch`).
  - Written when `POST /api/extract` returns `202` with `sessionId` and when `restoreSessionAfterOAuth` gets `200`.
- **Startup order (`DOMContentLoaded`):**
  1. `setupEventListeners()` + `syncThemeButton()` + scroll listener.
  2. `await loadConfig()`.
  3. If `window.location.search` has `sessionId` or `anilist`: strip query via `window.history.replaceState({}, '', window.location.pathname)`, call `await restoreSessionAfterOAuth(sessionIdParam, anilistParam)` (do not fall through to `sessionStorage`).
  4. Else if `sessionStorage.getItem('tsun_sync_session_id')` matches `UUID_RE`: call `await restoreSavedSession(savedId)`.
- **`restoreSavedSession(savedId)` decision tree:**
  - `GET /api/session/${savedId}` via `readJsonSafe(res)`.
  - Network error, `!res.ok`, or `data.status === 'error'` → silently delete `tsun_sync_session_id`, stay on clean landing hero (no error banner).
  - `status === 'queued' || status === 'scraping'` → set `state.sessionId`, `state.userId`, `state.isExtracting = true`, `updateUIState('extracting')`, `setExtractProgress(data)`, `startScrapePolling(savedId)`.
  - `status === 'ready' || status === 'enriching' || status === 'complete'` → hydrate `state`, set `state.viewTarget = resolveActiveViewTarget(state.enrichment, null)`, `updateUIState('success')`, `displayResults(true)` (no scroll jump). Then:
    - If `enrichment.anilist?.status === 'enriching'` → open `#enrichModal` for `'anilist'` & resume `startEnrichPolling('anilist')`.
    - Else if `enrichment.mangaupdates?.status === 'enriching'` → open `#enrichModal` for `'mangaupdates'` & resume `startEnrichPolling('mangaupdates')`.
    - If `import.anilist?.status === 'importing'` → set `state.isImporting = true`, open `#importModal` & resume `startImportPolling()`.
- **`restoreSessionAfterOAuth(sessionId, anilistParam)`:**
  - Fetches `GET /api/session/${sessionId}` via `readJsonSafe(res)`, hydrates `state`, saves `sessionId` to `sessionStorage`, sets `state.viewTarget = resolveActiveViewTarget(state.enrichment, null)`, calls `displayResults(true)` + smooth scroll to `#resultsSection` (`block: 'start'`).
  - `anilistParam === 'connected'` → clears `#errorBanner` and immediately invokes `startAniListImport()`.
  - `denied` → `setErrorBanner('AniList authorization was cancelled.')`.
  - `expired` → `setErrorBanner('AniList authorization expired. Click Import Directly to AniList to try again.')`.
  - `error` → `setErrorBanner('Could not complete AniList sign-in. Please try again.')`.
- **`handleVerifyClick(e)` guards:**
  - Rejects with toast if `subscriptions.length === 0`, `state.isImporting`, or `isOtherEnriching`.
  - If `checkEnrichmentStatus(target) === 'complete'`, refreshes session, sets `state.viewTarget = target`, runs `syncActionButtons()` + `renderLibrary()`, shows toast `"${label} verification already complete!"`.
- **`startOver()` (`#startOverBtn`):**
  1. Calls `stopScrapePolling()`, `stopEnrichPolling()`, `stopImportPolling()`.
  2. Clears `sessionStorage.removeItem('tsun_sync_session_id')` inside `try/catch`.
  3. Resets all transient `state` fields (preserving `state.anilistOAuthEnabled` and theme).
  4. Clears `#profileUrl`, `#urlValidationHint` (restores default muted text), `#librarySearch`, `#errorBanner`, `#importBanner`, `#subscriptionsList`, `#libraryEmpty`; resets `#librarySort` to `'original'`; hides `#resultsSection`, `#step2Group`, `#progressContainer`, `#loadMoreBar`, `#viewTargetToggle`, `#clearUrlBtn`.
  5. Calls `updateUIState('idle')`, focuses `#profileUrl`, scrolls window to `top: 0` smoothly.

---

## 3. Modals, Focus/Scroll Locking, ETA, Review Table, Toasts, Errors, Security & Tests

### 3.1 Modal Infrastructure, Scroll Locking & Focus Trap
- Shared `.modal-overlay`: `position: fixed; inset: 0; background: var(--overlay-bg); backdrop-filter: blur(6px); z-index: 600; display: flex; align-items: center; justify-content: center; padding: 1.5rem;`.
- Backdrop clicks **never** close any modal.
- `syncBodyModalLock()`: checks live DOM (`#enrichModal`, `#importModal`, `#reviewModal` without `.hidden`) and toggles `document.body.classList.toggle('modal-open', anyOpen)` so `#enrichModal → #reviewModal` transitions never flicker or double-lock.
- All 3 dialogs carry `role="dialog" aria-modal="true" aria-labelledby="<titleId>"`. Title headings carry `tabindex="-1"` for initial screen-reader focus announcement on non-interactive progress modals.
- `trapFocusInModal(modalEl, event)`: on `Tab` / `Shift+Tab` inside `#reviewModal`, collects visible enabled focusable descendants (`a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])`, filtered by `el.offsetParent !== null`), wrapping last → first on `Tab` and first → last on `Shift+Tab`.
- Focus restoration: saves `lastFocusEl = document.activeElement` before opening `#reviewModal`; restores on close if `document.contains(lastFocusEl) && !lastFocusEl.disabled`, else focuses `#step2Group button:not([disabled])` (or `#startOverBtn`).

### 3.2 Blocking Progress Modals (`#enrichModal`, `#importModal`) & Resilient Polling
Neither progress modal closes on `Esc` or backdrop click.
- **`#enrichModal`:**
  - `#enrichModalTitle` (`tabindex="-1"`): `"Verifying with AniList..."` or `"Verifying with MangaUpdates..."`.
  - `#enrichModalDesc`: `"Finding best matches on AniList (resolving AniList & MAL IDs)."` or `"Finding best matches on MangaUpdates."`.
  - `#enrichmentFill` (`2px` hairline progress bar), `#enrichmentCount` (`"Starting..."` → `"Processing ${current}/${total}"`), `#enrichmentEta` (`"Estimating..."` → `formatEta(...)`).
  - `#enrichModalCaption` (`.modal-caption`, blush italic `10px`): shown only when `target === 'anilist'` — `"Cached titles finish instantly; new AniList titles run ~28/min."`.
- **`#importModal`:**
  - `#importModalTitle` (`tabindex="-1"`): `"Importing to AniList..."`.
  - Description: `"Adding missing titles as Reading while skipping existing ones."`.
  - `#importFill`, `#importCount` (`"Starting 0/0"` → `"Processing ${current}/${total}"`), `#importEta` (`"Estimating..."` → `formatEta(...)`; if `total === 0`, width `100%` and `"Almost done..."`).
  - `.import-stats` (`repeat(3, 1fr)`, `border-top: 1px solid var(--border); padding-top: 0.75rem; margin-top: 0.75rem;`, `tabular-nums`, `11px` uppercase): `#importAdded` (`--ok-fg` when `> 0`), `#importSkipped` (`--muted`), `#importFailed` (`--err-fg` when `> 0`).
- **Polling resilience (`1000ms` interval):**
  - Per-timer `inFlight` boolean prevents overlapping ticks (including after background tab throttling wakes up).
  - Per-timer `consecutiveErrors` counter (`MAX_POLL_ERRORS = 3`): thrown network errors retry silently on ticks 1 and 2, and stop + report error on tick 3. Any `res.ok` resets `consecutiveErrors = 0`. HTTP `404` stops immediately (zero retry) and clears `tsun_sync_session_id`.
  - Fresh `etaSamples = []` per poll start, updated via `updateEtaSamples` → `computeSmoothedEta` → `formatEta`.
- **Enrichment completion transition:** calls `stopEnrichPolling()` **before** hiding `#enrichModal`, sets `state.viewTarget = target`, `state.filter = 'all'`, `state.visibleLimit = PAGE_SIZE`, calls `await checkReviewNeeded(target)` (falls back to `finalizeEnrichment(target)` with warning toast if refresh fails), hides `#enrichModal`, runs `syncBodyModalLock()`.
- **Import completion banner severity:**
  - `failed === 0` → `.import-banner` (`--ok-*`).
  - `failed > 0 && (added > 0 || skipped > 0)` → `.import-banner.warning` (`--warn-*`), `"AniList import complete with errors: Added ${added}, Skipped ${skipped} existing, Failed ${failed}."`.
  - `failed > 0 && added === 0 && skipped === 0` → `.import-banner.error` (`--err-*`).

### 3.3 Upgraded Review Modal (`#reviewModal`)
- `.modal-content.review-modal-content`: `max-width: 1000px; width: 95%; height: min(82vh, 800px); padding: 0; display: flex; flex-direction: column; overflow: hidden; background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius);`.
- **Pinned top (`.review-top`, `flex-shrink: 0; padding: 1.25rem 1.5rem 1rem; border-bottom: 1px solid var(--border);`):**
  - Header row: `<h3 id="reviewModalTitle" class="modal-title" tabindex="-1">Review Matches</h3>` + `<button type="button" id="reviewModalClose" class="modal-close" aria-label="Close review and keep current matches">×</button>` (`90deg` rotate on hover).
  - Description: `Some titles had low-confidence or ambiguous matches. Uncheck any wrong match to skip it.`
  - `.review-toolbar`:
    - `#reviewSearch` (`type="search"`, placeholder `"Filter review list..."`, `aria-label="Filter matches to review"`).
    - Bulk buttons (`.btn-ghost-sm`, `title="Applies to all review items"`): `#reviewSelectAllBtn` (`Select All`), `#reviewDeselectAllBtn` (`Deselect All`), `#reviewUncheckLowBtn` (`Uncheck < 70%`).
    - `#reviewCounter` (`aria-live="polite"`, `tabular-nums`, `--accent`): `Keeping ${kept} of ${items.length}`.
- **Pinned column header (`.review-header`, `flex-shrink: 0;`):** `grid-template-columns: 44px minmax(0, 1fr) 28px minmax(0, 1fr) 110px; gap: 0.85rem; padding: 0.65rem 1.25rem; background: var(--surface2); border-bottom: 1px solid var(--border); font-size: 10px; text-transform: uppercase; letter-spacing: 0.12em; color: var(--muted);` (`Keep` | `Original Title` | `` | `Matched Result` | `Score`).
- **Scrollable body (`#reviewList`, `flex: 1; overflow-y: auto; background: var(--bg);`):** built via `DocumentFragment` in a single append (smooth for 100+ items).
- **State map & bulk semantics:**
  - `checkedState = new Map()` keyed by original `item.index` (initialized `true` for all items). `#reviewSearch` filters rows visually without losing checkmarks on hidden indices.
  - Bulk buttons apply to **all** items in `items`: `Select All` → all `true`; `Deselect All` → all `false`; `Uncheck < 70%` → sets `false` where numeric score `< 0.7`, leaving `>= 0.7` untouched.
  - Confirming with `0` kept (all unchecked) is allowed; sends all indices to `POST /api/update` and `syncActionButtons()` afterwards cleanly disables `#downloadMalXmlBtn` / `#anilistImportBtn`.
  - Empty `#reviewSearch` match displays centered `.review-empty` (`No items match "${q}".`).
- **Row anatomy & score cues:**
  - Checkbox (`.review-checkbox`, `accent-color: var(--accent)`), original title (`.title-cell`), arrow `→` (`.arrow-cell`), match link (`.match-title`, `safeHttpUrl` guarded — renders `<span>` if invalid) + `.match-meta` (`${year} • ${formatMediaKind(kind)}`), score badge (`.match-score`).
  - Score colors: `> 0.8` → `.score-high` (`--ok-*`), `> 0.6` → `.score-med` (`--warn-*`), `<= 0.6` → `.score-low` (`--err-*`).
  - Ambiguous-synonym cue: when `target === 'anilist' && item.sub.al_match_type === 'fuzzy' && Math.abs(score - 0.85) < 0.001`, appends `<span class="score-cue" title="Multiple AniList entries shared this synonym — verify this is the right series">check</span>`.
- **Pinned footer (`.modal-actions`, `flex-shrink: 0; padding: 1rem 1.5rem; border-top: 1px solid var(--border); background: var(--surface); display: flex; justify-content: space-between; align-items: center; gap: 1rem; flex-wrap: wrap;`):**
  - Left: `.hint-text` (`Unchecked items will be excluded from matched exports.`).
  - Right: `#confirmReviewBtn` (`.btn-primary`, `"Confirm & Continue"` when `rejectedCount === 0`, `"Confirm (Reject ${rejectedCount})"` when `rejectedCount > 0`, `"Updating..."` while submitting).
- **Exact `Escape` conflict rule (Chromium `<input type="search">`) & listener hygiene:**
  - Single `document` `keydown` handler attached on open and unconditionally removed in `closeReviewModal()`.
  - `Tab` calls `trapFocusInModal(modal, e)`.
  - First `Escape` when `e.target === reviewSearch && reviewSearch.value.length > 0`: clears `#reviewSearch.value`, re-renders `#reviewList`, calls `e.preventDefault()`, keeps modal open.
  - Second `Escape` (or `Escape` elsewhere, or `#reviewModalClose` click): calls `closeReviewModal()` **without** calling `/api/update` and invokes `finalizeEnrichment(target)` so Step 2 unlocks.
  - Assigning `onclick`/`oninput` properties (or tearing down handlers inside `closeReviewModal()`) ensures reopening for target #2 never stacks duplicate handlers.
- **Mobile layout (`<= 768px`, tested down to `375px`):**
  ```css
  .review-header { display: none; }
  .review-item {
    grid-template-columns: 32px minmax(0, 1fr) auto;
    grid-template-areas:
      "check title score"
      "check match match";
    gap: 0.35rem 0.65rem;
    padding: 0.75rem 1rem;
  }
  .review-checkbox { grid-area: check; align-self: start; margin-top: 2px; }
  .title-cell { grid-area: title; white-space: normal; font-size: 12px; }
  .arrow-cell { display: none; }
  .match-cell { grid-area: match; font-size: 11px; }
  .match-cell::before { content: "→ "; color: var(--muted); }
  .score-cell { grid-area: score; align-self: start; }
  ```

### 3.4 Top-Right Stacked Toast Queue (`#toastContainer`)
- Fixed below sticky header: `position: fixed; top: calc(var(--header-h) + 12px); right: 1.5rem; z-index: 999; display: flex; flex-direction: column; gap: 0.5rem; max-width: min(380px, calc(100vw - 2rem)); pointer-events: none;` (at `<= 640px`: `left: 1rem; right: 1rem; max-width: none;`).
- Zero inline styles in `showNotification()` (`Object.assign(toast.style, ...)` removed completely).
- Classes: `.toast`, `.toast-info`, `.toast-success` (`border-color: var(--accent)`), `.toast-warning` (`--warn-border` / `--warn-fg`), `.toast-error` (`--err-border` / `--err-fg`), `.toast.leaving` (`notifOut 0.22s ease forwards`).
- Empty/whitespace messages ignored silently.
- Cap `MAX_TOASTS = 3`: cancels oldest toast's timers and removes it before appending a 4th.
- Lifetime: `4500ms` for `'error'`, `3000ms` otherwise. Click-to-dismiss cancels `autoTimer` and `removeTimer` before running `.leaving` (`220ms`, or immediate removal under `prefers-reduced-motion`).

### 3.5 Exact Banner Clear Policy & Complete Error Matrix
**Banner Clear Policy:**

| Event | `#errorBanner` | `#importBanner` |
|---|---|---|
| Submit `#extractForm` | Clear | Clear |
| Click `Verify with AniList` / `Verify with MangaUpdates` | Clear | Keep |
| Start `Import Directly to AniList` | Clear | Clear |
| Search / Filter / Sort / Toggle / Paginate | Keep | Keep |
| Click `#errorBannerClose` (`×`) | Clear | Keep |
| Click `New Profile` (`#startOverBtn`) | Clear | Clear |

**Complete Error Matrix** (every response parsed via `readJsonSafe(res)` before reading fields):

| Flow | Condition | Exact UI Behavior |
|---|---|---|
| `GET /api/config` | Offline / `!res.ok` | Sets `anilistOAuthEnabled = false`; `#anilistImportBtn` disabled with `"OAuth not configured on this server"`. |
| `POST /api/extract` | Invalid client URL | Blocks POST, displays exact `reason` in `#urlValidationHint`, focuses `#profileUrl`. |
| `POST /api/extract` | `429` / `503` / `400` / network throw | `updateUIState('error')`, shows literal error (with `retryAfterSeconds` if present) in `#errorBanner` + error toast. |
| Scrape poll | `404` | Immediate stop, clears `tsun_sync_session_id`, `updateUIState('error')`, `#errorBanner` + toast. |
| Scrape poll | Network throw | Retries up to `3` consecutive ticks; on 3rd failure stops, `updateUIState('error')`, `#errorBanner` + toast. |
| `F5` `restoreSavedSession` | `404` / `!res.ok` / `status === 'error'` / throw | Silently clears `tsun_sync_session_id`, leaves clean landing hero (no banner). |
| `POST /api/enrich` | `409` / `429` / `!res.ok` / throw | Hides `#enrichModal`, `syncBodyModalLock()`, shows server `error` in `#errorBanner` + error toast. |
| Enrich poll | `enrichment[target].status === 'error'` | Stops polling, hides `#enrichModal`, refreshes session summary so Step 1 stays retryable, `#errorBanner` + toast. |
| Enrich poll | `404` / 3 consecutive network throws | Stops polling, hides `#enrichModal`, clears `sessionStorage` on `404`, `#errorBanner` + toast. |
| `POST /api/update` | `!res.ok` / `409` / throw | Keeps `#reviewModal` open, preserves `checkedState`, re-enables `#confirmReviewBtn`, error toast only. |
| OAuth redirect return | `?anilist=denied` / `expired` / `error` | Strips query via `history.replaceState`, restores valid session, shows literal message in `#errorBanner`. |
| `POST /api/import/anilist` | `200` / `202` | Keeps `#importModal` open, starts `startImportPolling()`. |
| `POST /api/import/anilist` | `401 oauth_expired` | Clears `anilistConnected = false`, hides `#importModal`, `isImporting = false`, `syncActionButtons()`, error `#importBanner` + toast. |
| `POST /api/import/anilist` | `409` / `429` / `503` / `!res.ok` / throw | Hides `#importModal`, `isImporting = false`, `syncActionButtons()`, error `#importBanner` + toast. |
| Import poll | `import.anilist.status === 'error'` | Stops polling, `isImporting = false`, refreshes `anilistConnected`, hides `#importModal`, error `#importBanner` with `(Added X, Skipped Y, Failed Z)` + toast. |
| Import poll | `404` / 3 consecutive network throws | Stops polling, `isImporting = false`, hides `#importModal`, clears `sessionStorage` on `404`, `#errorBanner` + toast. |
| Downloads | `!state.sessionId` | Error toast `"Session expired. Please extract again."`. Otherwise opens `/api/download/:id/:format` with `noopener,noreferrer`. |
| Cover image | Missing URL / `onerror` | Swaps `<img>` with `.cover-fallback` monogram + `NO COVER`. |
| Storage unavailable | `localStorage` / `sessionStorage` throws | Caught safely; falls back to dark theme & in-memory session. |

### 3.6 Security & `test/frontend.test.js` Preservation Checklist
- Zero `innerHTML` anywhere in **both** `public/app.js` and `public/helpers.js` (`/\binnerHTML\b/` === `false`).
- Zero inline style hacks (`Object.assign(toast.style` eliminated; `<style>` block removed from `public/index.html`).
- `safeHttpUrl(raw)` guards every cover `<img>`, card click URL, badge `<a>`, and Review Modal `<a>`.
- Every `target="_blank"` link in `public/index.html` carries `rel="noopener noreferrer"`; every `window.open` passes `'noopener,noreferrer'`.
- Preserved strings/symbols in `public/app.js`: `safeHttpUrl(`, `noopener,noreferrer`, `?summary=1`, `async function readJsonSafe(`, `readJsonSafe(response)`, `readJsonSafe(startRes)`, `/api/config`, `/api/auth/anilist/login`, `/api/import/anilist`, `history.replaceState`, `.btn-export[data-file]`, `syncActionButtons()`. Zero `/api/job/`, zero `await response.json()`, zero `await startRes.json()`.
- Preserved IDs in `public/index.html`: `errorBanner`, `step1Group`, `step2Group`, `anilistImportBtn`, `downloadMalXmlBtn`, `downloadMuTxtBtn`, `importModal`, `importFill`, `importCount`, `importAdded`, `importSkipped`, `importFailed`, `importBanner`, `enrichModalDesc`, plus the 4 external guide URLs (`https://anilist.co`, `https://myanimelist.net/import.php`, `https://mangafire.to/user/list/import`, `https://comix.to/user/bookmarks?tab=import`).
- Preserved selectors in `public/styles.css`: `.error-banner`, `.verify-grid`, `.btn-export.verified`, `.import-banner`, `.import-stats`, `.guide-header.anilist`.

### 3.7 Complete Test Enumeration & Live Verification Plan
1. **New `test/helpers.test.js` (behavioral unit tests in `node --test`, ~35–45 assertions):**
   - `isValidProfileUrlInput`: `https://`, `http://`, `www.`, schemeless, `?tab=wall`, `/subscriptions`, empty, non-string, wrong domain (`evil.com`, `weebcentral.com.evil.com`), missing `/profiles`, malformed URL.
   - `getSubscriptionMatchState`: `'pending'` (`undefined`, invalid target), `'matched'` (`exact`, `fuzzy` at `0.9` / `0.982`), `'review'` (`fuzzy` at `0.85` / `0.4`), `'unmatched'` (`null`, `0`, `-5`, string).
   - `resolveActiveViewTarget`: preserves valid target, prefers `'anilist'` when both complete, falls back to `'mangaupdates'`, returns `null` when neither complete.
   - `computeLibraryStats`: `total`, `alMatchedIds`, `alMalUnique` vs `alMalEntries` on duplicate MAL IDs, `muMatchedIds`, invariant `activeMatched + activeReview + activeUnmatched === total`.
   - `filterAndSortSubscriptions`: query across `title` / `al_title` / `mu_title`, all 5 filter chips (`all`, `matched`, `review`, `unmatched`, `mal`), all 4 sorts (`original`, `az`, `za`, `score-asc` with `unmatched` grouped last + stable index tie-break), immutability (input array untouched), 656-item timing check (`< 50ms`).
   - `getCoverMonogram` (ASCII, leading punctuation, CJK/empty), `truncateUserId` (empty, `<= 16`, long), `formatMediaKind` (`MANGA`, `ONE_SHOT`, `NOVEL`, `MANHWA`, `null`, custom underscore).
   - `updateEtaSamples`, `computeSmoothedEta`, `formatEta`: ignores non-increasing ticks, caps window at `6`, `< 3` samples / `total <= 0` / `current >= total` / `dt === 0` → `null`, formats `'Estimating...'`, `'Almost done...'`, `'< 15s left'`, `'~20s left'`, `'~2m 5s left'`.
2. **Expanded `test/frontend.test.js`:**
   - Every existing assertion preserved unchanged.
   - `public/index.html`: FOUC `<script>` reads `tsun_sync_theme` inside `try/catch`, `<script type="module" src="app.js">`, Google Fonts `Cormorant Garamond` & `DM Mono`, zero `<style>` tags, all new IDs (`themeToggle`, `clearUrlBtn`, `urlValidationHint`, `errorBannerText`, `errorBannerClose`, `startOverBtn`, `profileIdBadge`, `statsStrip`, `pipelineGrid`, `pipeStepVerify`, `pipeStepExport`, `libraryControls`, `librarySearch`, `filterChips`, `viewTargetToggle`, `librarySort`, `libraryMetaCount`, `libraryEmpty`, `loadMoreBar`, `loadMoreBtn`, `showAllBtn`, `enrichModalTitle`, `enrichModalCaption`, `importModalTitle`, `importEta`, `reviewSearch`, `reviewSelectAllBtn`, `reviewDeselectAllBtn`, `reviewUncheckLowBtn`, `reviewCounter`, `reviewModalClose`, `toastContainer`, `guidesSection`), every `role="dialog"` has `aria-modal="true"` and `aria-labelledby`.
   - `public/styles.css`: `:root`, `[data-theme="light"]`, `--ok-fg`, `--warn-fg`, `--err-fg`, `prefers-reduced-motion`, `:focus-visible`, `body.modal-open`, `.cover-fallback`, `.toast-container`, `.badge-ok`, `.badge-warn`, `.badge-err`, `.import-banner.warning`, mobile review `grid-template-areas`, zero hardcoded `#1f1f1f` / `#222` / `#111` inside `.review-modal-content`..`.review-item`.
   - `public/app.js` & `public/helpers.js`: `./helpers.js` import, `sessionStorage` (`tsun_sync_session_id`), `localStorage` (`tsun_sync_theme`), zero `innerHTML` in both files, zero `Object.assign(toast.style`, `DocumentFragment`, `MAX_POLL_ERRORS`, `trapFocusInModal`, `syncBodyModalLock`.
3. **Automated gate:** `npm test` (`0` failed, `0` skipped).
4. **Live smoke checklist** (`npm start` on `http://localhost:6767` — items `node --test` cannot visually prove):
   - Reload in saved `light` mode → zero dark flash; verify contrast on both `#f5f0e8` parchment and `#0a0a0a` obsidian.
   - Invalid URL blocked inline; clear `×` button works.
   - Cached profiles `136` & `656`: `60` initial cards, `Show 60 more`, `Show all`, instant search finding item #650, filter chips, `MAL IDs` stat click (unique vs row count tooltip), `Lowest Score First`, `AL | MU` toggle, independent clickable `AL`/`MU` badges, `NO COVER` fallback.
   - `F5` refresh mid-session restores cleanly without scroll jump; `New Profile` resets cleanly.
   - Review Modal: search preserves hidden checkmarks, bulk actions update all items, first `Escape` inside non-empty `#reviewSearch` clears search / second `Escape` closes modal cleanly & unlocks Step 2 without `/api/update`, `Tab` stays trapped inside modal, `Confirm (Reject N)` updates stats/chips/badges live, zero horizontal overflow at `375px`.
   - `prefers-reduced-motion` disables transitions/animations; toasts cap at 3 stacked top-right and click-to-dismiss cancels pending timers cleanly.
