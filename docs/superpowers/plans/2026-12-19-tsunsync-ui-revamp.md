# TsunSync UI Revamp Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Completely rebuild the `weebcentral-extractor` frontend under the **TsunSync** sister-app design system (obsidian dark / warm parchment light toggle, `Cormorant Garamond` + `DM Mono`, gold `#c9a96e` & blush `#c97070` accents, clickable stats, horizontal workflow pipeline, live client-side search/filter/sort/60-per-page pagination, poster cards with independent clickable badges & `NO COVER` monogram fallback, `sessionStorage` recovery, ETA-smoothed resilient polling, upgraded Review Modal, and stacked top-right toasts) with zero backend changes and zero new dependencies.

**Architecture:** Extract all zero-DOM pure logic (URL validation, match-state classification, stats aggregation, filtering/sorting, monogram/user-ID/media-kind formatting, and rolling-rate ETA smoothing) into `public/helpers.js` so `node --test` tests it directly. Rebuild `public/index.html` (semantic markup + 3-line synchronous FOUC guard, zero inline `<style>`), `public/styles.css` (100% token-driven dark/light theme, zero hardcoded component hexes), and `public/app.js` (ES module using strict `createElement`/`textContent`, zero `innerHTML`).

**Tech Stack:** Native HTML5, CSS3 Custom Properties, ES Modules (`<script type="module">`), Node.js `>=18` built-in test runner (`node --test`). Zero bundler, zero framework, zero new `package.json` dependencies.

**Spec:** [docs/superpowers/specs/2026-12-19-tsunsync-ui-revamp-design.md](../specs/2026-12-19-tsunsync-ui-revamp-design.md)

## Global Constraints

- **Zero backend / dependency changes:** Do NOT modify any file under `src/`, `package.json`, or `.env`.
- **Zero `innerHTML`:** `/\binnerHTML\b/` must be `false` in both `public/app.js` and `public/helpers.js`. Build all dynamic DOM nodes via `document.createElement`, `textContent`, `setAttribute`, `append`, and `replaceChildren`.
- **Zero inline styles in HTML/JS toasts:** No `<style>` tags in `public/index.html`; no `Object.assign(toast.style` in `public/app.js`. Only the 3-line synchronous `tsun_sync_theme` FOUC `<script>` is allowed inline in `<head>`.
- **Exact Windows PowerShell 5.1 syntax:** Use `;` and `if ($?) { ... }` (never `&&`).
- **Preserve all existing `test/frontend.test.js` contracts:**
  - `public/index.html` keeps IDs `errorBanner`, `step1Group`, `step2Group`, `anilistImportBtn`, `downloadMalXmlBtn`, `downloadMuTxtBtn`, `importModal`, `importFill`, `importCount`, `importAdded`, `importSkipped`, `importFailed`, `importBanner`, `enrichModalDesc`, `data-target="anilist"`, `data-target="mangaupdates"`, links `https://anilist.co`, `https://myanimelist.net/import.php`, `https://mangafire.to/user/list/import`, `https://comix.to/user/bookmarks?tab=import`, and matching counts of `target="_blank"` and `rel="noopener noreferrer"`.
  - `public/styles.css` keeps `.error-banner`, `.verify-grid`, `.btn-export.verified`, `.import-banner`, `.import-stats`, `.guide-header.anilist` (styled monochrome).
  - `public/app.js` keeps `safeHttpUrl(`, `noopener,noreferrer`, `?summary=1`, `async function readJsonSafe(`, `readJsonSafe(response)`, `readJsonSafe(startRes)`, `/api/config`, `/api/auth/anilist/login`, `/api/import/anilist`, `history.replaceState`, `.btn-export[data-file]`, `syncActionButtons()`, zero `/api/job/`, zero `await response.json()`, zero `await startRes.json()`.
- **Storage safety:** Wrap every `localStorage` (`tsun_sync_theme`) and `sessionStorage` (`tsun_sync_session_id`) read/write/remove in `try/catch`.
- **Copy tone (balanced `TsunSync`):** Playful only in header blush tag, hero headline/sub/disclaimer, theme toggle (`Too bright` / `Too dark`), empty states, divider sub-tags, footer micro-line, and mild success toasts. Literal and crystal clear in URL validation, Step 1/2 controls, Import Guides, Review Modal, progress modals, OAuth notices, and all errors.
- **No hardcoded component hexes:** All color values in `public/styles.css` live inside `:root` and `[data-theme="light"]` tokens.

## File Map

| File | Action | Responsibility |
|---|---|---|
| `public/helpers.js` | Create | Pure ES module: constants, URL check, match state, active target resolver, stats, filter/sort, monogram, user ID truncate, media kind format, rolling-rate ETA math |
| `test/helpers.test.js` | Create | Behavioral unit tests for every export and edge case in `public/helpers.js` |
| `public/index.html` | Replace | Semantic `TsunSync` markup, FOUC theme guard, Google Fonts (`Cormorant Garamond`, `DM Mono`), header, hero, results bands, always-visible guides, footer, 3 accessible dialogs, toast container |
| `public/styles.css` | Replace | Complete token-driven dark/light stylesheet, typography, animations, reduced motion, focus rings, poster grid, clickable badges, `NO COVER` fallback, modals, mobile Review Modal grid areas, toast queue, breakpoints |
| `public/app.js` | Replace | ES module UI controller importing `./helpers.js`: theme, scroll shadow, URL validation, extraction/verification/import polling with `inFlight` + `MAX_POLL_ERRORS = 3` + ETA, `sessionStorage` recovery, `New Profile` reset, stats/pipeline/search/chips/toggle/sort/pagination, poster cards, focus-trapped Review Modal with 2-step `Escape`, stacked toast queue |
| `test/frontend.test.js` | Modify | Preserve every existing assertion verbatim and add full static contract, ARIA, token, security, and cleanliness assertions |

---

### Task 1: Pure Helper Module (`public/helpers.js`) and Unit Tests (`test/helpers.test.js`)

**Files:**
- Create: `test/helpers.test.js`
- Create: `public/helpers.js`

**Interfaces:**
- Consumes: none (pure ES module, zero imports).
- Produces:
  - Constants: `PAGE_SIZE`, `REVIEW_SCORE_THRESHOLD`, `PROFILE_PATH_RE`, `VALID_TARGETS`, `VALID_FILTERS`, `VALID_SORTS`
  - `isValidProfileUrlInput(raw)` → `{ ok, userId, normalizedUrl, reason }`
  - `getSubscriptionMatchState(sub, target)` → `'pending' | 'matched' | 'review' | 'unmatched'`
  - `resolveActiveViewTarget(enrichment, currentTarget)` → `'anilist' | 'mangaupdates' | null`
  - `computeLibraryStats(subscriptions, enrichment, viewTarget)` → `{ total, alComplete, muComplete, alMatchedIds, alMalUnique, alMalEntries, muMatchedIds, activeTarget, activeMatched, activeReview, activeUnmatched }`
  - `filterAndSortSubscriptions(subscriptions, opts)` → `Array<{ sub, index }>`
  - `getCoverMonogram(title)` → `string`
  - `truncateUserId(userId)` → `string`
  - `formatMediaKind(raw)` → `string`
  - `updateEtaSamples(samples, nowMs, current, total)` → `Array<{ t, c }>`
  - `computeSmoothedEta(samples, current, total)` → `number | null`
  - `formatEta(seconds)` → `string`

- [ ] **Step 1: Write the failing unit tests in `test/helpers.test.js`**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PAGE_SIZE,
  REVIEW_SCORE_THRESHOLD,
  VALID_TARGETS,
  VALID_FILTERS,
  VALID_SORTS,
  isValidProfileUrlInput,
  getSubscriptionMatchState,
  resolveActiveViewTarget,
  computeLibraryStats,
  filterAndSortSubscriptions,
  getCoverMonogram,
  truncateUserId,
  formatMediaKind,
  updateEtaSamples,
  computeSmoothedEta,
  formatEta
} from '../public/helpers.js';

test('constants match spec values', () => {
  assert.equal(PAGE_SIZE, 60);
  assert.equal(REVIEW_SCORE_THRESHOLD, 0.9);
  assert.deepEqual(VALID_TARGETS, ['anilist', 'mangaupdates']);
  assert.deepEqual(VALID_FILTERS, ['all', 'matched', 'review', 'unmatched', 'mal']);
  assert.deepEqual(VALID_SORTS, ['original', 'az', 'za', 'score-asc']);
});

test('isValidProfileUrlInput accepts valid WeebCentral profile URLs and rejects invalid ones', () => {
  const valid = [
    ['https://weebcentral.com/users/abc_123-Z/profiles', 'abc_123-Z'],
    ['http://www.weebcentral.com/users/User1/profiles?tab=wall', 'User1'],
    ['weebcentral.com/users/uGjE4hTJ9Jf3mdnSLOUObcd4ou53/profiles/subscriptions', 'uGjE4hTJ9Jf3mdnSLOUObcd4ou53'],
    ['  https://WWW.WEEBCENTRAL.COM/users/AbC/profiles/  ', 'AbC']
  ];
  for (const [input, expectedId] of valid) {
    const res = isValidProfileUrlInput(input);
    assert.equal(res.ok, true, `Expected valid: ${input}`);
    assert.equal(res.userId, expectedId);
    assert.equal(res.normalizedUrl, `https://weebcentral.com/users/${expectedId}/profiles`);
    assert.equal(res.reason, null);
  }

  const invalid = [
    ['', 'Profile URL is required.'],
    ['   ', 'Profile URL is required.'],
    [null, 'Profile URL is required.'],
    [123, 'Profile URL is required.'],
    ['https://evil.com/users/abc/profiles', 'URL must be on weebcentral.com.'],
    ['https://weebcentral.com.evil.com/users/abc/profiles', 'URL must be on weebcentral.com.'],
    ['https://weebcentral.com/series/123/berserk', 'Expected format: https://weebcentral.com/users/{id}/profiles.'],
    ['https://weebcentral.com/users/abc', 'Expected format: https://weebcentral.com/users/{id}/profiles.'],
    ['http://[invalid', 'Enter a valid URL like https://weebcentral.com/users/{id}/profiles.']
  ];
  for (const [input, expectedReason] of invalid) {
    const res = isValidProfileUrlInput(input);
    assert.equal(res.ok, false, `Expected invalid: ${String(input)}`);
    assert.equal(res.userId, null);
    assert.equal(res.normalizedUrl, null);
    assert.equal(res.reason, expectedReason);
  }
});

test('getSubscriptionMatchState classifies pending, matched, review, and unmatched accurately', () => {
  assert.equal(getSubscriptionMatchState({ title: 'A', al_id: 10 }, 'invalid'), 'pending');
  assert.equal(getSubscriptionMatchState({ title: 'A' }, 'anilist'), 'pending');
  assert.equal(getSubscriptionMatchState({ title: 'A', mu_id: undefined }, 'mangaupdates'), 'pending');

  assert.equal(getSubscriptionMatchState({ al_id: null }, 'anilist'), 'unmatched');
  assert.equal(getSubscriptionMatchState({ al_id: 0 }, 'anilist'), 'unmatched');
  assert.equal(getSubscriptionMatchState({ al_id: -3 }, 'anilist'), 'unmatched');
  assert.equal(getSubscriptionMatchState({ al_id: '30002' }, 'anilist'), 'unmatched');

  assert.equal(getSubscriptionMatchState({ al_id: 30002, al_match_type: 'exact', al_score: 1 }, 'anilist'), 'matched');
  assert.equal(getSubscriptionMatchState({ al_id: 209708, al_match_type: 'fuzzy', al_score: 0.982 }, 'anilist'), 'matched');
  assert.equal(getSubscriptionMatchState({ al_id: 100, al_match_type: 'fuzzy', al_score: 0.9 }, 'anilist'), 'matched');

  assert.equal(getSubscriptionMatchState({ al_id: 85814, al_match_type: 'fuzzy', al_score: 0.85 }, 'anilist'), 'review');
  assert.equal(getSubscriptionMatchState({ mu_id: 99, mu_match_type: 'fuzzy', mu_score: 0.4 }, 'mangaupdates'), 'review');
  assert.equal(getSubscriptionMatchState({ al_id: 99, al_match_type: 'fuzzy', al_score: Number.NaN }, 'anilist'), 'review');
});

test('resolveActiveViewTarget preserves valid selection and falls back properly', () => {
  const none = { anilist: { status: 'idle' }, mangaupdates: { status: 'idle' } };
  const alOnly = { anilist: { status: 'complete' }, mangaupdates: { status: 'idle' } };
  const muOnly = { anilist: { status: 'idle' }, mangaupdates: { status: 'complete' } };
  const both = { anilist: { status: 'complete' }, mangaupdates: { status: 'complete' } };

  assert.equal(resolveActiveViewTarget(none, 'anilist'), null);
  assert.equal(resolveActiveViewTarget(alOnly, null), 'anilist');
  assert.equal(resolveActiveViewTarget(alOnly, 'mangaupdates'), 'anilist');
  assert.equal(resolveActiveViewTarget(muOnly, 'anilist'), 'mangaupdates');
  assert.equal(resolveActiveViewTarget(both, null), 'anilist');
  assert.equal(resolveActiveViewTarget(both, 'mangaupdates'), 'mangaupdates');
  assert.equal(resolveActiveViewTarget(both, 'anilist'), 'anilist');
});

test('computeLibraryStats separates distinct MAL IDs from raw rows and satisfies partition invariant', () => {
  const subs = [
    { title: 'Berserk', al_id: 30002, al_id_mal: 2, al_match_type: 'exact', al_score: 1, mu_id: 1, mu_match_type: 'exact', mu_score: 1 },
    { title: 'Berserk Alt', al_id: 30002, al_id_mal: 2, al_match_type: 'fuzzy', al_score: 0.95, mu_id: 2, mu_match_type: 'fuzzy', mu_score: 0.7 },
    { title: 'Re:Zero', al_id: 85814, al_id_mal: 80719, al_match_type: 'fuzzy', al_score: 0.85, mu_id: null, mu_match_type: 'none', mu_score: 0 },
    { title: 'No MAL', al_id: 999, al_id_mal: null, al_match_type: 'exact', al_score: 1, mu_id: 3, mu_match_type: 'exact', mu_score: 1 },
    { title: 'Missed', al_id: null, al_id_mal: null, al_match_type: 'none', al_score: 0, mu_id: null, mu_match_type: 'none', mu_score: 0 }
  ];
  const enrichment = { anilist: { status: 'complete' }, mangaupdates: { status: 'complete' } };

  const alStats = computeLibraryStats(subs, enrichment, 'anilist');
  assert.equal(alStats.total, 5);
  assert.equal(alStats.alComplete, true);
  assert.equal(alStats.muComplete, true);
  assert.equal(alStats.alMatchedIds, 4);
  assert.equal(alStats.alMalUnique, 2);
  assert.equal(alStats.alMalEntries, 3);
  assert.equal(alStats.muMatchedIds, 3);
  assert.equal(alStats.activeTarget, 'anilist');
  assert.equal(alStats.activeMatched, 3);
  assert.equal(alStats.activeReview, 1);
  assert.equal(alStats.activeUnmatched, 1);
  assert.equal(alStats.activeMatched + alStats.activeReview + alStats.activeUnmatched, alStats.total);

  const muStats = computeLibraryStats(subs, enrichment, 'mangaupdates');
  assert.equal(muStats.activeTarget, 'mangaupdates');
  assert.equal(muStats.activeMatched, 2);
  assert.equal(muStats.activeReview, 1);
  assert.equal(muStats.activeUnmatched, 2);
});

test('filterAndSortSubscriptions filters across title/al_title/mu_title, sorts stably, and scales cleanly to 656 items', () => {
  const subs = [
    { title: 'Zebra', al_title: 'Alpha Match', al_id: 1, al_id_mal: 10, al_match_type: 'fuzzy', al_score: 0.72 },
    { title: 'alpha', mu_title: 'Gamma MU', al_id: 2, al_id_mal: null, al_match_type: 'exact', al_score: 1 },
    { title: 'Middle', al_title: 'Mid', al_id: null, al_id_mal: null, al_match_type: 'none', al_score: 0 },
    { title: 'Beta', al_title: 'Beta EN', al_id: 3, al_id_mal: 30, al_match_type: 'fuzzy', al_score: 0.5 }
  ];
  const snapshot = JSON.stringify(subs);

  assert.deepEqual(
    filterAndSortSubscriptions(subs, { query: 'alpha match', viewTarget: 'anilist' }).map((r) => r.index),
    [0]
  );
  assert.deepEqual(
    filterAndSortSubscriptions(subs, { query: 'gamma mu', viewTarget: 'anilist' }).map((r) => r.index),
    [1]
  );
  assert.deepEqual(
    filterAndSortSubscriptions(subs, { filter: 'matched', viewTarget: 'anilist' }).map((r) => r.index),
    [1]
  );
  assert.deepEqual(
    filterAndSortSubscriptions(subs, { filter: 'review', viewTarget: 'anilist' }).map((r) => r.index),
    [0, 3]
  );
  assert.deepEqual(
    filterAndSortSubscriptions(subs, { filter: 'unmatched', viewTarget: 'anilist' }).map((r) => r.index),
    [2]
  );
  assert.deepEqual(
    filterAndSortSubscriptions(subs, { filter: 'mal', viewTarget: 'anilist' }).map((r) => r.index),
    [0, 3]
  );
  assert.deepEqual(
    filterAndSortSubscriptions(subs, { sort: 'az', viewTarget: 'anilist' }).map((r) => r.index),
    [1, 3, 2, 0]
  );
  assert.deepEqual(
    filterAndSortSubscriptions(subs, { sort: 'za', viewTarget: 'anilist' }).map((r) => r.index),
    [0, 2, 3, 1]
  );
  assert.deepEqual(
    filterAndSortSubscriptions(subs, { sort: 'score-asc', viewTarget: 'anilist' }).map((r) => r.index),
    [3, 0, 1, 2]
  );
  // Invalid filter/sort fall back safely
  assert.equal(filterAndSortSubscriptions(subs, { filter: 'bogus', sort: 'bogus' }).length, 4);
  // Immutability check
  assert.equal(JSON.stringify(subs), snapshot);

  // 656-item performance sanity (< 50ms)
  const big = Array.from({ length: 656 }, (_, i) => ({
    title: `Series ${656 - i}`,
    al_id: i % 10 === 0 ? null : i + 1,
    al_id_mal: i % 10 === 0 ? null : i + 1000,
    al_match_type: i % 5 === 0 ? 'fuzzy' : 'exact',
    al_score: i % 5 === 0 ? 0.6 + (i % 3) * 0.1 : 1
  }));
  const t0 = performance.now();
  const out = filterAndSortSubscriptions(big, { query: 'series', filter: 'review', sort: 'score-asc', viewTarget: 'anilist' });
  const elapsed = performance.now() - t0;
  assert.ok(out.length > 0);
  assert.ok(elapsed < 50, `Expected < 50ms for 656 items, got ${elapsed.toFixed(1)}ms`);
});

test('getCoverMonogram, truncateUserId, and formatMediaKind handle edge cases', () => {
  assert.equal(getCoverMonogram('Berserk'), 'B');
  assert.equal(getCoverMonogram('  "xxxHOLIC"'), 'X');
  assert.equal(getCoverMonogram('20th Century Boys'), '2');
  assert.equal(getCoverMonogram('東京喰種'), '?');
  assert.equal(getCoverMonogram(''), '?');

  assert.equal(truncateUserId(''), '');
  assert.equal(truncateUserId(null), '');
  assert.equal(truncateUserId('short_user_12345'), 'short_user_12345');
  assert.equal(truncateUserId('uGjE4hTJ9Jf3mdnSLOUObcd4ou53'), 'uGjE4hTJ…ou53');

  assert.equal(formatMediaKind('MANGA'), 'Manga');
  assert.equal(formatMediaKind('ONE_SHOT'), 'One Shot');
  assert.equal(formatMediaKind('NOVEL'), 'Novel');
  assert.equal(formatMediaKind('MANHWA'), 'Manhwa');
  assert.equal(formatMediaKind('MANHUA'), 'Manhua');
  assert.equal(formatMediaKind('LIGHT_NOVEL'), 'Light Novel');
  assert.equal(formatMediaKind(null), 'Manga');
});

test('updateEtaSamples, computeSmoothedEta, and formatEta smooth rolling window properly', () => {
  let s = [];
  s = updateEtaSamples(s, 1000, 1);
  s = updateEtaSamples(s, 2000, 1); // non-increasing ignored
  assert.equal(s.length, 1);
  s = updateEtaSamples(s, 3000, 2);
  assert.equal(computeSmoothedEta(s, 2, 10), null); // < 3 samples

  s = updateEtaSamples(s, 5000, 3);
  assert.equal(computeSmoothedEta(s, 3, 10), 14); // 2 items in 4s = 0.5/s -> 7 / 0.5 = 14s
  assert.equal(computeSmoothedEta(s, 10, 10), null);
  assert.equal(computeSmoothedEta(s, 3, 0), null);
  assert.equal(computeSmoothedEta([{ t: 1000, c: 1 }, { t: 1000, c: 2 }, { t: 1000, c: 3 }], 3, 10), null);

  // Rolling cap at 6 samples
  for (let i = 4; i <= 10; i++) {
    s = updateEtaSamples(s, 5000 + (i - 3) * 2000, i);
  }
  assert.equal(s.length, 6);
  assert.equal(s[0].c, 5);
  assert.equal(s[5].c, 10);

  assert.equal(formatEta(null), 'Estimating...');
  assert.equal(formatEta(Number.NaN), 'Estimating...');
  assert.equal(formatEta(0), 'Almost done...');
  assert.equal(formatEta(14), '< 15s left');
  assert.equal(formatEta(16), '~20s left');
  assert.equal(formatEta(59), '~60s left');
  assert.equal(formatEta(60), '~1m left');
  assert.equal(formatEta(125), '~2m 5s left');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/helpers.test.js`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `../public/helpers.js`.

- [ ] **Step 3: Create `public/helpers.js`**

```js
export const PAGE_SIZE = 60;
export const REVIEW_SCORE_THRESHOLD = 0.9;
export const PROFILE_PATH_RE = /^\/users\/([A-Za-z0-9_-]+)\/profiles(?:\/.*)?$/;
export const VALID_TARGETS = Object.freeze(['anilist', 'mangaupdates']);
export const VALID_FILTERS = Object.freeze(['all', 'matched', 'review', 'unmatched', 'mal']);
export const VALID_SORTS = Object.freeze(['original', 'az', 'za', 'score-asc']);

const MEDIA_KIND_LABELS = Object.freeze({
  MANGA: 'Manga',
  ONE_SHOT: 'One Shot',
  NOVEL: 'Novel',
  MANHWA: 'Manhwa',
  MANHUA: 'Manhua'
});

const ETA_WINDOW_SIZE = 6;

/** Validate a WeebCentral profile URL client-side before calling `/api/extract`. */
export function isValidProfileUrlInput(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { ok: false, userId: null, normalizedUrl: null, reason: 'Profile URL is required.' };
  }
  const trimmed = raw.trim();
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return {
      ok: false,
      userId: null,
      normalizedUrl: null,
      reason: 'Enter a valid URL like https://weebcentral.com/users/{id}/profiles.'
    };
  }

  const host = parsed.hostname.toLowerCase();
  if (host !== 'weebcentral.com' && host !== 'www.weebcentral.com') {
    return { ok: false, userId: null, normalizedUrl: null, reason: 'URL must be on weebcentral.com.' };
  }

  const match = parsed.pathname.match(PROFILE_PATH_RE);
  if (!match) {
    return {
      ok: false,
      userId: null,
      normalizedUrl: null,
      reason: 'Expected format: https://weebcentral.com/users/{id}/profiles.'
    };
  }

  const userId = match[1];
  return {
    ok: true,
    userId,
    normalizedUrl: `https://weebcentral.com/users/${userId}/profiles`,
    reason: null
  };
}

/** Classify a subscription's match state for a verification target. */
export function getSubscriptionMatchState(sub, target) {
  if (!VALID_TARGETS.includes(target)) return 'pending';
  const p = target === 'anilist' ? 'al' : 'mu';
  const id = sub?.[`${p}_id`];

  if (id === undefined) return 'pending';
  if (!Number.isInteger(id) || id <= 0) return 'unmatched';

  const matchType = sub?.[`${p}_match_type`];
  const rawScore = sub?.[`${p}_score`];
  const score = typeof rawScore === 'number' && Number.isFinite(rawScore) ? rawScore : 0;

  if (matchType !== 'exact' && score < REVIEW_SCORE_THRESHOLD) {
    return 'review';
  }
  return 'matched';
}

/** Keep current view target if verified, otherwise prefer AniList then MangaUpdates. */
export function resolveActiveViewTarget(enrichment, currentTarget) {
  const alDone = enrichment?.anilist?.status === 'complete';
  const muDone = enrichment?.mangaupdates?.status === 'complete';

  if (currentTarget === 'anilist' && alDone) return 'anilist';
  if (currentTarget === 'mangaupdates' && muDone) return 'mangaupdates';
  if (alDone) return 'anilist';
  if (muDone) return 'mangaupdates';
  return null;
}

/** Aggregate library counts over the full subscription array. */
export function computeLibraryStats(subscriptions = [], enrichment = {}, viewTarget = null) {
  const list = Array.isArray(subscriptions) ? subscriptions : [];
  const alComplete = enrichment?.anilist?.status === 'complete';
  const muComplete = enrichment?.mangaupdates?.status === 'complete';
  const activeTarget = resolveActiveViewTarget(enrichment, viewTarget);

  const uniqueMalIds = new Set();
  let alMatchedIds = 0;
  let alMalEntries = 0;
  let muMatchedIds = 0;
  let activeMatched = 0;
  let activeReview = 0;
  let activeUnmatched = 0;

  for (const sub of list) {
    if (Number.isInteger(sub?.al_id) && sub.al_id > 0) alMatchedIds++;
    if (Number.isInteger(sub?.al_id_mal) && sub.al_id_mal > 0) {
      alMalEntries++;
      uniqueMalIds.add(sub.al_id_mal);
    }
    if (Number.isInteger(sub?.mu_id) && sub.mu_id > 0) muMatchedIds++;

    if (activeTarget) {
      const state = getSubscriptionMatchState(sub, activeTarget);
      if (state === 'matched') activeMatched++;
      else if (state === 'review') activeReview++;
      else if (state === 'unmatched') activeUnmatched++;
    }
  }

  return {
    total: list.length,
    alComplete,
    muComplete,
    alMatchedIds,
    alMalUnique: uniqueMalIds.size,
    alMalEntries,
    muMatchedIds,
    activeTarget,
    activeMatched,
    activeReview,
    activeUnmatched
  };
}

/** Filter and sort subscriptions without mutating input, preserving original indices. */
export function filterAndSortSubscriptions(subscriptions = [], opts = {}) {
  const list = Array.isArray(subscriptions) ? subscriptions : [];
  const q = String(opts?.query ?? '').trim().toLowerCase();
  const filter = VALID_FILTERS.includes(opts?.filter) ? opts.filter : 'all';
  const sort = VALID_SORTS.includes(opts?.sort) ? opts.sort : 'original';
  const viewTarget = VALID_TARGETS.includes(opts?.viewTarget) ? opts.viewTarget : null;

  let rows = list.map((sub, index) => ({ sub, index }));

  if (q.length > 0) {
    rows = rows.filter(({ sub }) => {
      const t1 = String(sub?.title ?? '').toLowerCase();
      const t2 = String(sub?.al_title ?? '').toLowerCase();
      const t3 = String(sub?.mu_title ?? '').toLowerCase();
      return t1.includes(q) || t2.includes(q) || t3.includes(q);
    });
  }

  if (filter === 'mal') {
    rows = rows.filter(({ sub }) => Number.isInteger(sub?.al_id_mal) && sub.al_id_mal > 0);
  } else if (filter !== 'all' && viewTarget) {
    rows = rows.filter(({ sub }) => getSubscriptionMatchState(sub, viewTarget) === filter);
  }

  if (sort === 'az') {
    rows.sort(
      (a, b) =>
        String(a.sub?.title ?? '').localeCompare(String(b.sub?.title ?? ''), undefined, {
          sensitivity: 'base'
        }) || a.index - b.index
    );
  } else if (sort === 'za') {
    rows.sort(
      (a, b) =>
        String(b.sub?.title ?? '').localeCompare(String(a.sub?.title ?? ''), undefined, {
          sensitivity: 'base'
        }) || a.index - b.index
    );
  } else if (sort === 'score-asc' && viewTarget) {
    const p = viewTarget === 'anilist' ? 'al' : 'mu';
    const keyOf = (sub) => {
      const st = getSubscriptionMatchState(sub, viewTarget);
      if (st === 'matched' || st === 'review') {
        const s = sub?.[`${p}_score`];
        return typeof s === 'number' && Number.isFinite(s) ? s : 0;
      }
      return Infinity;
    };
    rows.sort((a, b) => keyOf(a.sub) - keyOf(b.sub) || a.index - b.index);
  } else {
    rows.sort((a, b) => a.index - b.index);
  }

  return rows;
}

/** Return the first ASCII alphanumeric monogram letter uppercased, or '?'. */
export function getCoverMonogram(title) {
  const match = String(title ?? '').trim().match(/[A-Za-z0-9]/);
  return match ? match[0].toUpperCase() : '?';
}

/** Truncate long WeebCentral user IDs for compact header badges. */
export function truncateUserId(userId) {
  if (!userId || typeof userId !== 'string') return '';
  if (userId.length <= 16) return userId;
  return `${userId.slice(0, 8)}…${userId.slice(-4)}`;
}

/** Format AniList/MangaUpdates media formats cleanly for display. */
export function formatMediaKind(raw) {
  if (!raw || typeof raw !== 'string') return 'Manga';
  if (MEDIA_KIND_LABELS[raw]) return MEDIA_KIND_LABELS[raw];
  return raw
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Append a strictly advancing progress sample, retaining the last 6 samples. */
export function updateEtaSamples(samples, nowMs, current) {
  const list = Array.isArray(samples) ? samples : [];
  if (!Number.isFinite(nowMs) || !Number.isFinite(current)) return list.slice(-ETA_WINDOW_SIZE);
  if (list.length > 0 && current <= list[list.length - 1].c) {
    return list.slice(-ETA_WINDOW_SIZE);
  }
  return [...list, { t: nowMs, c: current }].slice(-ETA_WINDOW_SIZE);
}

/** Compute smoothed remaining seconds from rolling progress samples, or null if insufficient. */
export function computeSmoothedEta(samples, current, total) {
  if (!Array.isArray(samples) || samples.length < 3) return null;
  if (!Number.isInteger(total) || total <= 0 || current >= total) return null;
  const first = samples[0];
  const last = samples[samples.length - 1];
  const dtSec = (last.t - first.t) / 1000;
  const dc = last.c - first.c;
  if (dtSec <= 0 || dc <= 0) return null;
  return Math.max(0, Math.ceil((total - current) / (dc / dtSec)));
}

/** Format ETA seconds into a calm, rounded human-readable label. */
export function formatEta(seconds) {
  if (seconds === null || !Number.isFinite(seconds)) return 'Estimating...';
  if (seconds <= 0) return 'Almost done...';
  if (seconds < 15) return '< 15s left';
  if (seconds < 60) return `~${Math.ceil(seconds / 5) * 5}s left`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return s > 0 ? `~${m}m ${s}s left` : `~${m}m left`;
}
```

- [ ] **Step 4: Run `node --test test/helpers.test.js` to verify it passes**

Run: `node --test test/helpers.test.js`
Expected: PASS (`7` tests, `0` failed, `0` skipped).

- [ ] **Step 5: Commit Task 1**

```powershell
git add public/helpers.js test/helpers.test.js; if ($?) { git commit -m "feat(ui): add pure TsunSync helper module and unit tests" }
```

---

### Task 2: Semantic Markup (`public/index.html`) and Token-Driven Stylesheet (`public/styles.css`)

**Files:**
- Replace: `public/index.html`
- Replace: `public/styles.css`

**Interfaces:**
- Consumes: none.
- Produces:
  - Complete DOM structure & IDs consumed by Task 3 (`public/app.js`) and verified by `test/frontend.test.js`:
    - Header: `#siteHeader`, `#themeToggle`
    - Hero: `#extractForm`, `#profileUrl`, `#clearUrlBtn`, `#extractBtn`, `#urlValidationHint`, `#progressContainer`, `#progressFill`, `#progressText`, `#errorBanner`, `#errorBannerText`, `#errorBannerClose`
    - Results: `#resultsSection`, `#profileIdBadge`, `#startOverBtn`, `#statsStrip`, `#totalCount`, `#pipeStepVerify`, `#pipeStepExport`, `#pipelineGrid`, `#step1Group`, `#step2Group`, `#anilistImportBtn`, `#downloadMalXmlBtn`, `#downloadMuTxtBtn`, `#importBanner`, `#libraryControls`, `#librarySearch`, `#filterChips`, `#viewTargetToggle`, `#librarySort`, `#libraryMetaCount`, `#subscriptionsList`, `#libraryEmpty`, `#loadMoreBar`, `#loadMoreBtn`, `#showAllBtn`
    - Guides: `#guidesSection` with 3 cards & `rel="noopener noreferrer"` links
    - Modals: `#enrichModal` (`#enrichModalTitle`, `#enrichModalDesc`, `#enrichmentFill`, `#enrichmentCount`, `#enrichmentEta`, `#enrichModalCaption`), `#importModal` (`#importModalTitle`, `#importFill`, `#importCount`, `#importEta`, `#importAdded`, `#importSkipped`, `#importFailed`), `#reviewModal` (`#reviewModalTitle`, `#reviewModalClose`, `#reviewSearch`, `#reviewSelectAllBtn`, `#reviewDeselectAllBtn`, `#reviewUncheckLowBtn`, `#reviewCounter`, `#reviewList`, `#confirmReviewBtn`)
    - Toast mount: `#toastContainer`

- [ ] **Step 1: Replace `public/index.html`**

```html
<!DOCTYPE html>
<html lang="en" data-theme="dark">

<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>TsunSync — WeebCentral List Extractor</title>
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,300;0,400;0,600;1,300&family=DM+Mono:wght@300;400&display=swap" rel="stylesheet">
    <script>
        try {
            const t = localStorage.getItem('tsun_sync_theme');
            if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
        } catch {}
    </script>
    <link rel="stylesheet" href="styles.css">
</head>

<body>
    <header id="siteHeader">
        <a class="logo" href="/">Tsun<span>Sync</span><span class="logo-blush">...it's not like I'm moving your list for you</span></a>
        <div class="header-right">
            <a class="header-link" href="#guidesSection">Guides</a>
            <button type="button" class="theme-toggle" id="themeToggle" aria-label="Switch to light theme" aria-pressed="false">Too bright</button>
        </div>
    </header>

    <main class="main-content">
        <section class="hero">
            <h1 class="hero-title">It's not like I'm<br><em>moving your list.</em></h1>
            <p class="hero-sub">Paste your public WeebCentral profile. I'll handle the tedious matching.</p>
            <p class="hero-disclaimer">...b-baka. Set it to Public first.</p>

            <form id="extractForm" class="extract-form" novalidate>
                <label class="sr-only" for="profileUrl">WeebCentral Profile URL</label>
                <div class="input-wrapper">
                    <div class="url-field">
                        <input type="url" id="profileUrl" class="url-input" placeholder="https://weebcentral.com/users/YOUR_ID/profiles" autocomplete="off" spellcheck="false" aria-describedby="urlValidationHint">
                        <button type="button" id="clearUrlBtn" class="input-clear-btn hidden" aria-label="Clear URL">×</button>
                    </div>
                    <button type="submit" class="btn-primary" id="extractBtn">Extract</button>
                </div>
                <p id="urlValidationHint" class="input-hint" role="alert" aria-live="polite">Format: https://weebcentral.com/users/{id}/profiles</p>
            </form>

            <div class="progress-container hidden" id="progressContainer" aria-live="polite">
                <div class="progress-bar">
                    <div class="progress-fill" id="progressFill"></div>
                </div>
                <p class="progress-text" id="progressText">Loading...</p>
            </div>

            <div class="error-banner hidden" id="errorBanner" role="alert">
                <span id="errorBannerText" class="error-banner-text"></span>
                <button type="button" id="errorBannerClose" class="banner-close" aria-label="Dismiss error">×</button>
            </div>
        </section>

        <section class="results-section hidden" id="resultsSection">
            <div class="results-topbar">
                <div class="results-identity">
                    <h2 class="results-heading">Extracted Library</h2>
                    <span id="profileIdBadge" class="profile-badge" title=""></span>
                </div>
                <button type="button" id="startOverBtn" class="btn-ghost">New Profile</button>
            </div>

            <div class="stats" id="statsStrip" role="group" aria-label="Library statistics">
                <button type="button" class="stat-item active" data-stat="all">
                    <span class="stat-label">Total Found</span>
                    <span class="stat-value" id="totalCount">0</span>
                </button>
            </div>

            <div class="pipeline-wrap">
                <div class="pipeline-steps" aria-label="Workflow steps">
                    <span class="pipeline-step active" id="pipeStepVerify">01 Verify</span>
                    <span class="pipeline-connector" aria-hidden="true"></span>
                    <span class="pipeline-step locked" id="pipeStepExport">02 Import / Export</span>
                </div>

                <div class="pipeline-grid single-col" id="pipelineGrid">
                    <div class="export-group" id="step1Group">
                        <h3 class="export-title"><span class="step-num">01</span> Step 1: Smart Verification</h3>
                        <div class="verify-grid">
                            <button class="btn-export primary" type="button" data-target="anilist">
                                <span>Verify with AniList</span>
                                <span class="label-secondary">Needed for AniList, MAL XML &amp; Mangafire</span>
                            </button>
                            <button class="btn-export" type="button" data-target="mangaupdates">
                                <span>Verify with MangaUpdates</span>
                                <span class="label-secondary">Needed for Comix (.txt links)</span>
                            </button>
                        </div>
                    </div>

                    <div class="export-group hidden" id="step2Group">
                        <h3 class="export-title"><span class="step-num">02</span> Step 2: Import or Download</h3>
                        <div class="export-actions">
                            <button class="btn-export primary" type="button" id="anilistImportBtn">
                                <span>Import Directly to AniList</span>
                                <span class="label-secondary">1-Click OAuth • Skip existing entries</span>
                            </button>
                            <button class="btn-export" type="button" id="downloadMalXmlBtn" data-file="malXml">
                                <span>MAL XML</span>
                                <span class="label-secondary">For MyAnimeList &amp; Mangafire (.xml)</span>
                            </button>
                            <button class="btn-export" type="button" id="downloadMuTxtBtn" data-file="muTxt">
                                <span>MangaUpdates Links</span>
                                <span class="label-secondary">For Comix (.txt file)</span>
                            </button>
                            <button class="btn-export" type="button" data-file="plainTxt">
                                <span>Simple List</span>
                                <span class="label-secondary">Titles Only (.txt)</span>
                            </button>
                        </div>
                        <div class="import-banner hidden" id="importBanner" role="status" aria-live="polite"></div>
                    </div>
                </div>
            </div>

            <div class="library-section" id="librarySection">
                <div class="section-divider">
                    <span class="divider-label">Library</span>
                    <div class="divider-line"></div>
                    <span class="divider-meta" id="libraryMetaCount">Showing 0 of 0</span>
                </div>

                <div class="library-toolbar" id="libraryControls">
                    <input type="search" id="librarySearch" class="library-search" placeholder="Filter titles..." aria-label="Filter subscriptions by title">
                    <div class="filter-chips" id="filterChips" role="group" aria-label="Filter by match status"></div>
                    <div class="toolbar-right">
                        <div class="target-toggle hidden" id="viewTargetToggle" role="group" aria-label="Badge and filter target">
                            <button type="button" class="target-btn" data-view-target="anilist">AniList</button>
                            <button type="button" class="target-btn" data-view-target="mangaupdates">MangaUpdates</button>
                        </div>
                        <select id="librarySort" class="sort-select" aria-label="Sort subscriptions">
                            <option value="original">Original Order</option>
                            <option value="az">Title A → Z</option>
                            <option value="za">Title Z → A</option>
                            <option value="score-asc">Lowest Score First</option>
                        </select>
                    </div>
                </div>

                <div class="subscriptions-grid" id="subscriptionsList"></div>
                <div class="empty-state hidden" id="libraryEmpty"></div>

                <div class="load-more-wrap hidden" id="loadMoreBar">
                    <button type="button" class="btn-outline" id="loadMoreBtn">Show 60 more</button>
                    <button type="button" class="btn-ghost" id="showAllBtn">Show all</button>
                </div>
            </div>
        </section>

        <section class="guides-section" id="guidesSection">
            <div class="section-divider">
                <span class="divider-label">Import Guides</span>
                <div class="divider-line"></div>
                <span class="divider-sub">don't thank me</span>
            </div>

            <div class="guides-grid">
                <div class="guide-card">
                    <div class="guide-header anilist">
                        <span class="guide-num">01</span>
                        <div>
                            <h4>AniList</h4>
                            <span class="guide-tag">1-Click Direct Import</span>
                        </div>
                    </div>
                    <ol class="guide-steps">
                        <li>Click <strong>Verify with AniList</strong> in Step 1.</li>
                        <li>Click <strong>Import Directly to AniList</strong> in Step 2.</li>
                        <li>Authorize your <a href="https://anilist.co" target="_blank" rel="noopener noreferrer" class="guide-link">AniList</a> account when prompted.</li>
                        <li>Missing manga are added as <strong>Reading</strong>; existing entries are skipped.</li>
                    </ol>
                </div>

                <div class="guide-card">
                    <div class="guide-header mal">
                        <span class="guide-num">02</span>
                        <div>
                            <h4>MyAnimeList &amp; Mangafire</h4>
                            <span class="guide-tag">Direct MAL XML</span>
                        </div>
                    </div>
                    <ol class="guide-steps">
                        <li>Click <strong>Verify with AniList</strong> in Step 1.</li>
                        <li>Download the <strong>MAL XML</strong> file from Step 2.</li>
                        <li>For MyAnimeList: open <a href="https://myanimelist.net/import.php" target="_blank" rel="noopener noreferrer" class="guide-link">MAL Import</a> and upload the XML.</li>
                        <li>For Mangafire: open <a href="https://mangafire.to/user/list/import" target="_blank" rel="noopener noreferrer" class="guide-link">Mangafire Import</a>, choose <strong>MyAnimeList</strong>, and upload the XML.</li>
                    </ol>
                </div>

                <div class="guide-card">
                    <div class="guide-header comix">
                        <span class="guide-num">03</span>
                        <div>
                            <h4>Comix</h4>
                            <span class="guide-tag">MangaUpdates .txt</span>
                        </div>
                    </div>
                    <ol class="guide-steps">
                        <li>Click <strong>Verify with MangaUpdates</strong> in Step 1.</li>
                        <li>Download <strong>MangaUpdates Links</strong> (<code>.txt</code>).</li>
                        <li>Open <a href="https://comix.to/user/bookmarks?tab=import" target="_blank" rel="noopener noreferrer" class="guide-link">Comix Import</a>.</li>
                        <li>Select <strong>File</strong>, upload the <code>.txt</code>, check <strong>Merge</strong>, and import.</li>
                    </ol>
                </div>
            </div>
        </section>
    </main>

    <footer class="footer">
        <p class="footer-copy">TsunSync &copy; 2026</p>
        <p class="footer-note">...not affiliated with WeebCentral, AniList, MAL, or MangaUpdates. I just organize things.</p>
    </footer>

    <div id="enrichModal" class="modal-overlay hidden" role="dialog" aria-modal="true" aria-labelledby="enrichModalTitle">
        <div class="modal-content">
            <h3 class="modal-title" id="enrichModalTitle" tabindex="-1">Verifying Matches...</h3>
            <p class="modal-description" id="enrichModalDesc">Finding best matches.</p>
            <div class="progress-bar">
                <div class="progress-fill" id="enrichmentFill"></div>
            </div>
            <div class="modal-stats" aria-live="polite">
                <span id="enrichmentCount">Starting...</span>
                <span id="enrichmentEta">Estimating...</span>
            </div>
            <p class="modal-caption hidden" id="enrichModalCaption">Cached titles finish instantly; new AniList titles run ~28/min.</p>
        </div>
    </div>

    <div id="importModal" class="modal-overlay hidden" role="dialog" aria-modal="true" aria-labelledby="importModalTitle">
        <div class="modal-content">
            <h3 class="modal-title" id="importModalTitle" tabindex="-1">Importing to AniList...</h3>
            <p class="modal-description">Adding missing titles as Reading while skipping existing ones.</p>
            <div class="progress-bar">
                <div class="progress-fill" id="importFill"></div>
            </div>
            <div class="modal-stats" aria-live="polite">
                <span id="importCount">Starting 0/0</span>
                <span id="importEta">Estimating...</span>
            </div>
            <div class="import-stats">
                <span id="importAdded">Added: 0</span>
                <span id="importSkipped">Skipped: 0</span>
                <span id="importFailed">Failed: 0</span>
            </div>
        </div>
    </div>

    <div id="reviewModal" class="modal-overlay hidden" role="dialog" aria-modal="true" aria-labelledby="reviewModalTitle">
        <div class="modal-content review-modal-content">
            <div class="review-top">
                <div class="review-top-row">
                    <h3 class="modal-title" id="reviewModalTitle" tabindex="-1">Review Matches</h3>
                    <button type="button" id="reviewModalClose" class="modal-close" aria-label="Close review and keep current matches">×</button>
                </div>
                <p class="modal-description">Some titles had low-confidence or ambiguous matches. Uncheck any wrong match to skip it.</p>
                <div class="review-toolbar">
                    <input type="search" id="reviewSearch" class="review-search" placeholder="Filter review list..." aria-label="Filter matches to review">
                    <div class="review-bulk">
                        <button type="button" id="reviewSelectAllBtn" class="btn-ghost-sm" title="Applies to all review items">Select All</button>
                        <button type="button" id="reviewDeselectAllBtn" class="btn-ghost-sm" title="Applies to all review items">Deselect All</button>
                        <button type="button" id="reviewUncheckLowBtn" class="btn-ghost-sm" title="Applies to all review items">Uncheck &lt; 70%</button>
                    </div>
                    <span id="reviewCounter" class="review-counter" aria-live="polite">Keeping 0 of 0</span>
                </div>
            </div>

            <div class="review-header">
                <div>Keep</div>
                <div>Original Title</div>
                <div></div>
                <div>Matched Result</div>
                <div class="review-score-col">Score</div>
            </div>
            <div class="review-list" id="reviewList"></div>

            <div class="modal-actions">
                <p class="hint-text">Unchecked items will be excluded from matched exports.</p>
                <button type="button" class="btn-primary" id="confirmReviewBtn">Confirm &amp; Continue</button>
            </div>
        </div>
    </div>

    <div id="toastContainer" class="toast-container" aria-live="polite" aria-atomic="false"></div>

    <script type="module" src="app.js"></script>
</body>

</html>
```

- [ ] **Step 2: Replace `public/styles.css`**

```css
:root {
  --bg: #0a0a0a;
  --surface: #111111;
  --surface2: #1a1a1a;
  --border: #2a2a2a;
  --text: #e8e4dc;
  --muted: #8a8278;
  --accent: #c9a96e;
  --accent2: #8b5e3c;
  --accent-ink: #0a0a0a;
  --danger: #b84a4a;
  --blush: #c97070;
  --ok-bg: rgba(46, 125, 84, 0.16);
  --ok-fg: #6ee7a8;
  --ok-border: #2e7d54;
  --warn-bg: rgba(180, 125, 36, 0.16);
  --warn-fg: #e8c06e;
  --warn-border: #8a611c;
  --err-bg: rgba(155, 64, 64, 0.16);
  --err-fg: #f2a0a0;
  --err-border: #9b4040;
  --overlay-bg: rgba(0, 0, 0, 0.85);
  --card-shadow: 0 4px 24px rgba(0, 0, 0, 0.6);
  --header-shadow: 0 4px 20px rgba(0, 0, 0, 0.35);
  --radius: 3px;
  --font-serif: 'Cormorant Garamond', Georgia, serif;
  --font-mono: 'DM Mono', ui-monospace, SFMono-Regular, monospace;
  --transition: 0.2s cubic-bezier(0.4, 0, 0.2, 1);
  --header-h: 56px;
}

[data-theme="light"] {
  --bg: #f5f0e8;
  --surface: #ede8df;
  --surface2: #e5dfd4;
  --border: #cfc8bc;
  --text: #1a1714;
  --muted: #6a6258;
  --accent: #8b5e2c;
  --accent2: #c9a96e;
  --accent-ink: #f5f0e8;
  --danger: #9b2c2c;
  --blush: #a44747;
  --ok-bg: rgba(46, 125, 84, 0.12);
  --ok-fg: #1b5e3a;
  --ok-border: #2e7d54;
  --warn-bg: rgba(180, 125, 36, 0.14);
  --warn-fg: #7a4f0a;
  --warn-border: #9a6d1f;
  --err-bg: rgba(155, 44, 44, 0.1);
  --err-fg: #8b2020;
  --err-border: #9b2c2c;
  --overlay-bg: rgba(26, 23, 20, 0.65);
  --card-shadow: 0 4px 24px rgba(26, 23, 20, 0.12);
  --header-shadow: 0 4px 20px rgba(26, 23, 20, 0.08);
}

*,
*::before,
*::after {
  box-sizing: border-box;
  margin: 0;
  padding: 0;
}

html {
  scroll-behavior: smooth;
}

body {
  font-family: var(--font-mono);
  background: var(--bg);
  color: var(--text);
  min-height: 100vh;
  font-size: 13px;
  line-height: 1.6;
  -webkit-font-smoothing: antialiased;
  transition: background var(--transition), color var(--transition);
}

body.modal-open {
  overflow: hidden;
}

.hidden {
  display: none !important;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

:focus-visible {
  outline: 1px solid var(--accent);
  outline-offset: 2px;
}

/* Header */
header {
  position: sticky;
  top: 0;
  z-index: 100;
  height: var(--header-h);
  padding: 0 2rem;
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-bottom: 1px solid var(--border);
  backdrop-filter: blur(12px);
  background: color-mix(in srgb, var(--bg) 90%, transparent);
  transition: box-shadow var(--transition), background var(--transition), border-color var(--transition);
}

header.scrolled {
  box-shadow: var(--header-shadow);
}

.logo {
  font-family: var(--font-serif);
  font-size: 1.8rem;
  font-weight: 300;
  letter-spacing: 0.14em;
  color: var(--accent);
  text-decoration: none;
  display: flex;
  align-items: baseline;
  gap: 1px;
}

.logo > span:first-of-type {
  color: var(--text);
  font-style: italic;
}

.logo-blush {
  font-family: var(--font-mono);
  font-size: 10px;
  font-style: normal;
  letter-spacing: 0.06em;
  color: var(--blush);
  opacity: 0.78;
  margin-left: 8px;
  align-self: center;
}

.header-right {
  display: flex;
  align-items: center;
  gap: 0.75rem;
}

.header-link,
.theme-toggle {
  font-family: var(--font-mono);
  font-size: 11px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  padding: 6px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: none;
  color: var(--muted);
  text-decoration: none;
  cursor: pointer;
  transition: all var(--transition);
  white-space: nowrap;
}

.header-link:hover,
.theme-toggle:hover {
  border-color: var(--accent);
  color: var(--accent);
}

/* Main / Hero */
.main-content {
  min-height: calc(100vh - var(--header-h) - 140px);
}

.hero {
  max-width: 900px;
  margin: 0 auto;
  padding: 4.5rem 2rem 2.75rem;
  text-align: center;
  animation: fadeUp 0.45s ease both;
}

.hero-title {
  font-family: var(--font-serif);
  font-size: clamp(2.4rem, 5.5vw, 4.6rem);
  font-weight: 300;
  line-height: 1.02;
  letter-spacing: -0.02em;
  margin-bottom: 0.75rem;
  animation: fadeUp 0.45s ease 0.05s both;
}

.hero-title em {
  font-style: italic;
  color: var(--accent);
}

.hero-sub {
  font-size: 11px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--muted);
  margin-bottom: 0.5rem;
  animation: fadeUp 0.45s ease 0.1s both;
}

.hero-disclaimer {
  font-size: 10px;
  letter-spacing: 0.08em;
  font-style: italic;
  color: var(--blush);
  opacity: 0.85;
  margin-bottom: 2.25rem;
  animation: fadeUp 0.45s ease 0.15s both;
}

.extract-form {
  max-width: 640px;
  margin: 0 auto;
  text-align: left;
  animation: fadeUp 0.45s ease 0.2s both;
}

.input-wrapper {
  display: flex;
  gap: 0.5rem;
}

.url-field {
  position: relative;
  flex: 1;
  display: flex;
  align-items: center;
}

.url-input {
  width: 100%;
  padding: 0.85rem 2.5rem 0.85rem 1rem;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 13px;
  letter-spacing: 0.02em;
  transition: border-color var(--transition), background var(--transition);
}

.url-input::placeholder {
  color: var(--muted);
}

.url-input:focus {
  border-color: var(--accent);
  outline: none;
}

.url-input.invalid {
  border-color: var(--err-border);
}

.input-clear-btn {
  position: absolute;
  right: 0.5rem;
  width: 26px;
  height: 26px;
  background: none;
  border: none;
  border-radius: var(--radius);
  color: var(--muted);
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: color var(--transition);
}

.input-clear-btn:hover {
  color: var(--text);
}

.input-hint {
  margin-top: 0.5rem;
  font-size: 11px;
  color: var(--muted);
  text-align: center;
}

.input-hint.error {
  color: var(--err-fg);
}

/* Buttons */
.btn-primary {
  padding: 0.85rem 1.75rem;
  background: var(--accent);
  border: 1px solid var(--accent);
  border-radius: var(--radius);
  color: var(--accent-ink);
  font-family: var(--font-mono);
  font-size: 11px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  cursor: pointer;
  white-space: nowrap;
  transition: all var(--transition);
}

.btn-primary:hover:not(:disabled) {
  background: transparent;
  color: var(--accent);
}

.btn-primary:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.btn-outline,
.btn-ghost,
.btn-ghost-sm {
  font-family: var(--font-mono);
  font-size: 11px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: none;
  color: var(--text);
  padding: 0.6rem 1.1rem;
  cursor: pointer;
  white-space: nowrap;
  transition: all var(--transition);
}

.btn-outline {
  border-color: var(--accent);
  color: var(--accent);
}

.btn-outline:hover:not(:disabled) {
  background: var(--accent);
  color: var(--accent-ink);
}

.btn-ghost {
  color: var(--muted);
}

.btn-ghost:hover:not(:disabled) {
  border-color: var(--blush);
  color: var(--blush);
}

.btn-ghost-sm {
  font-size: 10px;
  padding: 0.4rem 0.65rem;
  color: var(--muted);
}

.btn-ghost-sm:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

/* Progress */
.progress-container {
  max-width: 640px;
  margin: 1.5rem auto 0;
}

.progress-bar {
  width: 100%;
  height: 2px;
  background: var(--border);
  overflow: hidden;
  margin-bottom: 0.6rem;
}

.progress-fill {
  height: 100%;
  width: 0%;
  background: var(--accent);
  transition: width 0.3s ease;
}

.progress-text {
  text-align: center;
  font-size: 11px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}

/* Banners */
.error-banner {
  max-width: 640px;
  margin: 1.25rem auto 0;
  padding: 0.75rem 1rem;
  border: 1px solid var(--err-border);
  border-radius: var(--radius);
  background: var(--err-bg);
  color: var(--err-fg);
  font-size: 12px;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.75rem;
  text-align: left;
}

.error-banner-text {
  flex: 1;
}

.banner-close {
  background: none;
  border: none;
  color: currentColor;
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  opacity: 0.8;
  transition: opacity var(--transition);
}

.banner-close:hover {
  opacity: 1;
}

/* Results Section */
.results-section,
.guides-section,
.footer {
  max-width: 1280px;
  margin-left: auto;
  margin-right: auto;
  padding-left: 2rem;
  padding-right: 2rem;
}

.results-section {
  margin-top: 1.5rem;
  animation: fadeUp 0.35s ease both;
}

.results-topbar {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 0.75rem;
  margin-bottom: 1.5rem;
  padding-bottom: 0.85rem;
  border-bottom: 1px solid var(--border);
}

.results-identity {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.75rem;
}

.results-heading {
  font-family: var(--font-serif);
  font-size: 1.85rem;
  font-weight: 300;
  letter-spacing: 0.02em;
}

.profile-badge {
  font-size: 10px;
  letter-spacing: 0.08em;
  color: var(--muted);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 2px 8px;
  background: var(--surface);
}

/* Stats Strip */
.stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 0.75rem;
  margin-bottom: 2.25rem;
}

.stat-item {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 1rem 1.25rem;
  text-align: left;
  color: var(--text);
  font-family: var(--font-mono);
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  cursor: pointer;
  transition: border-color var(--transition), background var(--transition);
}

.stat-item:hover {
  border-color: var(--accent);
}

.stat-item.active {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 8%, var(--surface));
}

.stat-label {
  font-size: 10px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--muted);
}

.stat-value {
  font-family: var(--font-serif);
  font-size: 2rem;
  font-weight: 300;
  line-height: 1.1;
  font-variant-numeric: tabular-nums;
}

.stat-value.warn {
  color: var(--warn-fg);
}

.stat-value.blush {
  color: var(--blush);
}

/* Pipeline */
.pipeline-steps {
  display: flex;
  align-items: center;
  gap: 1rem;
  margin-bottom: 1rem;
}

.pipeline-step {
  font-size: 10px;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: var(--muted);
  white-space: nowrap;
}

.pipeline-step.active {
  color: var(--text);
}

.pipeline-step.done {
  color: var(--accent);
}

.pipeline-step.locked {
  opacity: 0.55;
}

.pipeline-connector {
  flex: 1;
  height: 1px;
  background: var(--border);
}

.pipeline-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1.25rem;
  margin-bottom: 3rem;
}

.pipeline-grid.single-col {
  grid-template-columns: 1fr;
}

.export-group {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 1.5rem;
}

.export-title {
  font-family: var(--font-serif);
  font-size: 1.35rem;
  font-weight: 400;
  letter-spacing: 0.02em;
  display: flex;
  align-items: baseline;
  gap: 0.65rem;
  margin-bottom: 1.1rem;
  padding-bottom: 0.75rem;
  border-bottom: 1px solid var(--border);
}

.step-num,
.guide-num {
  font-family: var(--font-serif);
  font-size: 1.5rem;
  font-weight: 300;
  color: var(--accent);
  line-height: 1;
}

.verify-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.75rem;
}

.export-actions {
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
}

.btn-export {
  width: 100%;
  padding: 0.85rem 1rem;
  background: var(--surface2);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 12px;
  text-align: left;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  transition: all var(--transition);
}

.btn-export.primary {
  border-color: var(--accent);
}

.btn-export:hover:not(:disabled) {
  background: var(--bg);
  border-color: var(--accent);
}

.btn-export.verified {
  border-color: var(--ok-border);
  background: var(--ok-bg);
  color: var(--ok-fg);
}

.btn-export:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.label-secondary {
  font-size: 10px;
  letter-spacing: 0.04em;
  color: var(--muted);
}

.import-banner {
  margin-top: 1rem;
  padding: 0.75rem 1rem;
  border-radius: var(--radius);
  border: 1px solid var(--ok-border);
  background: var(--ok-bg);
  color: var(--ok-fg);
  font-size: 12px;
}

.import-banner.warning {
  border-color: var(--warn-border);
  background: var(--warn-bg);
  color: var(--warn-fg);
}

.import-banner.error {
  border-color: var(--err-border);
  background: var(--err-bg);
  color: var(--err-fg);
}

/* Section Divider */
.section-divider {
  display: flex;
  align-items: center;
  gap: 1.25rem;
  margin-bottom: 1.5rem;
}

.divider-label {
  font-size: 11px;
  letter-spacing: 0.22em;
  text-transform: uppercase;
  color: var(--muted);
  white-space: nowrap;
}

.divider-line {
  flex: 1;
  height: 1px;
  background: var(--border);
}

.divider-sub {
  font-size: 10px;
  font-style: italic;
  color: var(--blush);
  white-space: nowrap;
}

.divider-meta {
  font-size: 11px;
  color: var(--muted);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

/* Library Toolbar */
.library-toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 1.5rem;
}

.library-search,
.review-search,
.sort-select {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 12px;
  padding: 0.55rem 0.85rem;
  transition: border-color var(--transition);
}

.library-search {
  min-width: 200px;
  flex: 1 1 220px;
  max-width: 320px;
}

.library-search:focus,
.review-search:focus,
.sort-select:focus {
  border-color: var(--accent);
  outline: none;
}

.filter-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}

.chip {
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  padding: 0.45rem 0.7rem;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  color: var(--muted);
  cursor: pointer;
  font-variant-numeric: tabular-nums;
  transition: all var(--transition);
}

.chip:hover {
  border-color: var(--accent);
  color: var(--text);
}

.chip.active {
  border-color: var(--accent);
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 10%, var(--surface));
}

.toolbar-right {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.5rem;
}

.target-toggle {
  display: flex;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  overflow: hidden;
}

.target-btn {
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  padding: 0.5rem 0.75rem;
  background: var(--surface);
  border: none;
  color: var(--muted);
  cursor: pointer;
  transition: all var(--transition);
}

.target-btn + .target-btn {
  border-left: 1px solid var(--border);
}

.target-btn.active {
  background: color-mix(in srgb, var(--accent) 14%, var(--surface));
  color: var(--accent);
}

/* Poster Grid & Cards */
.subscriptions-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(144px, 1fr));
  gap: 1rem;
}

.subscription-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  animation: cardEnter 0.28s ease both;
  transition: border-color var(--transition), transform var(--transition), box-shadow var(--transition);
}

.subscription-card[role="link"] {
  cursor: pointer;
}

.subscription-card:hover {
  border-color: var(--accent);
  transform: translateY(-4px);
  box-shadow: var(--card-shadow);
}

.card-cover {
  aspect-ratio: 2 / 3;
  background: var(--surface2);
  overflow: hidden;
  position: relative;
}

.subscription-image {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.img-loading {
  animation: pulse 1.5s ease-in-out infinite;
}

.img-loaded {
  animation: imgReveal 0.35s ease both;
}

.cover-fallback {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.35rem;
  padding: 0.75rem;
  background: var(--surface2);
  color: var(--muted);
  text-align: center;
}

.cover-monogram {
  font-family: var(--font-serif);
  font-size: 2.6rem;
  font-weight: 300;
  line-height: 1;
}

.cover-fallback-label {
  font-size: 9px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
}

.subscription-info {
  padding: 0.65rem 0.7rem;
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
  flex: 1;
}

.subscription-title {
  font-size: 12px;
  line-height: 1.38;
  color: var(--text);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.card-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem;
  margin-top: auto;
}

.badge {
  font-size: 9px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  padding: 2px 5px;
  border-radius: 2px;
  border: 1px solid var(--border);
  text-decoration: none;
  line-height: 1.25;
  white-space: nowrap;
}

a.badge:hover {
  filter: brightness(1.15);
}

.badge-ok {
  background: var(--ok-bg);
  color: var(--ok-fg);
  border-color: var(--ok-border);
}

.badge-warn {
  background: var(--warn-bg);
  color: var(--warn-fg);
  border-color: var(--warn-border);
}

.badge-err {
  background: var(--err-bg);
  color: var(--err-fg);
  border-color: var(--err-border);
}

.badge-muted {
  background: var(--surface2);
  color: var(--muted);
  border-color: var(--border);
}

/* Empty & Load More */
.empty-state {
  text-align: center;
  padding: 3.5rem 1.5rem;
  border: 1px dashed var(--border);
  border-radius: var(--radius);
  background: var(--surface);
}

.empty-state-title {
  font-family: var(--font-serif);
  font-size: 1.9rem;
  font-weight: 300;
  margin-bottom: 0.4rem;
}

.empty-state-sub {
  font-size: 12px;
  font-style: italic;
  color: var(--blush);
  margin-bottom: 1.25rem;
}

.load-more-wrap {
  display: flex;
  justify-content: center;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.75rem;
  margin-top: 2rem;
}

/* Guides Section */
.guides-section {
  margin-top: 3.5rem;
}

.guides-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 1.25rem;
}

.guide-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  overflow: hidden;
  transition: border-color var(--transition), transform var(--transition), box-shadow var(--transition);
}

.guide-card:hover {
  border-color: var(--accent);
  transform: translateY(-2px);
  box-shadow: var(--card-shadow);
}

.guide-header {
  padding: 1.25rem;
  background: var(--surface2);
  border-bottom: 1px solid var(--border);
  display: flex;
  align-items: baseline;
  gap: 0.85rem;
}

.guide-header.anilist,
.guide-header.mal,
.guide-header.comix {
  border-left: none;
}

.guide-header h4 {
  font-family: var(--font-serif);
  font-size: 1.35rem;
  font-weight: 400;
  color: var(--text);
  margin-bottom: 0.15rem;
}

.guide-tag {
  font-size: 10px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--muted);
}

.guide-steps {
  padding: 1.25rem 1.25rem 1.25rem 2.25rem;
  font-size: 12px;
  color: var(--muted);
  line-height: 1.7;
}

.guide-steps li {
  margin-bottom: 0.65rem;
}

.guide-steps li:last-child {
  margin-bottom: 0;
}

.guide-steps strong {
  color: var(--text);
  font-weight: 400;
}

.guide-link {
  color: var(--accent);
  text-decoration: none;
}

.guide-link:hover {
  text-decoration: underline;
}

/* Footer */
.footer {
  margin-top: 4rem;
  padding-top: 2rem;
  padding-bottom: 2.5rem;
  border-top: 1px solid var(--border);
  text-align: center;
}

.footer-copy {
  font-size: 11px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--muted);
}

.footer-note {
  margin-top: 0.35rem;
  font-size: 10px;
  font-style: italic;
  color: var(--blush);
  opacity: 0.78;
}

/* Modals */
.modal-overlay {
  position: fixed;
  inset: 0;
  background: var(--overlay-bg);
  backdrop-filter: blur(6px);
  display: flex;
  justify-content: center;
  align-items: center;
  z-index: 600;
  padding: 1.5rem;
}

.modal-content {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  box-shadow: var(--card-shadow);
  padding: 2rem;
  width: 100%;
  max-width: 440px;
  text-align: left;
  animation: modalPop 0.25s cubic-bezier(0.34, 1.4, 0.64, 1);
}

.modal-title {
  font-family: var(--font-serif);
  font-size: 1.65rem;
  font-weight: 300;
  color: var(--text);
  margin-bottom: 0.35rem;
}

.modal-description {
  font-size: 12px;
  color: var(--muted);
  margin-bottom: 1.25rem;
}

.modal-stats {
  display: flex;
  justify-content: space-between;
  gap: 1rem;
  margin-top: 0.75rem;
  font-size: 11px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}

.modal-caption {
  margin-top: 0.75rem;
  font-size: 10px;
  font-style: italic;
  color: var(--blush);
}

.import-stats {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 0.5rem;
  margin-top: 0.85rem;
  padding-top: 0.85rem;
  border-top: 1px solid var(--border);
  font-size: 11px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}

.import-stats .stat-ok {
  color: var(--ok-fg);
}

.import-stats .stat-err {
  color: var(--err-fg);
}

/* Review Modal */
.review-modal-content {
  max-width: 1000px;
  width: 95%;
  height: min(82vh, 800px);
  padding: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.review-top {
  flex-shrink: 0;
  padding: 1.25rem 1.5rem 1rem;
  border-bottom: 1px solid var(--border);
}

.review-top .modal-description {
  margin-bottom: 0;
}

.review-top-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
}

.modal-close {
  background: none;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  color: var(--muted);
  width: 32px;
  height: 32px;
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: color var(--transition), border-color var(--transition), transform var(--transition);
}

.modal-close:hover {
  color: var(--blush);
  border-color: var(--blush);
  transform: rotate(90deg);
}

.review-toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  align-items: center;
  justify-content: space-between;
  margin-top: 0.85rem;
}

.review-search {
  min-width: 180px;
  flex: 1 1 200px;
  max-width: 280px;
  padding: 0.42rem 0.7rem;
}

.review-bulk {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}

.review-counter {
  font-size: 11px;
  letter-spacing: 0.06em;
  color: var(--accent);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.review-header {
  flex-shrink: 0;
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr) 28px minmax(0, 1fr) 110px;
  gap: 0.85rem;
  padding: 0.65rem 1.25rem;
  background: var(--surface2);
  border-bottom: 1px solid var(--border);
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.12em;
  color: var(--muted);
  align-items: center;
}

.review-score-col {
  text-align: right;
}

.review-list {
  flex: 1;
  overflow-y: auto;
  background: var(--bg);
}

.review-item {
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr) 28px minmax(0, 1fr) 110px;
  gap: 0.85rem;
  padding: 0.75rem 1.25rem;
  border-bottom: 1px solid var(--border);
  align-items: center;
  transition: background var(--transition);
}

.review-item:hover {
  background: var(--surface);
}

.review-item:last-child {
  border-bottom: none;
}

.review-empty {
  padding: 2.5rem 1rem;
  text-align: center;
  font-size: 12px;
  font-style: italic;
  color: var(--muted);
}

.review-checkbox {
  width: 1rem;
  height: 1rem;
  cursor: pointer;
  accent-color: var(--accent);
  margin: auto;
}

.title-cell {
  font-size: 12px;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.arrow-cell {
  color: var(--muted);
  display: flex;
  justify-content: center;
  align-items: center;
}

.match-cell {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  overflow: hidden;
}

.match-title {
  font-size: 12px;
  color: var(--accent);
  text-decoration: none;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

a.match-title:hover {
  text-decoration: underline;
}

.match-meta {
  font-size: 10px;
  color: var(--muted);
  letter-spacing: 0.04em;
}

.score-cell {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 0.2rem;
}

.match-score {
  padding: 0.18rem 0.48rem;
  border-radius: 2px;
  font-size: 11px;
  display: inline-block;
  font-variant-numeric: tabular-nums;
}

.score-high {
  background: var(--ok-bg);
  color: var(--ok-fg);
  border: 1px solid var(--ok-border);
}

.score-med {
  background: var(--warn-bg);
  color: var(--warn-fg);
  border: 1px solid var(--warn-border);
}

.score-low {
  background: var(--err-bg);
  color: var(--err-fg);
  border: 1px solid var(--err-border);
}

.score-cue {
  font-size: 9px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--warn-fg);
}

.modal-actions {
  flex-shrink: 0;
  padding: 1rem 1.5rem;
  border-top: 1px solid var(--border);
  background: var(--surface);
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 1rem;
  flex-wrap: wrap;
}

.hint-text {
  font-size: 11px;
  color: var(--muted);
}

/* Toasts */
.toast-container {
  position: fixed;
  top: calc(var(--header-h) + 12px);
  right: 1.5rem;
  z-index: 999;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  max-width: min(380px, calc(100vw - 2rem));
  pointer-events: none;
}

.toast {
  background: var(--surface);
  border: 1px solid var(--accent);
  border-radius: var(--radius);
  color: var(--text);
  padding: 0.7rem 1rem;
  font-size: 11px;
  letter-spacing: 0.05em;
  line-height: 1.45;
  box-shadow: var(--card-shadow);
  cursor: pointer;
  pointer-events: auto;
  animation: slideInRight 0.22s ease both;
}

.toast-info,
.toast-success {
  border-color: var(--accent);
}

.toast-warning {
  border-color: var(--warn-border);
  color: var(--warn-fg);
}

.toast-error {
  border-color: var(--err-border);
  color: var(--err-fg);
}

.toast.leaving {
  animation: notifOut 0.22s ease forwards;
}

/* Scrollbar */
::-webkit-scrollbar {
  width: 4px;
  height: 4px;
}

::-webkit-scrollbar-track {
  background: transparent;
}

::-webkit-scrollbar-thumb {
  background: var(--border);
}

::-webkit-scrollbar-thumb:hover {
  background: var(--muted);
}

/* Animations */
@keyframes fadeUp {
  from {
    opacity: 0;
    transform: translateY(16px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@keyframes cardEnter {
  from {
    opacity: 0;
    transform: translateY(12px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@keyframes pulse {
  0%, 100% {
    opacity: 0.4;
  }
  50% {
    opacity: 1;
  }
}

@keyframes imgReveal {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

@keyframes modalPop {
  from {
    opacity: 0;
    transform: scale(0.95) translateY(10px);
  }
  to {
    opacity: 1;
    transform: scale(1) translateY(0);
  }
}

@keyframes slideInRight {
  from {
    opacity: 0;
    transform: translateX(20px);
  }
  to {
    opacity: 1;
    transform: translateX(0);
  }
}

@keyframes notifOut {
  to {
    transform: translateX(120%);
    opacity: 0;
  }
}

/* Responsive */
@media (min-width: 1400px) {
  .results-section,
  .guides-section,
  .footer {
    max-width: 1320px;
  }

  .subscriptions-grid {
    grid-template-columns: repeat(auto-fill, minmax(156px, 1fr));
  }
}

@media (max-width: 768px) {
  header,
  .results-section,
  .guides-section,
  .footer {
    padding-left: 1.25rem;
    padding-right: 1.25rem;
  }

  .hero {
    padding: 3rem 1.25rem 2rem;
  }

  .input-wrapper {
    flex-direction: column;
  }

  #extractBtn {
    width: 100%;
  }

  .pipeline-grid,
  .verify-grid,
  .guides-grid {
    grid-template-columns: 1fr;
  }

  .library-search {
    max-width: none;
    flex: 1 1 100%;
  }

  .review-header {
    display: none;
  }

  .review-item {
    grid-template-columns: 32px minmax(0, 1fr) auto;
    grid-template-areas:
      "check title score"
      "check match match";
    gap: 0.35rem 0.65rem;
    padding: 0.75rem 1rem;
  }

  .review-checkbox {
    grid-area: check;
    align-self: start;
    margin-top: 2px;
  }

  .title-cell {
    grid-area: title;
    white-space: normal;
    font-size: 12px;
  }

  .arrow-cell {
    display: none;
  }

  .match-cell {
    grid-area: match;
    font-size: 11px;
  }

  .match-cell::before {
    content: "→ ";
    color: var(--muted);
  }

  .score-cell {
    grid-area: score;
    align-self: start;
  }
}

@media (max-width: 640px) {
  .logo {
    font-size: 1.4rem;
  }

  .logo-blush {
    display: none;
  }

  .header-link,
  .theme-toggle {
    padding: 5px 9px;
    font-size: 10px;
  }

  .subscriptions-grid {
    grid-template-columns: repeat(auto-fill, minmax(105px, 1fr));
  }

  .toast-container {
    left: 1rem;
    right: 1rem;
    max-width: none;
  }
}

@media (max-width: 420px) {
  .divider-sub {
    display: none;
  }

  .subscriptions-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 8px;
  }

  .subscription-info {
    padding: 0.5rem;
  }

  .subscription-title {
    font-size: 11px;
  }

  .stats {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .theme-toggle,
  .btn-outline,
  .btn-ghost {
    padding: 6px 10px;
    font-size: 10px;
  }
}

@media (prefers-reduced-motion: reduce) {
  html {
    scroll-behavior: auto;
  }

  *,
  *::before,
  *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
  }
}
```

- [ ] **Step 3: Check HTML/CSS sanity (zero `<style>`, balanced external link `rel`, CSS contract selectors)**

Run: `node -e "const fs=require('fs'); const h=fs.readFileSync('public/index.html','utf8'); const c=fs.readFileSync('public/styles.css','utf8'); console.log({ styleTags:(h.match(/<style/gi)||[]).length, blanks:(h.match(/target=\"_blank\"/g)||[]).length, rels:(h.match(/rel=\"noopener noreferrer\"/g)||[]).length, dialogs:(h.match(/role=\"dialog\"/g)||[]).length, ariaModals:(h.match(/aria-modal=\"true\"/g)||[]).length, hasLight:c.includes('[data-theme=\"light\"]'), hasReducedMotion:c.includes('prefers-reduced-motion') });"`
Expected: `{ styleTags: 0, blanks: 4, rels: 4, dialogs: 3, ariaModals: 3, hasLight: true, hasReducedMotion: true }`

- [ ] **Step 4: Commit Task 2**

```powershell
git add public/index.html public/styles.css; if ($?) { git commit -m "feat(ui): rebuild TsunSync markup and token-driven dark/light stylesheet" }
```

---

### Task 3: Frontend ES Module Controller (`public/app.js`) and Expanded Contract Tests (`test/frontend.test.js`)

**Files:**
- Modify: `test/frontend.test.js`
- Replace: `public/app.js`

**Interfaces:**
- Consumes:
  - All exports from `./helpers.js` (`PAGE_SIZE`, `isValidProfileUrlInput`, `getSubscriptionMatchState`, `resolveActiveViewTarget`, `computeLibraryStats`, `filterAndSortSubscriptions`, `getCoverMonogram`, `truncateUserId`, `formatMediaKind`, `updateEtaSamples`, `computeSmoothedEta`, `formatEta`).
  - All IDs & classes created in Task 2 (`public/index.html`, `public/styles.css`).
  - Existing backend routes: `GET /api/config`, `POST /api/extract`, `GET /api/session/:id`, `GET /api/session/:id?summary=1`, `POST /api/enrich`, `POST /api/update`, `GET /api/download/:id/:format`, `GET /api/auth/anilist/login`, `POST /api/import/anilist`.
- Produces: complete interactive `TsunSync` frontend matching Spec Sections 1–3 with zero `innerHTML` and all contract tests green.

- [ ] **Step 1: Expand `test/frontend.test.js` (TDD red step)**

Replace `test/frontend.test.js` with:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const appJs = fs.readFileSync(path.resolve('public/app.js'), 'utf8');
const helpersJs = fs.readFileSync(path.resolve('public/helpers.js'), 'utf8');
const indexHtml = fs.readFileSync(path.resolve('public/index.html'), 'utf8');
const stylesCss = fs.readFileSync(path.resolve('public/styles.css'), 'utf8');

test('frontend uses XSS-safe DOM APIs, persistent error banner, and safe external URLs', () => {
  assert.equal(appJs.includes('div.innerHTML'), false);
  assert.ok(appJs.includes('safeHttpUrl('));
  assert.ok(appJs.includes('noopener,noreferrer'));
  assert.ok(appJs.includes('?summary=1'));
  assert.equal(appJs.includes('/api/job/'), false);
  assert.ok(indexHtml.includes('id="errorBanner"'));
  assert.ok(stylesCss.includes('.error-banner'));
});

test('index.html uses rel="noopener noreferrer" on all external target="_blank" links', () => {
  const blankMatches = indexHtml.match(/target="_blank"/g) || [];
  const relMatches = indexHtml.match(/rel="noopener noreferrer"/g) || [];
  assert.ok(blankMatches.length >= 3);
  assert.equal(relMatches.length, blankMatches.length);
});

test('frontend uses readJsonSafe instead of unguarded response.json() / startRes.json() before .ok checks', () => {
  assert.ok(appJs.includes('async function readJsonSafe('));
  assert.ok(appJs.includes('readJsonSafe(response)'));
  assert.ok(appJs.includes('readJsonSafe(startRes)'));
  assert.equal(appJs.includes('await response.json()'), false);
  assert.equal(appJs.includes('await startRes.json()'), false);
});

test('frontend includes AniList dual verification, MAL XML button, OAuth redirect handling, and import modal safely', () => {
  for (const id of [
    'id="anilistImportBtn"',
    'id="downloadMalXmlBtn"',
    'id="downloadMuTxtBtn"',
    'id="importModal"',
    'id="importBanner"',
    'data-target="mangaupdates"',
    'data-target="anilist"'
  ]) {
    assert.ok(indexHtml.includes(id), `Missing ${id} in public/index.html`);
  }
  for (const sym of [
    '/api/config',
    '/api/auth/anilist/login',
    '/api/import/anilist',
    'history.replaceState',
    'readJsonSafe('
  ]) {
    assert.ok(appJs.includes(sym), `Missing ${sym} in public/app.js`);
  }
  assert.equal(/\binnerHTML\b/.test(appJs), false);
  assert.equal(/\binnerHTML\b/.test(helpersJs), false);
});

test('Phase 4 matrix: frontend DOM contracts, security rules, and docs/gitignore checks (25 cases)', async (t) => {
  const readme = fs.readFileSync(path.resolve('README.md'), 'utf8');
  const gitignore = fs.readFileSync(path.resolve('.gitignore'), 'utf8');

  const htmlIds = [
    'id="step1Group"', 'id="step2Group"', 'id="anilistImportBtn"', 'id="downloadMalXmlBtn"',
    'id="downloadMuTxtBtn"', 'id="importModal"', 'id="importFill"', 'id="importCount"',
    'id="importAdded"', 'id="importSkipped"', 'id="importFailed"', 'id="importBanner"',
    'id="enrichModalDesc"', 'https://anilist.co', 'https://myanimelist.net/import.php',
    'https://mangafire.to/user/list/import', 'https://comix.to/user/bookmarks?tab=import'
  ];
  for (const needle of htmlIds) {
    await t.test(`index.html contains ${needle}`, () => assert.ok(indexHtml.includes(needle)));
  }

  for (const rule of ['.verify-grid', '.btn-export.verified', '.import-banner', '.import-stats', '.guide-header.anilist']) {
    await t.test(`styles.css defines ${rule}`, () => assert.ok(stylesCss.includes(rule)));
  }

  await t.test('.gitignore ignores cache_anilist.json', () => assert.ok(gitignore.includes('cache_anilist.json')));
  await t.test('README documents ANILIST_CLIENT_ID and ANILIST_REDIRECT_URI', () => {
    assert.ok(readme.includes('ANILIST_CLIENT_ID'));
    assert.ok(readme.includes('ANILIST_REDIRECT_URI'));
  });
  await t.test('app.js scopes downloads to .btn-export[data-file]', () => {
    assert.ok(appJs.includes('.btn-export[data-file]'));
    assert.ok(appJs.includes('syncActionButtons()'));
  });
});

test('TsunSync UI revamp contracts: FOUC guard, tokens, ARIA, modular helpers, and toast/modal rules', async (t) => {
  await t.test('index.html has FOUC theme guard, module script, fonts, and zero inline <style>', () => {
    assert.equal(/<style[\s>]/i.test(indexHtml), false);
    assert.ok(indexHtml.includes('tsun_sync_theme'));
    assert.ok(indexHtml.includes('try {'));
    assert.ok(indexHtml.includes('<script type="module" src="app.js"></script>'));
    assert.ok(indexHtml.includes('Cormorant+Garamond'));
    assert.ok(indexHtml.includes('DM+Mono'));
  });

  const newIds = [
    'themeToggle', 'clearUrlBtn', 'urlValidationHint', 'errorBannerText', 'errorBannerClose',
    'startOverBtn', 'profileIdBadge', 'statsStrip', 'pipelineGrid', 'pipeStepVerify',
    'pipeStepExport', 'libraryControls', 'librarySearch', 'filterChips', 'viewTargetToggle',
    'librarySort', 'libraryMetaCount', 'libraryEmpty', 'loadMoreBar', 'loadMoreBtn',
    'showAllBtn', 'enrichModalTitle', 'enrichModalCaption', 'importModalTitle', 'importEta',
    'reviewSearch', 'reviewSelectAllBtn', 'reviewDeselectAllBtn', 'reviewUncheckLowBtn',
    'reviewCounter', 'reviewModalClose', 'toastContainer', 'guidesSection'
  ];
  for (const id of newIds) {
    await t.test(`index.html defines id="${id}"`, () => assert.ok(indexHtml.includes(`id="${id}"`)));
  }

  await t.test('every role="dialog" has aria-modal="true" and aria-labelledby', () => {
    const dialogs = indexHtml.match(/<div[^>]*role="dialog"[^>]*>/g) || [];
    assert.equal(dialogs.length, 3);
    for (const tag of dialogs) {
      assert.ok(tag.includes('aria-modal="true"'), tag);
      assert.ok(/aria-labelledby="[^"]+"/.test(tag), tag);
    }
  });

  await t.test('styles.css defines dark/light/semantic tokens, accessibility, and mobile review grid', () => {
    for (const token of [
      ':root', '[data-theme="light"]', '--ok-fg', '--warn-fg', '--err-fg',
      'prefers-reduced-motion', ':focus-visible', 'body.modal-open',
      '.cover-fallback', '.toast-container', '.badge-ok', '.badge-warn',
      '.badge-err', '.import-banner.warning', 'grid-template-areas'
    ]) {
      assert.ok(stylesCss.includes(token), `Missing CSS token/rule: ${token}`);
    }
    const reviewStart = stylesCss.indexOf('/* Review Modal */');
    assert.ok(reviewStart > 0);
    const reviewBlock = stylesCss.slice(reviewStart, stylesCss.indexOf('/* Toasts */'));
    for (const hex of ['#1f1f1f', '#222', '#111', '#333', '#0a0a0a']) {
      assert.equal(reviewBlock.includes(hex), false, `Found hardcoded hex ${hex} in Review Modal CSS`);
    }
  });

  await t.test('app.js imports helpers.js, uses sessionStorage/localStorage, and eliminates inline toast styles', () => {
    for (const sym of [
      './helpers.js',
      'tsun_sync_session_id',
      'tsun_sync_theme',
      'DocumentFragment',
      'MAX_POLL_ERRORS',
      'trapFocusInModal',
      'syncBodyModalLock'
    ]) {
      assert.ok(appJs.includes(sym), `Missing ${sym} in public/app.js`);
    }
    assert.equal(appJs.includes('Object.assign(toast.style'), false);
  });
});
```

- [ ] **Step 2: Run `node --test test/frontend.test.js` to verify new tests fail**

Run: `node --test test/frontend.test.js`
Expected: FAIL on missing new `app.js` imports/symbols (`./helpers.js`, `tsun_sync_session_id`, `MAX_POLL_ERRORS`, etc.).

- [ ] **Step 3: Replace `public/app.js`**

```js
import {
  PAGE_SIZE,
  isValidProfileUrlInput,
  getSubscriptionMatchState,
  resolveActiveViewTarget,
  computeLibraryStats,
  filterAndSortSubscriptions,
  getCoverMonogram,
  truncateUserId,
  formatMediaKind,
  updateEtaSamples,
  computeSmoothedEta,
  formatEta
} from './helpers.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const THEME_STORAGE_KEY = 'tsun_sync_theme';
const SESSION_STORAGE_KEY = 'tsun_sync_session_id';
const MAX_POLL_ERRORS = 3;
const MAX_TOASTS = 3;
const DEFAULT_URL_HINT = 'Format: https://weebcentral.com/users/{id}/profiles';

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

const elements = {
  siteHeader: document.getElementById('siteHeader'),
  themeToggle: document.getElementById('themeToggle'),
  form: document.getElementById('extractForm'),
  urlInput: document.getElementById('profileUrl'),
  clearUrlBtn: document.getElementById('clearUrlBtn'),
  urlValidationHint: document.getElementById('urlValidationHint'),
  extractBtn: document.getElementById('extractBtn'),
  progressContainer: document.getElementById('progressContainer'),
  progressFill: document.getElementById('progressFill'),
  progressText: document.getElementById('progressText'),
  errorBanner: document.getElementById('errorBanner'),
  errorBannerText: document.getElementById('errorBannerText'),
  errorBannerClose: document.getElementById('errorBannerClose'),
  resultsSection: document.getElementById('resultsSection'),
  profileIdBadge: document.getElementById('profileIdBadge'),
  startOverBtn: document.getElementById('startOverBtn'),
  statsStrip: document.getElementById('statsStrip'),
  totalCount: document.getElementById('totalCount'),
  pipeStepVerify: document.getElementById('pipeStepVerify'),
  pipeStepExport: document.getElementById('pipeStepExport'),
  pipelineGrid: document.getElementById('pipelineGrid'),
  step1Group: document.getElementById('step1Group'),
  step2Group: document.getElementById('step2Group'),
  anilistImportBtn: document.getElementById('anilistImportBtn'),
  downloadMalXmlBtn: document.getElementById('downloadMalXmlBtn'),
  downloadMuTxtBtn: document.getElementById('downloadMuTxtBtn'),
  importBanner: document.getElementById('importBanner'),
  libraryControls: document.getElementById('libraryControls'),
  librarySearch: document.getElementById('librarySearch'),
  filterChips: document.getElementById('filterChips'),
  viewTargetToggle: document.getElementById('viewTargetToggle'),
  librarySort: document.getElementById('librarySort'),
  libraryMetaCount: document.getElementById('libraryMetaCount'),
  subscriptionsList: document.getElementById('subscriptionsList'),
  libraryEmpty: document.getElementById('libraryEmpty'),
  loadMoreBar: document.getElementById('loadMoreBar'),
  loadMoreBtn: document.getElementById('loadMoreBtn'),
  showAllBtn: document.getElementById('showAllBtn'),
  enrichModal: document.getElementById('enrichModal'),
  enrichModalTitle: document.getElementById('enrichModalTitle'),
  enrichModalDesc: document.getElementById('enrichModalDesc'),
  enrichModalCaption: document.getElementById('enrichModalCaption'),
  enrichmentFill: document.getElementById('enrichmentFill'),
  enrichmentCount: document.getElementById('enrichmentCount'),
  enrichmentEta: document.getElementById('enrichmentEta'),
  importModal: document.getElementById('importModal'),
  importModalTitle: document.getElementById('importModalTitle'),
  importFill: document.getElementById('importFill'),
  importCount: document.getElementById('importCount'),
  importEta: document.getElementById('importEta'),
  importAdded: document.getElementById('importAdded'),
  importSkipped: document.getElementById('importSkipped'),
  importFailed: document.getElementById('importFailed'),
  reviewModal: document.getElementById('reviewModal'),
  reviewModalTitle: document.getElementById('reviewModalTitle'),
  reviewModalClose: document.getElementById('reviewModalClose'),
  reviewSearch: document.getElementById('reviewSearch'),
  reviewSelectAllBtn: document.getElementById('reviewSelectAllBtn'),
  reviewDeselectAllBtn: document.getElementById('reviewDeselectAllBtn'),
  reviewUncheckLowBtn: document.getElementById('reviewUncheckLowBtn'),
  reviewCounter: document.getElementById('reviewCounter'),
  reviewList: document.getElementById('reviewList'),
  confirmReviewBtn: document.getElementById('confirmReviewBtn'),
  toastContainer: document.getElementById('toastContainer')
};

let activeReviewKeydown = null;
let lastReviewFocusEl = null;

function readStorage(store, key) {
  try {
    return store.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(store, key, value) {
  try {
    store.setItem(key, value);
  } catch {}
}

function removeStorage(store, key) {
  try {
    store.removeItem(key);
  } catch {}
}

function prefersReducedMotion() {
  return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
}

function syncThemeButton() {
  if (!elements.themeToggle) return;
  const isLight = document.documentElement.dataset.theme === 'light';
  elements.themeToggle.textContent = isLight ? 'Too dark' : 'Too bright';
  elements.themeToggle.setAttribute('aria-label', isLight ? 'Switch to dark theme' : 'Switch to light theme');
  elements.themeToggle.setAttribute('aria-pressed', String(isLight));
}

function toggleTheme() {
  const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  document.documentElement.dataset.theme = next;
  writeStorage(localStorage, THEME_STORAGE_KEY, next);
  syncThemeButton();
}

function syncBodyModalLock() {
  const anyOpen = [elements.enrichModal, elements.importModal, elements.reviewModal].some(
    (el) => el && !el.classList.contains('hidden')
  );
  document.body.classList.toggle('modal-open', anyOpen);
}

function trapFocusInModal(modalEl, event) {
  const selector =
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
  const focusables = [...modalEl.querySelectorAll(selector)].filter((el) => el.offsetParent !== null);
  if (focusables.length === 0) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

document.addEventListener('DOMContentLoaded', async () => {
  setupEventListeners();
  syncThemeButton();
  await loadConfig();

  const params = new URLSearchParams(window.location.search);
  const sessionIdParam = params.get('sessionId');
  const anilistParam = params.get('anilist');

  if (sessionIdParam || anilistParam) {
    window.history.replaceState({}, '', window.location.pathname);
    await handleOAuthQueryParams(sessionIdParam, anilistParam);
    return;
  }

  const savedId = readStorage(sessionStorage, SESSION_STORAGE_KEY);
  if (savedId && UUID_RE.test(savedId)) {
    await restoreSavedSession(savedId);
  }
});

function setupEventListeners() {
  if (elements.themeToggle) {
    elements.themeToggle.addEventListener('click', toggleTheme);
  }

  window.addEventListener(
    'scroll',
    () => {
      if (elements.siteHeader) {
        elements.siteHeader.classList.toggle('scrolled', window.scrollY > 8);
      }
    },
    { passive: true }
  );

  elements.form.addEventListener('submit', handleExtract);
  elements.urlInput.addEventListener('input', handleUrlInput);
  elements.urlInput.addEventListener('blur', handleUrlBlur);
  elements.clearUrlBtn?.addEventListener('click', clearUrlInput);
  elements.errorBannerClose?.addEventListener('click', () => setErrorBanner(null));
  elements.startOverBtn?.addEventListener('click', startOver);

  document.querySelectorAll('[data-target]').forEach((btn) => {
    btn.addEventListener('click', handleVerifyClick);
  });
  document.querySelectorAll('.btn-export[data-file]').forEach((btn) => {
    btn.addEventListener('click', handleDownload);
  });
  elements.anilistImportBtn?.addEventListener('click', handleAniListImportClick);

  elements.librarySearch?.addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    state.visibleLimit = PAGE_SIZE;
    renderLibrary();
  });

  elements.librarySort?.addEventListener('change', (e) => {
    state.sort = e.target.value;
    state.visibleLimit = PAGE_SIZE;
    renderLibrary();
  });

  elements.viewTargetToggle?.querySelectorAll('[data-view-target]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.viewTarget;
      state.viewTarget = next;
      if (next === 'mangaupdates' && state.filter === 'mal') {
        state.filter = 'all';
      }
      state.visibleLimit = PAGE_SIZE;
      renderStats();
      renderLibrary();
    });
  });

  elements.loadMoreBtn?.addEventListener('click', () => {
    state.visibleLimit += PAGE_SIZE;
    renderLibrary();
  });

  elements.showAllBtn?.addEventListener('click', () => {
    const filtered = filterAndSortSubscriptions(state.subscriptions, {
      query: state.searchQuery,
      filter: state.filter,
      sort: state.sort,
      viewTarget: state.viewTarget
    });
    state.visibleLimit = Math.max(PAGE_SIZE, filtered.length);
    renderLibrary();
  });
}

function setUrlValidation(message) {
  if (!elements.urlValidationHint) return;
  if (!message) {
    elements.urlInput.classList.remove('invalid');
    elements.urlValidationHint.textContent = DEFAULT_URL_HINT;
    elements.urlValidationHint.classList.remove('error');
    return;
  }
  elements.urlInput.classList.add('invalid');
  elements.urlValidationHint.textContent = message;
  elements.urlValidationHint.classList.add('error');
}

function handleUrlInput() {
  const hasValue = elements.urlInput.value.trim().length > 0;
  elements.clearUrlBtn?.classList.toggle('hidden', !hasValue);
  if (elements.urlInput.classList.contains('invalid')) {
    const check = isValidProfileUrlInput(elements.urlInput.value);
    setUrlValidation(check.ok || !hasValue ? null : check.reason);
  }
}

function handleUrlBlur() {
  const raw = elements.urlInput.value;
  if (!raw.trim()) {
    setUrlValidation(null);
    return;
  }
  const check = isValidProfileUrlInput(raw);
  setUrlValidation(check.ok ? null : check.reason);
}

function clearUrlInput() {
  elements.urlInput.value = '';
  elements.clearUrlBtn?.classList.add('hidden');
  setUrlValidation(null);
  elements.urlInput.focus();
}

async function loadConfig() {
  try {
    const res = await fetch('/api/config');
    const cfg = await readJsonSafe(res);
    if (res.ok) {
      state.anilistOAuthEnabled = Boolean(cfg.anilistOAuthEnabled);
    }
  } catch {
    state.anilistOAuthEnabled = false;
  }
  syncActionButtons();
}

async function handleOAuthQueryParams(sessionIdParam, anilistParam) {
  if (sessionIdParam && UUID_RE.test(sessionIdParam)) {
    await restoreSessionAfterOAuth(sessionIdParam, anilistParam);
  } else if (anilistParam === 'expired') {
    setErrorBanner('Your AniList login expired or was already used. Please try again.');
  } else if (anilistParam === 'error' || anilistParam === 'denied') {
    setErrorBanner('AniList authorization did not complete. Please extract or try again.');
  }
}

async function restoreSavedSession(savedId) {
  try {
    const res = await fetch(`/api/session/${savedId}`);
    if (!res.ok) {
      removeStorage(sessionStorage, SESSION_STORAGE_KEY);
      return;
    }
    const data = await readJsonSafe(res);
    if (!data || data.status === 'error') {
      removeStorage(sessionStorage, SESSION_STORAGE_KEY);
      return;
    }

    state.sessionId = data.sessionId || savedId;
    state.userId = data.userId || null;

    if (data.status === 'queued' || data.status === 'scraping') {
      state.isExtracting = true;
      updateUIState('extracting');
      setExtractProgress(data);
      startScrapePolling(state.sessionId);
      return;
    }

    hydrateSessionState(data);
    updateUIState('success');
    displayResults(true);

    if (data.enrichment?.anilist?.status === 'enriching') {
      openEnrichModal('anilist');
      startEnrichPolling('anilist');
    } else if (data.enrichment?.mangaupdates?.status === 'enriching') {
      openEnrichModal('mangaupdates');
      startEnrichPolling('mangaupdates');
    }

    if (data.import?.anilist?.status === 'importing') {
      state.isImporting = true;
      openImportModal();
      syncActionButtons();
      startImportPolling();
    }
  } catch {
    removeStorage(sessionStorage, SESSION_STORAGE_KEY);
  }
}

async function restoreSessionAfterOAuth(sessionId, anilistParam) {
  try {
    const res = await fetch(`/api/session/${sessionId}`);
    const data = await readJsonSafe(res);
    if (!res.ok) {
      throw new Error(data?.error || 'Your session expired during AniList sign-in. Please extract again.');
    }

    state.sessionId = data.sessionId || sessionId;
    writeStorage(sessionStorage, SESSION_STORAGE_KEY, state.sessionId);
    hydrateSessionState(data);
    updateUIState('success');
    displayResults(true);

    elements.resultsSection?.scrollIntoView({ behavior: 'smooth', block: 'start' });

    if (anilistParam === 'connected') {
      setErrorBanner(null);
      await startAniListImport();
    } else if (anilistParam === 'denied') {
      setErrorBanner('AniList authorization was cancelled.');
    } else if (anilistParam === 'expired') {
      setErrorBanner('AniList authorization expired. Click Import Directly to AniList to try again.');
    } else if (anilistParam === 'error') {
      setErrorBanner('Could not complete AniList sign-in. Please try again.');
    }
  } catch (err) {
    setErrorBanner(err.message);
    showNotification(err.message, 'error');
  }
}

function hydrateSessionState(data) {
  state.userId = data.userId || state.userId;
  state.subscriptions = Array.isArray(data.subscriptions) ? data.subscriptions : [];
  state.enrichment = data.enrichment || {};
  state.importStatus = data.import?.anilist || null;
  state.anilistConnected = Boolean(data.anilistConnected);
  state.viewTarget = resolveActiveViewTarget(state.enrichment, state.viewTarget);
}

function safeHttpUrl(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = new URL(raw, window.location.origin);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
  } catch {
    return null;
  }
  return null;
}

async function readJsonSafe(res) {
  try {
    const data = await res.json();
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

function setErrorBanner(message) {
  if (!elements.errorBanner) return;
  const target = elements.errorBannerText || elements.errorBanner;
  if (!message) {
    target.textContent = '';
    elements.errorBanner.classList.add('hidden');
    return;
  }
  target.textContent = message;
  elements.errorBanner.classList.remove('hidden');
}

function setImportBanner(message, variant = 'ok') {
  if (!elements.importBanner) return;
  elements.importBanner.classList.remove('error', 'warning');
  if (!message) {
    elements.importBanner.textContent = '';
    elements.importBanner.classList.add('hidden');
    return;
  }
  elements.importBanner.textContent = message;
  elements.importBanner.classList.remove('hidden');
  if (variant === true || variant === 'error') {
    elements.importBanner.classList.add('error');
  } else if (variant === 'warning') {
    elements.importBanner.classList.add('warning');
  }
}

function stopScrapePolling() {
  if (state.scrapePollTimer) {
    clearInterval(state.scrapePollTimer);
    state.scrapePollTimer = null;
  }
}

function stopEnrichPolling() {
  if (state.enrichPollTimer) {
    clearInterval(state.enrichPollTimer);
    state.enrichPollTimer = null;
  }
}

function stopImportPolling() {
  if (state.importPollTimer) {
    clearInterval(state.importPollTimer);
    state.importPollTimer = null;
  }
}

function syncActionButtons() {
  const stats = computeLibraryStats(state.subscriptions, state.enrichment, state.viewTarget);
  const { alComplete, muComplete, alMatchedIds, alMalUnique, muMatchedIds } = stats;
  const alEnriching = state.enrichment?.anilist?.status === 'enriching';
  const muEnriching = state.enrichment?.mangaupdates?.status === 'enriching';
  const isAnyEnriching = alEnriching || muEnriching;

  if (elements.pipeStepVerify) {
    const done = alComplete || muComplete;
    elements.pipeStepVerify.textContent = done ? '✓ 01 Verify' : '01 Verify';
    elements.pipeStepVerify.classList.toggle('done', done);
    elements.pipeStepVerify.classList.toggle('active', !done && state.subscriptions.length > 0);
  }
  if (elements.pipeStepExport) {
    const unlocked = alComplete || muComplete;
    const importDone = state.importStatus?.status === 'complete';
    elements.pipeStepExport.textContent = importDone ? '✓ 02 Import / Export' : '02 Import / Export';
    elements.pipeStepExport.classList.toggle('locked', !unlocked);
    elements.pipeStepExport.classList.toggle('active', unlocked && !importDone);
    elements.pipeStepExport.classList.toggle('done', importDone);
  }

  document.querySelectorAll('[data-target]').forEach((btn) => {
    const target = btn.dataset.target;
    const done = state.enrichment?.[target]?.status === 'complete';
    const otherEnriching = target === 'anilist' ? muEnriching : alEnriching;
    btn.classList.toggle('verified', done);
    btn.disabled = state.subscriptions.length === 0 || state.isImporting || otherEnriching;
    const titleSpan = btn.querySelector('span:first-child');
    if (titleSpan) {
      const baseLabel = target === 'anilist' ? 'Verify with AniList' : 'Verify with MangaUpdates';
      titleSpan.textContent = done ? `✓ ${baseLabel} (Verified)` : baseLabel;
    }
  });

  const showStep2 = alComplete || muComplete;
  elements.step2Group?.classList.toggle('hidden', !showStep2);
  elements.pipelineGrid?.classList.toggle('single-col', !showStep2);

  if (elements.downloadMalXmlBtn) {
    elements.downloadMalXmlBtn.disabled = !alComplete || alMalUnique === 0;
    const sub = elements.downloadMalXmlBtn.querySelector('.label-secondary');
    if (sub) {
      sub.textContent =
        alComplete && alMalUnique === 0 ? '0 entries with MAL IDs' : 'For MyAnimeList & Mangafire (.xml)';
    }
  }

  if (elements.downloadMuTxtBtn) {
    elements.downloadMuTxtBtn.disabled = !muComplete || muMatchedIds === 0;
    const sub = elements.downloadMuTxtBtn.querySelector('.label-secondary');
    if (sub) {
      sub.textContent =
        muComplete && muMatchedIds === 0 ? '0 matched MangaUpdates links' : 'For Comix (.txt file)';
    }
  }

  const plainBtn = document.querySelector('.btn-export[data-file="plainTxt"]');
  if (plainBtn) {
    plainBtn.disabled = state.subscriptions.length === 0;
  }

  if (elements.anilistImportBtn) {
    const subLabel = elements.anilistImportBtn.querySelector('.label-secondary');
    if (!state.anilistOAuthEnabled) {
      elements.anilistImportBtn.disabled = true;
      if (subLabel) subLabel.textContent = 'OAuth not configured on this server';
    } else if (!alComplete) {
      elements.anilistImportBtn.disabled = true;
      if (subLabel) subLabel.textContent = 'Run Verify with AniList first';
    } else if (alMatchedIds === 0) {
      elements.anilistImportBtn.disabled = true;
      if (subLabel) subLabel.textContent = '0 matched AniList titles to import';
    } else if (state.isImporting) {
      elements.anilistImportBtn.disabled = true;
      if (subLabel) subLabel.textContent = 'Import running...';
    } else {
      elements.anilistImportBtn.disabled = isAnyEnriching;
      if (subLabel) subLabel.textContent = `1-Click OAuth • ${alMatchedIds} ready (skip existing)`;
    }
  }

  const scoreOption = elements.librarySort?.querySelector('option[value="score-asc"]');
  if (scoreOption) {
    scoreOption.disabled = !showStep2;
    if (!showStep2 && state.sort === 'score-asc') {
      state.sort = 'original';
      elements.librarySort.value = 'original';
    }
  }

  if (elements.viewTargetToggle) {
    const bothDone = alComplete && muComplete;
    elements.viewTargetToggle.classList.toggle('hidden', !bothDone);
    elements.viewTargetToggle.querySelectorAll('[data-view-target]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.viewTarget === state.viewTarget);
    });
  }
}

function setExtractProgress(summary) {
  if (summary.status === 'queued') {
    elements.progressFill.style.width = '5%';
    elements.progressText.textContent = 'Waiting in queue...';
    return;
  }
  const current = summary.scrape?.current || 0;
  const total = summary.scrape?.total;
  if (typeof total === 'number' && total > 0) {
    const pct = Math.min(95, Math.max(10, Math.round((current / total) * 100)));
    elements.progressFill.style.width = `${pct}%`;
    elements.progressText.textContent = `Extracting ${current} / ${total} subscriptions...`;
  } else {
    elements.progressFill.style.width = '40%';
    elements.progressText.textContent = `Extracting ${current} subscriptions...`;
  }
}

async function handleExtract(e) {
  e.preventDefault();
  if (state.isExtracting) return;

  setErrorBanner(null);
  setImportBanner(null);
  const check = isValidProfileUrlInput(elements.urlInput.value);
  if (!check.ok) {
    setUrlValidation(check.reason);
    elements.urlInput.focus();
    return;
  }
  setUrlValidation(null);

  state.isExtracting = true;
  state.sessionId = null;
  state.userId = check.userId;
  state.subscriptions = [];
  state.enrichment = {};
  state.importStatus = null;
  state.anilistConnected = false;
  state.viewTarget = null;
  state.searchQuery = '';
  state.filter = 'all';
  state.sort = 'original';
  state.visibleLimit = PAGE_SIZE;
  stopScrapePolling();
  stopEnrichPolling();
  stopImportPolling();
  removeStorage(sessionStorage, SESSION_STORAGE_KEY);
  elements.resultsSection.classList.add('hidden');
  updateUIState('extracting');

  try {
    const response = await fetch('/api/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileUrl: check.normalizedUrl })
    });
    const data = await readJsonSafe(response);
    if (!response.ok) {
      const retryNote = data?.retryAfterSeconds ? ` (retry in ${data.retryAfterSeconds}s)` : '';
      throw new Error((data?.error || `Extraction failed (HTTP ${response.status}).`) + retryNote);
    }

    state.sessionId = data.sessionId;
    writeStorage(sessionStorage, SESSION_STORAGE_KEY, state.sessionId);
    elements.progressText.textContent = 'Queued...';
    startScrapePolling(data.sessionId);
  } catch (err) {
    state.isExtracting = false;
    updateUIState('error');
    setErrorBanner(err.message);
    showNotification(err.message, 'error');
  }
}

function startScrapePolling(sessionId) {
  stopScrapePolling();
  let inFlight = false;
  let consecutiveErrors = 0;

  state.scrapePollTimer = setInterval(async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const res = await fetch(`/api/session/${sessionId}?summary=1`);
      if (res.status === 404) {
        stopScrapePolling();
        removeStorage(sessionStorage, SESSION_STORAGE_KEY);
        state.isExtracting = false;
        updateUIState('error');
        const msg = 'Session expired or not found. Please extract again.';
        setErrorBanner(msg);
        showNotification(msg, 'error');
        return;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      consecutiveErrors = 0;

      const data = await readJsonSafe(res);
      if (data.status === 'queued' || data.status === 'scraping') {
        setExtractProgress(data);
      } else if (data.status === 'ready' || data.status === 'complete') {
        stopScrapePolling();
        await loadCompletedSession(sessionId);
      } else if (data.status === 'error') {
        stopScrapePolling();
        state.isExtracting = false;
        updateUIState('error');
        const msg = data.error || 'Extraction failed.';
        setErrorBanner(msg);
        showNotification(msg, 'error');
      }
    } catch {
      consecutiveErrors++;
      if (consecutiveErrors >= MAX_POLL_ERRORS) {
        stopScrapePolling();
        state.isExtracting = false;
        updateUIState('error');
        const msg = 'Lost connection to server while checking progress.';
        setErrorBanner(msg);
        showNotification(msg, 'error');
      }
    } finally {
      inFlight = false;
    }
  }, 1000);
}

async function loadCompletedSession(sessionId) {
  try {
    const res = await fetch(`/api/session/${sessionId}`);
    const sessionData = await readJsonSafe(res);
    if (!res.ok) {
      throw new Error(sessionData?.error || `Failed to load extracted subscriptions (HTTP ${res.status}).`);
    }
    hydrateSessionState(sessionData);
    state.isExtracting = false;
    updateUIState('success');
    displayResults(false);
    showNotification(`${state.subscriptions.length} subscriptions extracted. Happy now?`, 'success');
  } catch (err) {
    state.isExtracting = false;
    updateUIState('error');
    setErrorBanner(err.message);
    showNotification(err.message, 'error');
  }
}

function displayResults(skipScroll = false) {
  if (elements.profileIdBadge) {
    elements.profileIdBadge.textContent = truncateUserId(state.userId) || 'profile';
    elements.profileIdBadge.title = state.userId || '';
  }
  if (elements.librarySearch) elements.librarySearch.value = state.searchQuery;
  if (elements.librarySort) elements.librarySort.value = state.sort;

  elements.resultsSection.classList.remove('hidden');
  elements.step1Group.classList.remove('hidden');
  syncActionButtons();
  renderStats();
  renderLibrary();

  if (!skipScroll) {
    setTimeout(() => {
      elements.resultsSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 220);
  }
}

function renderStats() {
  if (!elements.statsStrip) return;
  const stats = computeLibraryStats(state.subscriptions, state.enrichment, state.viewTarget);
  const frag = document.createDocumentFragment();

  const makeStat = (label, value, statKey, { isActive = false, valueClass = '', title = '', onClick } = {}) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `stat-item${isActive ? ' active' : ''}`;
    btn.dataset.stat = statKey;
    if (title) btn.title = title;

    const lbl = document.createElement('span');
    lbl.className = 'stat-label';
    lbl.textContent = label;

    const val = document.createElement('span');
    val.className = `stat-value${valueClass ? ` ${valueClass}` : ''}`;
    if (statKey === 'all') val.id = 'totalCount';
    val.textContent = String(value);

    btn.append(lbl, val);
    btn.addEventListener('click', () => {
      onClick();
      state.visibleLimit = PAGE_SIZE;
      renderStats();
      renderLibrary();
      elements.libraryControls?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    return btn;
  };

  frag.appendChild(
    makeStat('Total Found', stats.total, 'all', {
      isActive: state.filter === 'all',
      onClick: () => {
        state.filter = 'all';
      }
    })
  );

  if (stats.alComplete) {
    frag.appendChild(
      makeStat('AniList Matched', stats.alMatchedIds, 'al-matched', {
        isActive: state.filter === 'matched' && state.viewTarget === 'anilist',
        onClick: () => {
          state.viewTarget = 'anilist';
          state.filter = 'matched';
          syncActionButtons();
        }
      })
    );

    const malTooltip =
      stats.alMalEntries !== stats.alMalUnique
        ? `Distinct MAL IDs included in MAL XML export (${stats.alMalEntries} rows)`
        : 'Distinct MAL IDs included in MAL XML export';
    frag.appendChild(
      makeStat('MAL IDs Ready', stats.alMalUnique, 'mal', {
        isActive: state.filter === 'mal',
        title: malTooltip,
        onClick: () => {
          state.viewTarget = 'anilist';
          state.filter = 'mal';
          syncActionButtons();
        }
      })
    );
  }

  if (stats.muComplete) {
    frag.appendChild(
      makeStat('MU Matched', stats.muMatchedIds, 'mu-matched', {
        isActive: state.filter === 'matched' && state.viewTarget === 'mangaupdates',
        onClick: () => {
          state.viewTarget = 'mangaupdates';
          state.filter = 'matched';
          syncActionButtons();
        }
      })
    );
  }

  if (stats.alComplete || stats.muComplete) {
    frag.appendChild(
      makeStat('Needs Review', stats.activeReview, 'review', {
        isActive: state.filter === 'review',
        valueClass: stats.activeReview > 0 ? 'warn' : '',
        onClick: () => {
          state.filter = 'review';
        }
      })
    );
    frag.appendChild(
      makeStat('Unmatched', stats.activeUnmatched, 'unmatched', {
        isActive: state.filter === 'unmatched',
        valueClass: stats.activeUnmatched > 0 ? 'blush' : '',
        onClick: () => {
          state.filter = 'unmatched';
        }
      })
    );
  }

  elements.statsStrip.replaceChildren(frag);
  elements.totalCount = document.getElementById('totalCount');
}

function renderFilterChips(stats) {
  if (!elements.filterChips) return;
  const frag = document.createDocumentFragment();

  const makeChip = (label, filterKey, isActive, onClick) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `chip${isActive ? ' active' : ''}`;
    btn.dataset.filter = filterKey;
    btn.textContent = label;
    btn.addEventListener('click', onClick);
    return btn;
  };

  frag.appendChild(
    makeChip(`All (${stats.total})`, 'all', state.filter === 'all', () => {
      state.filter = 'all';
      state.visibleLimit = PAGE_SIZE;
      renderStats();
      renderLibrary();
    })
  );

  if (stats.alComplete || stats.muComplete) {
    frag.appendChild(
      makeChip(`Matched (${stats.activeMatched})`, 'matched', state.filter === 'matched', () => {
        state.filter = 'matched';
        state.visibleLimit = PAGE_SIZE;
        renderStats();
        renderLibrary();
      })
    );
    frag.appendChild(
      makeChip(`Needs Review (${stats.activeReview})`, 'review', state.filter === 'review', () => {
        state.filter = 'review';
        state.visibleLimit = PAGE_SIZE;
        renderStats();
        renderLibrary();
      })
    );
    frag.appendChild(
      makeChip(`Unmatched (${stats.activeUnmatched})`, 'unmatched', state.filter === 'unmatched', () => {
        state.filter = 'unmatched';
        state.visibleLimit = PAGE_SIZE;
        renderStats();
        renderLibrary();
      })
    );
  }

  if (state.filter === 'mal') {
    frag.appendChild(
      makeChip(`MAL IDs (${stats.alMalEntries}) ×`, 'mal', true, () => {
        state.filter = 'all';
        state.visibleLimit = PAGE_SIZE;
        renderStats();
        renderLibrary();
      })
    );
  }

  elements.filterChips.replaceChildren(frag);
}

function renderLibrary() {
  const stats = computeLibraryStats(state.subscriptions, state.enrichment, state.viewTarget);

  if (state.subscriptions.length === 0) {
    elements.libraryControls?.classList.add('hidden');
    elements.loadMoreBar?.classList.add('hidden');
    elements.subscriptionsList.replaceChildren();
    if (elements.libraryMetaCount) elements.libraryMetaCount.textContent = 'Showing 0 of 0';
    renderEmptyState(
      'No subscriptions found.',
      "...this profile doesn't have any public manga subscriptions yet.",
      'Try Another Profile',
      startOver
    );
    return;
  }

  elements.libraryControls?.classList.remove('hidden');
  renderFilterChips(stats);

  const filtered = filterAndSortSubscriptions(state.subscriptions, {
    query: state.searchQuery,
    filter: state.filter,
    sort: state.sort,
    viewTarget: state.viewTarget
  });

  const shown = filtered.slice(0, state.visibleLimit);

  if (elements.libraryMetaCount) {
    const isFiltered = filtered.length !== stats.total;
    elements.libraryMetaCount.textContent = isFiltered
      ? `Showing ${shown.length} of ${filtered.length} (${stats.total} total)`
      : `Showing ${shown.length} of ${stats.total}`;
  }

  if (filtered.length === 0) {
    elements.subscriptionsList.replaceChildren();
    elements.loadMoreBar?.classList.add('hidden');
    renderEmptyState(
      'Nothing here.',
      `...I checked all ${stats.total} titles, okay? Try clearing your filters.`,
      'Reset Filters',
      () => {
        state.searchQuery = '';
        state.filter = 'all';
        state.sort = 'original';
        state.visibleLimit = PAGE_SIZE;
        if (elements.librarySearch) elements.librarySearch.value = '';
        if (elements.librarySort) elements.librarySort.value = 'original';
        renderStats();
        renderLibrary();
      }
    );
    return;
  }

  elements.libraryEmpty?.classList.add('hidden');
  const frag = document.createDocumentFragment();
  shown.forEach(({ sub }, i) => {
    frag.appendChild(createSubscriptionCard(sub, i, stats.alComplete, stats.muComplete));
  });
  elements.subscriptionsList.replaceChildren(frag);

  const remaining = filtered.length - shown.length;
  if (elements.loadMoreBar) {
    elements.loadMoreBar.classList.toggle('hidden', remaining <= 0);
    if (remaining > 0) {
      if (elements.loadMoreBtn) {
        elements.loadMoreBtn.textContent = `Show ${Math.min(PAGE_SIZE, remaining)} more (${remaining} remaining)`;
      }
      if (elements.showAllBtn) {
        elements.showAllBtn.textContent = `Show all (${filtered.length})`;
      }
    }
  }
}

function renderEmptyState(title, sub, actionLabel, onAction) {
  if (!elements.libraryEmpty) return;
  const heading = document.createElement('p');
  heading.className = 'empty-state-title';
  heading.textContent = title;

  const caption = document.createElement('p');
  caption.className = 'empty-state-sub';
  caption.textContent = sub;

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn-outline';
  btn.textContent = actionLabel;
  btn.addEventListener('click', onAction);

  elements.libraryEmpty.replaceChildren(heading, caption, btn);
  elements.libraryEmpty.classList.remove('hidden');
}

function createCoverFallback(title) {
  const fallback = document.createElement('div');
  fallback.className = 'cover-fallback';

  const mono = document.createElement('span');
  mono.className = 'cover-monogram';
  mono.textContent = getCoverMonogram(title);

  const label = document.createElement('span');
  label.className = 'cover-fallback-label';
  label.textContent = 'NO COVER';

  fallback.append(mono, label);
  return fallback;
}

function createBadge(text, cls, rawUrl, titleText) {
  const safeUrl = safeHttpUrl(rawUrl);
  const el = document.createElement(safeUrl ? 'a' : 'span');
  el.className = `badge ${cls}`;
  el.textContent = text;
  if (titleText) el.title = titleText;
  if (safeUrl) {
    el.href = safeUrl;
    el.target = '_blank';
    el.rel = 'noopener noreferrer';
    el.addEventListener('click', (ev) => ev.stopPropagation());
    el.addEventListener('keydown', (ev) => ev.stopPropagation());
  }
  return el;
}

function createSubscriptionCard(subscription, renderIdx, alComplete, muComplete) {
  const card = document.createElement('div');
  card.className = 'subscription-card';
  card.style.animationDelay = `${Math.min(renderIdx, 18) * 20}ms`;

  const cover = document.createElement('div');
  cover.className = 'card-cover';

  const safeImg = safeHttpUrl(subscription.imageUrl);
  if (safeImg) {
    const img = document.createElement('img');
    img.className = 'subscription-image img-loading';
    img.alt = subscription.title || '';
    img.loading = 'lazy';
    img.addEventListener('load', () => {
      img.classList.remove('img-loading');
      img.classList.add('img-loaded');
    });
    img.addEventListener('error', () => {
      cover.replaceChildren(createCoverFallback(subscription.title));
    });
    img.src = safeImg;
    cover.appendChild(img);
  } else {
    cover.appendChild(createCoverFallback(subscription.title));
  }

  const info = document.createElement('div');
  info.className = 'subscription-info';

  const title = document.createElement('div');
  title.className = 'subscription-title';
  title.title = subscription.title || '';
  title.textContent = subscription.title || 'Untitled';
  info.appendChild(title);

  if (alComplete || muComplete) {
    const badges = document.createElement('div');
    badges.className = 'card-badges';

    if (alComplete) {
      const alState = getSubscriptionMatchState(subscription, 'anilist');
      const pct = Math.round((Number(subscription.al_score) || 0) * 100);
      if (alState === 'matched') {
        badges.appendChild(
          createBadge('AL', 'badge-ok', subscription.al_url, `AniList: ${subscription.al_title || subscription.title} (${pct}%)`)
        );
      } else if (alState === 'review') {
        badges.appendChild(
          createBadge('REVIEW', 'badge-warn', subscription.al_url, `Review: ${subscription.al_title || subscription.title} (${pct}%)`)
        );
      } else {
        badges.appendChild(createBadge('MISS', 'badge-err', null, 'No AniList match'));
      }
      if (Number.isInteger(subscription.al_id_mal) && subscription.al_id_mal > 0) {
        badges.appendChild(
          createBadge('MAL', 'badge-muted', null, `MAL ID ${subscription.al_id_mal} (included in MAL XML)`)
        );
      }
    }

    if (muComplete) {
      const muState = getSubscriptionMatchState(subscription, 'mangaupdates');
      const pct = Math.round((Number(subscription.mu_score) || 0) * 100);
      if (muState === 'matched') {
        badges.appendChild(
          createBadge('MU', 'badge-ok', subscription.mu_url, `MangaUpdates: ${subscription.mu_title || subscription.title} (${pct}%)`)
        );
      } else if (muState === 'review') {
        badges.appendChild(
          createBadge('MU?', 'badge-warn', subscription.mu_url, `Review: ${subscription.mu_title || subscription.title} (${pct}%)`)
        );
      } else {
        badges.appendChild(createBadge('MU–', 'badge-err', null, 'No MangaUpdates match'));
      }
    }

    info.appendChild(badges);
  }

  card.append(cover, info);

  const safeLink = safeHttpUrl(subscription.link);
  if (safeLink) {
    card.setAttribute('role', 'link');
    card.tabIndex = 0;
    card.setAttribute('aria-label', subscription.title || 'Open manga');
    card.addEventListener('click', () => {
      window.open(safeLink, '_blank', 'noopener,noreferrer');
    });
    card.addEventListener('keydown', (e) => {
      if (e.target !== card) return;
      if (e.key === 'Enter' || e.key === ' ') {
        if (e.key === ' ') e.preventDefault();
        window.open(safeLink, '_blank', 'noopener,noreferrer');
      }
    });
  }

  return card;
}

function startOver() {
  stopScrapePolling();
  stopEnrichPolling();
  stopImportPolling();
  removeStorage(sessionStorage, SESSION_STORAGE_KEY);

  state.sessionId = null;
  state.userId = null;
  state.subscriptions = [];
  state.enrichment = {};
  state.importStatus = null;
  state.anilistConnected = false;
  state.isExtracting = false;
  state.isImporting = false;
  state.viewTarget = null;
  state.searchQuery = '';
  state.filter = 'all';
  state.sort = 'original';
  state.visibleLimit = PAGE_SIZE;

  elements.urlInput.value = '';
  elements.clearUrlBtn?.classList.add('hidden');
  setUrlValidation(null);
  if (elements.librarySearch) elements.librarySearch.value = '';
  if (elements.librarySort) elements.librarySort.value = 'original';
  setErrorBanner(null);
  setImportBanner(null);
  elements.subscriptionsList.replaceChildren();
  elements.libraryEmpty?.classList.add('hidden');
  elements.resultsSection.classList.add('hidden');
  elements.step2Group.classList.add('hidden');
  elements.loadMoreBar?.classList.add('hidden');
  elements.viewTargetToggle?.classList.add('hidden');
  updateUIState('idle');
  syncActionButtons();
  elements.urlInput.focus();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

async function handleVerifyClick(e) {
  const target = e.currentTarget.dataset.target;
  if (!state.subscriptions || state.subscriptions.length === 0) {
    showNotification('No subscriptions to verify.', 'error');
    return;
  }
  const otherTarget = target === 'anilist' ? 'mangaupdates' : 'anilist';
  if (state.isImporting) {
    showNotification('Cannot verify titles while AniList import is running.', 'warning');
    return;
  }
  if (state.enrichment?.[otherTarget]?.status === 'enriching') {
    showNotification('Another verification job is already in progress.', 'warning');
    return;
  }

  setErrorBanner(null);
  const status = await checkEnrichmentStatus(target);
  if (status === 'complete') {
    await refreshSessionData();
    state.viewTarget = target;
    syncActionButtons();
    renderStats();
    renderLibrary();
    showNotification(`${target === 'anilist' ? 'AniList' : 'MangaUpdates'} verification already complete!`, 'success');
    return;
  }
  await startEnrichment(target);
}

function handleDownload(e) {
  const fileFormat = e.currentTarget.dataset.file;
  if (!fileFormat || !state.subscriptions || state.subscriptions.length === 0) {
    showNotification('No subscriptions to export.', 'error');
    return;
  }
  triggerDownload(fileFormat);
}

async function handleAniListImportClick() {
  if (state.isImporting || !state.sessionId) return;
  if (state.anilistConnected) {
    await startAniListImport();
    return;
  }
  window.location.assign(`/api/auth/anilist/login?sessionId=${encodeURIComponent(state.sessionId)}`);
}

async function checkEnrichmentStatus(target) {
  if (!state.sessionId) return 'idle';
  try {
    const res = await fetch(`/api/session/${state.sessionId}?summary=1`);
    if (!res.ok) return 'error';
    const data = await readJsonSafe(res);
    state.enrichment = data.enrichment || state.enrichment;
    return data.enrichment?.[target]?.status || 'idle';
  } catch {
    return 'error';
  }
}

async function refreshSessionData() {
  if (!state.sessionId) return null;
  const res = await fetch(`/api/session/${state.sessionId}`);
  const data = await readJsonSafe(res);
  if (res.ok && data.subscriptions) {
    hydrateSessionState(data);
  }
  return data;
}

function triggerDownload(format) {
  if (!state.sessionId) {
    showNotification('Session expired. Please extract again.', 'error');
    return;
  }
  const link = document.createElement('a');
  link.href = `/api/download/${state.sessionId}/${format}`;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  showNotification('Download started.', 'success');
}

function openEnrichModal(target) {
  if (elements.enrichModalTitle) {
    elements.enrichModalTitle.textContent =
      target === 'anilist' ? 'Verifying with AniList...' : 'Verifying with MangaUpdates...';
  }
  if (elements.enrichModalDesc) {
    elements.enrichModalDesc.textContent =
      target === 'anilist'
        ? 'Finding best matches on AniList (resolving AniList & MAL IDs).'
        : 'Finding best matches on MangaUpdates.';
  }
  elements.enrichModalCaption?.classList.toggle('hidden', target !== 'anilist');
  elements.enrichmentFill.style.width = '0%';
  elements.enrichmentCount.textContent = 'Starting...';
  elements.enrichmentEta.textContent = 'Estimating...';
  elements.enrichModal.classList.remove('hidden');
  syncBodyModalLock();
  elements.enrichModalTitle?.focus();
}

function closeEnrichModal() {
  elements.enrichModal.classList.add('hidden');
  syncBodyModalLock();
}

async function startEnrichment(target) {
  if (!state.sessionId) {
    showNotification('No active session. Please extract again.', 'error');
    return;
  }

  openEnrichModal(target);

  try {
    const startRes = await fetch('/api/enrich', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: state.sessionId, target })
    });
    const startData = await readJsonSafe(startRes);
    if (!startRes.ok) {
      throw new Error(startData?.error || 'Failed to start verification.');
    }

    if (startData.status?.status === 'complete') {
      closeEnrichModal();
      state.viewTarget = target;
      state.filter = 'all';
      state.visibleLimit = PAGE_SIZE;
      await checkReviewNeeded(target);
      return;
    }

    state.enrichment = {
      ...state.enrichment,
      [target]: { status: 'enriching', current: 0, total: state.subscriptions.length, error: null }
    };
    syncActionButtons();
    startEnrichPolling(target);
  } catch (err) {
    closeEnrichModal();
    setErrorBanner(err.message || 'Failed to start verification.');
    showNotification(err.message || 'Failed to start verification.', 'error');
  }
}

function startEnrichPolling(target) {
  stopEnrichPolling();
  let inFlight = false;
  let consecutiveErrors = 0;
  let etaSamples = [];

  state.enrichPollTimer = setInterval(async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const res = await fetch(`/api/session/${state.sessionId}?summary=1`);
      if (res.status === 404) {
        stopEnrichPolling();
        removeStorage(sessionStorage, SESSION_STORAGE_KEY);
        closeEnrichModal();
        const msg = 'Session expired. Please extract again.';
        setErrorBanner(msg);
        showNotification(msg, 'error');
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      consecutiveErrors = 0;

      const data = await readJsonSafe(res);
      state.enrichment = data.enrichment || state.enrichment;
      const status = data.enrichment?.[target];
      if (!status) return;

      if (status.status === 'complete') {
        stopEnrichPolling();
        state.viewTarget = target;
        state.filter = 'all';
        state.visibleLimit = PAGE_SIZE;
        closeEnrichModal();
        await checkReviewNeeded(target);
      } else if (status.status === 'error') {
        stopEnrichPolling();
        closeEnrichModal();
        syncActionButtons();
        const msg = status.error || 'Verification failed. Please try again.';
        setErrorBanner(msg);
        showNotification(msg, 'error');
      } else {
        const current = Number(status.current) || 0;
        const total = Number(status.total) || 0;
        const percent = total > 0 ? Math.round((current / total) * 100) : 0;
        elements.enrichmentFill.style.width = `${percent}%`;
        elements.enrichmentCount.textContent = `Processing ${current}/${total}`;
        etaSamples = updateEtaSamples(etaSamples, Date.now(), current);
        elements.enrichmentEta.textContent = formatEta(computeSmoothedEta(etaSamples, current, total));
      }
    } catch {
      consecutiveErrors++;
      if (consecutiveErrors >= MAX_POLL_ERRORS) {
        stopEnrichPolling();
        closeEnrichModal();
        syncActionButtons();
        const msg = 'Lost connection to server while verifying matches.';
        setErrorBanner(msg);
        showNotification(msg, 'error');
      }
    } finally {
      inFlight = false;
    }
  }, 1000);
}

function openImportModal() {
  elements.importFill.style.width = '0%';
  elements.importCount.textContent = 'Starting 0/0';
  if (elements.importEta) elements.importEta.textContent = 'Estimating...';
  elements.importAdded.textContent = 'Added: 0';
  elements.importSkipped.textContent = 'Skipped: 0';
  elements.importFailed.textContent = 'Failed: 0';
  elements.importAdded.classList.remove('stat-ok');
  elements.importFailed.classList.remove('stat-err');
  elements.importModal.classList.remove('hidden');
  syncBodyModalLock();
  elements.importModalTitle?.focus();
}

function closeImportModal() {
  elements.importModal.classList.add('hidden');
  syncBodyModalLock();
}

async function startAniListImport() {
  if (!state.sessionId || state.isImporting) return;

  setErrorBanner(null);
  setImportBanner(null);
  state.isImporting = true;
  syncActionButtons();
  openImportModal();

  try {
    const startRes = await fetch('/api/import/anilist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: state.sessionId })
    });
    const startData = await readJsonSafe(startRes);
    if (!startRes.ok) {
      if (startRes.status === 401) state.anilistConnected = false;
      throw new Error(startData?.error || 'Could not start AniList import.');
    }

    startImportPolling();
  } catch (err) {
    state.isImporting = false;
    closeImportModal();
    syncActionButtons();
    setImportBanner(err.message, 'error');
    showNotification(err.message, 'error');
  }
}

function startImportPolling() {
  stopImportPolling();
  let inFlight = false;
  let consecutiveErrors = 0;
  let etaSamples = [];

  state.importPollTimer = setInterval(async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const res = await fetch(`/api/session/${state.sessionId}?summary=1`);
      if (res.status === 404) {
        stopImportPolling();
        removeStorage(sessionStorage, SESSION_STORAGE_KEY);
        state.isImporting = false;
        closeImportModal();
        syncActionButtons();
        const msg = 'Session expired during import.';
        setImportBanner(msg, 'error');
        showNotification(msg, 'error');
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      consecutiveErrors = 0;

      const data = await readJsonSafe(res);
      const imp = data.import?.anilist;
      state.anilistConnected = Boolean(data.anilistConnected);
      state.importStatus = imp || state.importStatus;
      if (!imp) return;

      const current = Number(imp.current) || 0;
      const total = Number(imp.total) || 0;
      const added = Number(imp.added) || 0;
      const skipped = Number(imp.skipped) || 0;
      const failed = Number(imp.failed) || 0;

      const percent = total > 0 ? Math.round((current / total) * 100) : 100;
      elements.importFill.style.width = `${percent}%`;
      elements.importCount.textContent = `Processing ${current}/${total}`;
      if (elements.importEta) {
        if (total === 0) {
          elements.importEta.textContent = 'Almost done...';
        } else {
          etaSamples = updateEtaSamples(etaSamples, Date.now(), current);
          elements.importEta.textContent = formatEta(computeSmoothedEta(etaSamples, current, total));
        }
      }
      elements.importAdded.textContent = `Added: ${added}`;
      elements.importSkipped.textContent = `Skipped: ${skipped}`;
      elements.importFailed.textContent = `Failed: ${failed}`;
      elements.importAdded.classList.toggle('stat-ok', added > 0);
      elements.importFailed.classList.toggle('stat-err', failed > 0);

      if (imp.status === 'complete') {
        stopImportPolling();
        state.isImporting = false;
        closeImportModal();
        syncActionButtons();
        if (failed > 0 && added === 0 && skipped === 0) {
          const msg = `AniList import failed: Added 0, Skipped 0 existing, Failed ${failed}.`;
          setImportBanner(msg, 'error');
          showNotification(msg, 'error');
        } else if (failed > 0) {
          const msg = `AniList import complete with errors: Added ${added}, Skipped ${skipped} existing, Failed ${failed}.`;
          setImportBanner(msg, 'warning');
          showNotification(msg, 'warning');
        } else {
          const msg = `AniList import complete: Added ${added}, Skipped ${skipped} existing, Failed ${failed}.`;
          setImportBanner(msg, 'ok');
          showNotification(msg, 'success');
        }
      } else if (imp.status === 'error') {
        stopImportPolling();
        state.isImporting = false;
        closeImportModal();
        syncActionButtons();
        const msg = `${imp.error || 'AniList import stopped.'} (Added ${added}, Skipped ${skipped}, Failed ${failed})`;
        setImportBanner(msg, 'error');
        showNotification(imp.error || 'AniList import failed.', 'error');
      }
    } catch {
      consecutiveErrors++;
      if (consecutiveErrors >= MAX_POLL_ERRORS) {
        stopImportPolling();
        state.isImporting = false;
        closeImportModal();
        syncActionButtons();
        const msg = 'Lost connection to server while importing.';
        setImportBanner(msg, 'error');
        showNotification(msg, 'error');
      }
    } finally {
      inFlight = false;
    }
  }, 1000);
}

async function checkReviewNeeded(target = 'mangaupdates') {
  try {
    await refreshSessionData();
    const lowConfidence = state.subscriptions
      .map((sub, index) => ({ sub, index }))
      .filter((item) => getSubscriptionMatchState(item.sub, target) === 'review');

    if (lowConfidence.length > 0) {
      showReviewModal(lowConfidence, target);
    } else {
      finalizeEnrichment(target);
    }
  } catch {
    showNotification('Could not load review matches. Showing current results.', 'warning');
    finalizeEnrichment(target);
  }
}

function closeReviewModal() {
  elements.reviewModal.classList.add('hidden');
  if (activeReviewKeydown) {
    document.removeEventListener('keydown', activeReviewKeydown);
    activeReviewKeydown = null;
  }
  elements.reviewSearch.oninput = null;
  elements.reviewSelectAllBtn.onclick = null;
  elements.reviewDeselectAllBtn.onclick = null;
  elements.reviewUncheckLowBtn.onclick = null;
  elements.reviewModalClose.onclick = null;
  elements.confirmReviewBtn.onclick = null;
  syncBodyModalLock();

  if (
    lastReviewFocusEl &&
    lastReviewFocusEl !== document.body &&
    document.contains(lastReviewFocusEl) &&
    !lastReviewFocusEl.disabled &&
    typeof lastReviewFocusEl.focus === 'function'
  ) {
    lastReviewFocusEl.focus();
  } else {
    const fallback = elements.step2Group?.querySelector('button:not([disabled])') || elements.startOverBtn;
    fallback?.focus();
  }
  lastReviewFocusEl = null;
}

function showReviewModal(items, target = 'mangaupdates') {
  const prefix = target === 'anilist' ? 'al' : 'mu';
  const checkedState = new Map(items.map((item) => [item.index, true]));
  lastReviewFocusEl = document.activeElement;
  elements.reviewSearch.value = '';

  const updateCounters = () => {
    let kept = 0;
    for (const v of checkedState.values()) {
      if (v) kept++;
    }
    const rejected = items.length - kept;
    elements.reviewCounter.textContent = `Keeping ${kept} of ${items.length}`;
    elements.confirmReviewBtn.textContent =
      rejected > 0 ? `Confirm (Reject ${rejected})` : 'Confirm & Continue';
  };

  const renderRows = () => {
    const q = elements.reviewSearch.value.trim().toLowerCase();
    const visible = q
      ? items.filter(({ sub }) => {
          const matched = sub[`${prefix}_title`] || '';
          return `${sub.title || ''} ${matched}`.toLowerCase().includes(q);
        })
      : items;

    if (visible.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'review-empty';
      empty.textContent = `No items match "${elements.reviewSearch.value.trim()}".`;
      elements.reviewList.replaceChildren(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const item of visible) {
      const div = document.createElement('div');
      div.className = 'review-item';

      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.className = 'review-checkbox';
      checkbox.dataset.index = String(item.index);
      checkbox.checked = Boolean(checkedState.get(item.index));
      checkbox.setAttribute('aria-label', `Keep match for ${item.sub.title}`);
      checkbox.addEventListener('change', () => {
        checkedState.set(item.index, checkbox.checked);
        updateCounters();
      });

      const titleCell = document.createElement('div');
      titleCell.className = 'title-cell';
      titleCell.title = item.sub.title || '';
      titleCell.textContent = item.sub.title || '';

      const arrowCell = document.createElement('div');
      arrowCell.className = 'arrow-cell';
      arrowCell.textContent = '→';

      const matchCell = document.createElement('div');
      matchCell.className = 'match-cell';

      const matchedTitle = item.sub[`${prefix}_title`] || '';
      const safeMatchUrl = safeHttpUrl(item.sub[`${prefix}_url`]);
      const matchLink = document.createElement(safeMatchUrl ? 'a' : 'span');
      matchLink.className = 'match-title';
      matchLink.title = matchedTitle;
      matchLink.textContent = matchedTitle;
      if (safeMatchUrl) {
        matchLink.href = safeMatchUrl;
        matchLink.target = '_blank';
        matchLink.rel = 'noopener noreferrer';
      }

      const year = item.sub[`${prefix}_year`] || '?';
      const kind = formatMediaKind(target === 'anilist' ? item.sub.al_format : item.sub.mu_type);
      const matchMeta = document.createElement('span');
      matchMeta.className = 'match-meta';
      matchMeta.textContent = `${year} • ${kind}`;
      matchCell.append(matchLink, matchMeta);

      const score = Number(item.sub[`${prefix}_score`]) || 0;
      const scoreCell = document.createElement('div');
      scoreCell.className = 'score-cell';
      const scoreBadge = document.createElement('span');
      const scoreClass = score > 0.8 ? 'score-high' : score > 0.6 ? 'score-med' : 'score-low';
      scoreBadge.className = `match-score ${scoreClass}`;
      scoreBadge.textContent = `${Math.round(score * 100)}%`;
      scoreCell.appendChild(scoreBadge);

      if (
        target === 'anilist' &&
        item.sub.al_match_type === 'fuzzy' &&
        Math.abs(score - 0.85) < 0.001
      ) {
        const cue = document.createElement('span');
        cue.className = 'score-cue';
        cue.title = 'Multiple AniList entries shared this synonym — verify this is the right series';
        cue.textContent = 'check';
        scoreCell.appendChild(cue);
      }

      div.append(checkbox, titleCell, arrowCell, matchCell, scoreCell);
      frag.appendChild(div);
    }

    elements.reviewList.replaceChildren(frag);
  };

  elements.reviewSearch.oninput = renderRows;
  elements.reviewSelectAllBtn.onclick = () => {
    for (const item of items) checkedState.set(item.index, true);
    updateCounters();
    renderRows();
  };
  elements.reviewDeselectAllBtn.onclick = () => {
    for (const item of items) checkedState.set(item.index, false);
    updateCounters();
    renderRows();
  };
  elements.reviewUncheckLowBtn.onclick = () => {
    for (const item of items) {
      if ((Number(item.sub[`${prefix}_score`]) || 0) < 0.7) {
        checkedState.set(item.index, false);
      }
    }
    updateCounters();
    renderRows();
  };

  const dismissWithoutChanges = () => {
    closeReviewModal();
    finalizeEnrichment(target);
  };

  elements.reviewModalClose.onclick = dismissWithoutChanges;

  activeReviewKeydown = (e) => {
    if (e.key === 'Tab') {
      trapFocusInModal(elements.reviewModal, e);
      return;
    }
    if (e.key === 'Escape') {
      if (e.target === elements.reviewSearch && elements.reviewSearch.value.length > 0) {
        e.preventDefault();
        elements.reviewSearch.value = '';
        renderRows();
        return;
      }
      e.preventDefault();
      dismissWithoutChanges();
    }
  };
  document.addEventListener('keydown', activeReviewKeydown);

  elements.confirmReviewBtn.onclick = async () => {
    const rejectedIndices = [];
    for (const [idx, keep] of checkedState.entries()) {
      if (!keep) rejectedIndices.push(idx);
    }

    try {
      elements.confirmReviewBtn.textContent = 'Updating...';
      elements.confirmReviewBtn.disabled = true;

      const response = await fetch('/api/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: state.sessionId, rejectedIndices, target })
      });
      const errData = await readJsonSafe(response);
      if (!response.ok) throw new Error(errData?.error || 'Failed to update selections.');

      await refreshSessionData();
      closeReviewModal();
      finalizeEnrichment(target);
    } catch (err) {
      showNotification(err.message || 'Error updating selections.', 'error');
      elements.confirmReviewBtn.disabled = false;
      updateCounters();
    }
  };

  updateCounters();
  renderRows();
  elements.reviewModal.classList.remove('hidden');
  syncBodyModalLock();
  elements.reviewSearch.focus();
}

function finalizeEnrichment(target = 'mangaupdates') {
  syncActionButtons();
  renderStats();
  renderLibrary();
  const label = target === 'anilist' ? 'AniList' : 'MangaUpdates';
  showNotification(`${label} verification complete. Ready when you are.`, 'success');
}

function updateUIState(uiState) {
  if (uiState === 'extracting') {
    elements.extractBtn.disabled = true;
    elements.extractBtn.textContent = 'Extracting...';
    elements.progressContainer.classList.remove('hidden');
    elements.progressFill.style.width = '5%';
    elements.progressText.textContent = 'Starting extraction...';
  } else if (uiState === 'success') {
    elements.extractBtn.disabled = false;
    elements.extractBtn.textContent = 'Extract';
    elements.progressContainer.classList.add('hidden');
    elements.progressFill.style.width = '100%';
  } else {
    elements.extractBtn.disabled = false;
    elements.extractBtn.textContent = 'Extract';
    elements.progressContainer.classList.add('hidden');
    elements.progressFill.style.width = '0%';
  }
}

function showNotification(message, type = 'info') {
  if (!elements.toastContainer) return;
  const text = String(message ?? '').trim();
  if (!text) return;

  while (elements.toastContainer.children.length >= MAX_TOASTS) {
    const oldest = elements.toastContainer.firstElementChild;
    if (oldest._dismiss) oldest._dismiss(true);
    else oldest.remove();
  }

  const toast = document.createElement('div');
  const variant = ['info', 'success', 'warning', 'error'].includes(type) ? type : 'info';
  toast.className = `toast toast-${variant}`;
  toast.textContent = text;

  let autoTimer = null;
  let removeTimer = null;
  let dismissed = false;

  const dismiss = (immediate = false) => {
    if (dismissed) return;
    dismissed = true;
    if (autoTimer) clearTimeout(autoTimer);
    if (removeTimer) clearTimeout(removeTimer);
    if (immediate || prefersReducedMotion()) {
      toast.remove();
      return;
    }
    toast.classList.add('leaving');
    removeTimer = setTimeout(() => toast.remove(), 220);
  };

  toast._dismiss = dismiss;
  toast.addEventListener('click', () => dismiss(false));
  elements.toastContainer.appendChild(toast);

  const lifetimeMs = variant === 'error' ? 4500 : 3000;
  autoTimer = setTimeout(() => dismiss(false), lifetimeMs);
}
```

- [ ] **Step 4: Run `node --test test/frontend.test.js` and full `npm test`**

Run: `node --test test/frontend.test.js; if ($?) { npm test }`
Expected: PASS (`0` failed, `0` skipped).

- [ ] **Step 5: Commit Task 3**

```powershell
git add public/app.js test/frontend.test.js; if ($?) { git commit -m "feat(ui): implement TsunSync ES module controller and expanded contract tests" }
```

---

### Task 4: Final Automated Gate & Live Browser Smoke Verification

**Files:**
- Modify: none (verification only; fix only if verification catches a defect).

- [ ] **Step 1: Verify diff scope and zero `innerHTML` across `public/*.js`**

Run: `git diff --name-only 9808c87..HEAD; Select-String -Path "public/*.js" -Pattern "innerHTML"`
Expected: Only `public/helpers.js`, `public/index.html`, `public/styles.css`, `public/app.js`, `test/helpers.test.js`, `test/frontend.test.js` changed (zero `src/*` or `package.json` edits), and zero `innerHTML` matches.

- [ ] **Step 2: Run full test suite**

Run: `npm test`
Expected: exit `0`, `0` failed, `0` skipped (`1427 + new helper & frontend tests`).

- [ ] **Step 3: Live smoke test on `http://localhost:6767`**

Start `npm start` (`IsDaemon: true`) and confirm manually in Chrome (or via `browser` subagent if remote debugging is enabled):
1. Pre-extract landing renders sticky blurred header (`TsunSync`, `Guides`, `Too bright`), hero, and 3 monochrome editorial guides immediately below hero.
2. Toggle `"Too bright"` → `"Too dark"`, verify legible parchment `#f5f0e8` contrast across inputs/badges/banners/modals, then reload (`F5`) → **zero dark flash**.
3. Submit invalid URL (`https://evil.com/users/abc/profiles`) → blocked client-side with inline error under input; click `×` clear button → resets cleanly.
4. Extract cached profile `uGjE4hTJ9Jf3mdnSLOUObcd4ou53` (`136` titles) and `KdDp1vJGRGTG2gRqorwEaIokYnl1` (`656` titles):
   - Confirm `60` initial poster cards, `Show 60 more`, `Show all`.
   - Search finds title #650 instantaneously across unloaded pages.
   - Verify with AniList & MangaUpdates → confirm dynamic clickable stats (`MAL IDs Ready` tooltip shows unique vs row count if different), `AL | MU` toggle, `Matched`/`Needs Review`/`Unmatched` chips, `Lowest Score First` sort, independent clickable `AL`/`MU` badges (opening without triggering WeebCentral card click), and `NO COVER` serif monogram on any broken cover.
5. Press `F5` mid-session → restores cleanly with zero scroll jump; click `New Profile` → clears back to hero and focuses URL input.
6. Review Modal: filter `#reviewSearch` preserves hidden checkmarks, bulk buttons update all items, first `Escape` inside non-empty `#reviewSearch` clears search / second `Escape` closes modal cleanly & unlocks Step 2 without `/api/update`, `Tab` stays trapped inside modal, `Confirm (Reject N)` updates stats/chips/badges live, and `375px` mobile layout has zero horizontal overflow.
7. Enable `prefers-reduced-motion` → transitions/animations disabled; trigger 4 rapid toasts → max 3 visible stacked top-right, click-to-dismiss cancels timer cleanly.
8. Stop the daemon server cleanly once done.

---

## Plan Self-Review

1. **Spec coverage:** Every item from [2026-12-19-tsunsync-ui-revamp-design.md](../specs/2026-12-19-tsunsync-ui-revamp-design.md) Sections 0–3 maps directly to Tasks 1–4:
   - Tokens, light/dark, FOUC guard, Google Fonts, removed `<style>`, dead CSS cleanup → Task 2.
   - Pure `public/helpers.js` API (all 6 constants + 9 function groups) & `test/helpers.test.js` → Task 1.
   - Header, hero, URL validation + clear `×`, always-visible guides, footer, responsive breakpoints (`>=1400`, `<=768`, `<=640`, `<=420`), `prefers-reduced-motion`, `:focus-visible` → Tasks 2 & 3.
   - Stats strip, pipeline steps, `syncActionButtons()` truth matrix, library toolbar, state transitions, poster cards + clickable badges + `NO COVER` fallback, `60`-per-page pagination, `sessionStorage` recovery + `startOver()` → Task 3.
   - Scroll locking, `Tab` trap, progress modals + ETA + `MAX_POLL_ERRORS = 3`, import banner `.warning`/`.error`, Review Modal `Map` + bulk + `formatMediaKind` + `0.85` `check` cue + 2-step `Escape` + mobile `grid-template-areas`, stacked `MAX_TOASTS = 3` queue with timer cleanup, exact banner clear & error matrices, zero `innerHTML` → Tasks 2 & 3.
   - Automated gate + live smoke checklist → Task 4.
2. **Placeholder scan:** Zero `TBD`, `TODO`, or omitted code blocks — every file has its full implementation verbatim.
3. **Consistency check:**
   - Every ID in `public/index.html` (Task 2) matches `elements` in `public/app.js` (Task 3) and `newIds` in `test/frontend.test.js` (Task 3).
   - `updateEtaSamples` signature (`samples, nowMs, current`) is consistent across Task 1 (`helpers.js` / `helpers.test.js`) and Task 3 (`app.js`).
   - `createSubscriptionCard` attaches `load`/`error` listeners before assigning `img.src = safeImg`, so cached images never miss `load` and stay stuck on `.img-loading`.
   - `startEnrichment` handles idempotent `startData.status?.status === 'complete'` by setting `viewTarget = target`, `filter = 'all'`, and `visibleLimit = PAGE_SIZE` before invoking `checkReviewNeeded(target)`.
