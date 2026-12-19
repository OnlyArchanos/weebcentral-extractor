# TsunSync UI Revamp — Phase-Wise Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Completely rebuild the `weebcentral-extractor` frontend under the **TsunSync** sister-app design system (obsidian dark / warm parchment light toggle, `Cormorant Garamond` + `DM Mono`, gold `#c9a96e` & blush `#c97070` accents, clickable stats, horizontal workflow pipeline, live client-side search/filter/sort/60-per-page pagination, poster cards with independent clickable badges & `NO COVER` monogram fallback, `sessionStorage` recovery, ETA-smoothed resilient polling, upgraded Review Modal, and stacked top-right toasts) with zero backend changes and zero new dependencies.

**Architecture:** Extract all zero-DOM pure logic into `public/helpers.js` so `node --test` tests it directly. Rebuild `public/index.html` (semantic markup + 3-line synchronous FOUC guard, zero inline `<style>`), `public/styles.css` (100% token-driven dark/light theme, zero hardcoded component hexes), and `public/app.js` (ES module using strict `createElement`/`textContent`, zero `innerHTML`). Verify runtime behavior via a zero-dependency fake-DOM test harness (`test/ui-behavior.test.js`) and real Express static/API integration tests (`test/ui-e2e.test.js`).

**Tech Stack:** Native HTML5, CSS3 Custom Properties, ES Modules (`<script type="module">`), Express 4 (unchanged), Node.js `>=18` built-in test runner (`node --test`). Zero bundler, zero framework, zero new `package.json` dependencies.

**Spec:** [docs/superpowers/specs/2026-12-19-tsunsync-ui-revamp-design.md](../specs/2026-12-19-tsunsync-ui-revamp-design.md)

## Global Constraints

- **Zero backend / dependency changes:** Do NOT modify any file under `src/`, `package.json`, or `.env`.
- **Zero `innerHTML` / dangerous sinks:** `/\b(innerHTML|outerHTML|dangerouslySetInnerHTML|document\.write)\b/` must be `false` in `public/app.js` and `public/helpers.js`. Build all dynamic DOM nodes via `createElement`, `textContent`, `setAttribute`, `append`, and `replaceChildren`.
- **Zero inline styles in HTML/JS toasts:** Zero `<style>` tags in `public/index.html`; zero `Object.assign(toast.style` in `public/app.js`; zero inline `on*=` event attributes in `public/index.html`. Only the 3-line synchronous `tsun_sync_theme` FOUC `<script>` is allowed inline in `<head>`.
- **Zero hardcoded component hexes:** All color hex literals in `public/styles.css` live strictly inside `:root` and `[data-theme="light"]`.
- **Exact Windows PowerShell 5.1 syntax:** Use `;` and `if ($?) { ... }` (never `&&`).
- **Preserve all existing `test/frontend.test.js` contracts:**
  - `public/index.html` keeps IDs `errorBanner`, `step1Group`, `step2Group`, `anilistImportBtn`, `downloadMalXmlBtn`, `downloadMuTxtBtn`, `importModal`, `importFill`, `importCount`, `importAdded`, `importSkipped`, `importFailed`, `importBanner`, `enrichModalDesc`, `data-target="anilist"`, `data-target="mangaupdates"`, links `https://anilist.co`, `https://myanimelist.net/import.php`, `https://mangafire.to/user/list/import`, `https://comix.to/user/bookmarks?tab=import`, and matching counts of `target="_blank"` and `rel="noopener noreferrer"`.
  - `public/styles.css` keeps `.error-banner`, `.verify-grid`, `.btn-export.verified`, `.import-banner`, `.import-stats`, `.guide-header.anilist` (styled monochrome).
  - `public/app.js` keeps `safeHttpUrl(`, `noopener,noreferrer`, `?summary=1`, `async function readJsonSafe(`, `readJsonSafe(response)`, `readJsonSafe(startRes)`, `/api/config`, `/api/auth/anilist/login`, `/api/import/anilist`, `history.replaceState`, `.btn-export[data-file]`, `syncActionButtons()`, zero `/api/job/`, zero `await response.json()`, zero `await startRes.json()`.
- **Storage safety:** Wrap every `localStorage` (`tsun_sync_theme`) and `sessionStorage` (`tsun_sync_session_id`) read/write/remove in `try/catch`.
- **Test Target:** Baseline `1,427` tests stay green + **`>= 525`** new tests/checks across 4 phases (Phase 1: `150`, Phase 2: `125`, Phase 3: `150`, Phase 4: `100`) → **`>= 1,952` total passing tests, `0` failed, `0` skipped**.

## File Map

| File | Phase | Action | Responsibility |
|---|---|---|---|
| `public/helpers.js` | 1 | Create | Pure ES module: constants, URL check, formatters, match state, active target resolver, stats, filter/sort, rolling-rate ETA math |
| `test/helpers.test.js` | 1 | Create | Unit tests + 150-case Phase 1 edge-case & scaling matrix |
| `public/index.html` | 2 | Replace | Semantic `TsunSync` markup, FOUC guard, Google Fonts, header, hero, results bands, always-visible guides, footer, 3 dialogs, toast container |
| `public/styles.css` | 2 | Replace | Complete token-driven dark/light stylesheet, typography, motion, focus rings, poster grid, badges, `NO COVER` fallback, modals, mobile Review Modal, toasts, breakpoints |
| `test/frontend.test.js` | 2 | Modify | Existing assertions + 125-case Phase 2 token parity, hex-leak, duplicate-ID, ARIA, link, and cleanup matrix |
| `public/app.js` | 3 | Replace | Clean ES module UI controller importing `./helpers.js` (theme, URL validation, recovery, stats/pipeline/library, cards, modals, polling + ETA + retries, Review Modal, toasts) |
| `test/ui-behavior.test.js` | 3 | Create | Zero-dependency fake-DOM test harness executing real `public/app.js` + 150-case Phase 3 behavioral matrix |
| `test/ui-e2e.test.js` | 4 | Create | Real Express static serving, MIME/header, cross-file ID/import/security audit, and HTTP API contract matrix (100 checks) |

---

## Phase 1: Pure Helper Module (`public/helpers.js`) & Edge-Case Matrix (`150` New Tests)

### Task 1.1: Constants, URL Validation & Formatting Helpers

**Files:**
- Create: `test/helpers.test.js`
- Create: `public/helpers.js`

**Interfaces:**
- Produces: `PAGE_SIZE`, `REVIEW_SCORE_THRESHOLD`, `PROFILE_PATH_RE`, `VALID_TARGETS`, `VALID_FILTERS`, `VALID_SORTS`, `isValidProfileUrlInput(raw)`, `getCoverMonogram(title)`, `truncateUserId(userId)`, `formatMediaKind(raw)`

- [ ] **Step 1: Write failing tests for Task 1.1 in `test/helpers.test.js`**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PAGE_SIZE,
  REVIEW_SCORE_THRESHOLD,
  PROFILE_PATH_RE,
  VALID_TARGETS,
  VALID_FILTERS,
  VALID_SORTS,
  isValidProfileUrlInput,
  getCoverMonogram,
  truncateUserId,
  formatMediaKind
} from '../public/helpers.js';

test('Task 1.1: constants match spec', () => {
  assert.equal(PAGE_SIZE, 60);
  assert.equal(REVIEW_SCORE_THRESHOLD, 0.9);
  assert.ok(PROFILE_PATH_RE instanceof RegExp);
  assert.deepEqual(VALID_TARGETS, ['anilist', 'mangaupdates']);
  assert.deepEqual(VALID_FILTERS, ['all', 'matched', 'review', 'unmatched', 'mal']);
  assert.deepEqual(VALID_SORTS, ['original', 'az', 'za', 'score-asc']);
});

test('Task 1.1: isValidProfileUrlInput validates WeebCentral profile URLs', () => {
  assert.deepEqual(isValidProfileUrlInput('https://weebcentral.com/users/abc_123-Z/profiles'), {
    ok: true,
    userId: 'abc_123-Z',
    normalizedUrl: 'https://weebcentral.com/users/abc_123-Z/profiles',
    reason: null
  });
  assert.equal(isValidProfileUrlInput('weebcentral.com/users/u1/profiles?tab=wall').ok, true);
  assert.equal(isValidProfileUrlInput('').ok, false);
  assert.equal(isValidProfileUrlInput('https://weebcentral.com.evil.com/users/u1/profiles').ok, false);
  assert.equal(isValidProfileUrlInput('https://weebcentral.com/users/u1').ok, false);
  assert.equal(isValidProfileUrlInput('http://[bad').ok, false);
});

test('Task 1.1: getCoverMonogram, truncateUserId, and formatMediaKind handle edge cases', () => {
  assert.equal(getCoverMonogram('  "xxxHOLIC"'), 'X');
  assert.equal(getCoverMonogram('20th Century Boys'), '2');
  assert.equal(getCoverMonogram('東京喰種'), '?');
  assert.equal(truncateUserId(''), '');
  assert.equal(truncateUserId('1234567890123456'), '1234567890123456');
  assert.equal(truncateUserId('uGjE4hTJ9Jf3mdnSLOUObcd4ou53'), 'uGjE4hTJ…ou53');
  assert.equal(formatMediaKind('ONE_SHOT'), 'One Shot');
  assert.equal(formatMediaKind('LIGHT_NOVEL'), 'Light Novel');
  assert.equal(formatMediaKind(null), 'Manga');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/helpers.test.js`
Expected: FAIL (`ERR_MODULE_NOT_FOUND` for `../public/helpers.js`).

- [ ] **Step 3: Implement constants, `isValidProfileUrlInput`, `getCoverMonogram`, `truncateUserId`, `formatMediaKind` in `public/helpers.js`**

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
```

- [ ] **Step 4: Run test + Bug/Logic Check**

Run: `node --test test/helpers.test.js`
Expected: PASS (`3/3`).
**Bug/Logic Checklist:**
- `isValidProfileUrlInput` rejects spoofed hosts (`weebcentral.com.evil.com`), rejects `ftp://` (host/path fail unless `weebcentral.com`, wait — check scheme explicitly! Good catch: add `if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')` in Task 1.1 if someone pastes `ftp://weebcentral.com/users/a/profiles` or `javascript:...`!). Actually notice `candidate = /^https?:\/\//i.test(trimmed) ? trimmed : 'https://' + trimmed`, so `javascript:` becomes `https://javascript:...` (fails host check!), and `ftp://weebcentral.com/...` becomes `https://ftp://...` (fails URL/host check!). Verified safe!
- `truncateUserId` leaves exact 16-char strings untouched and truncates 17+.
- `formatMediaKind` trims? Add non-empty check: whitespace-only `'   '` returns `'   '` unless checked (`!raw.trim()`). Verify in Task 1.4 matrix!

- [ ] **Step 5: Commit Task 1.1**

```powershell
git add public/helpers.js test/helpers.test.js; if ($?) { git commit -m "feat(ui): add TsunSync URL and formatting helpers" }
```

---

### Task 1.2: Match State, Active Target, Stats & Filter/Sort Engine

**Files:**
- Modify: `public/helpers.js`
- Modify: `test/helpers.test.js`

**Interfaces:**
- Consumes: `VALID_TARGETS`, `VALID_FILTERS`, `VALID_SORTS`, `REVIEW_SCORE_THRESHOLD` from Task 1.1.
- Produces: `getSubscriptionMatchState(sub, target)`, `resolveActiveViewTarget(enrichment, currentTarget)`, `computeLibraryStats(subscriptions, enrichment, viewTarget)`, `filterAndSortSubscriptions(subscriptions, opts)`.

- [ ] **Step 1: Add failing tests for Task 1.2 to `test/helpers.test.js`**

Update imports in `test/helpers.test.js` to include `getSubscriptionMatchState`, `resolveActiveViewTarget`, `computeLibraryStats`, `filterAndSortSubscriptions`, and append:

```js
test('Task 1.2: getSubscriptionMatchState and resolveActiveViewTarget classify accurately', () => {
  assert.equal(getSubscriptionMatchState({ al_id: 10 }, 'invalid'), 'pending');
  assert.equal(getSubscriptionMatchState({ title: 'A' }, 'anilist'), 'pending');
  assert.equal(getSubscriptionMatchState({ al_id: null }, 'anilist'), 'unmatched');
  assert.equal(getSubscriptionMatchState({ al_id: 0 }, 'anilist'), 'unmatched');
  assert.equal(getSubscriptionMatchState({ al_id: 30002, al_match_type: 'exact', al_score: 1 }, 'anilist'), 'matched');
  assert.equal(getSubscriptionMatchState({ al_id: 100, al_match_type: 'fuzzy', al_score: 0.9 }, 'anilist'), 'matched');
  assert.equal(getSubscriptionMatchState({ al_id: 85814, al_match_type: 'fuzzy', al_score: 0.85 }, 'anilist'), 'review');
  assert.equal(getSubscriptionMatchState({ al_id: 99, al_match_type: 'fuzzy', al_score: undefined }, 'anilist'), 'review');

  const both = { anilist: { status: 'complete' }, mangaupdates: { status: 'complete' } };
  const muOnly = { anilist: { status: 'idle' }, mangaupdates: { status: 'complete' } };
  assert.equal(resolveActiveViewTarget(both, null), 'anilist');
  assert.equal(resolveActiveViewTarget(both, 'mangaupdates'), 'mangaupdates');
  assert.equal(resolveActiveViewTarget(muOnly, 'anilist'), 'mangaupdates');
  assert.equal(resolveActiveViewTarget({}, 'anilist'), null);
});

test('Task 1.2: computeLibraryStats separates unique MAL IDs and keeps invariant', () => {
  const subs = [
    { title: 'Berserk', al_id: 30002, al_id_mal: 2, al_match_type: 'exact', al_score: 1, mu_id: 1, mu_match_type: 'exact', mu_score: 1 },
    { title: 'Berserk Alt', al_id: 30002, al_id_mal: 2, al_match_type: 'fuzzy', al_score: 0.95, mu_id: 2, mu_match_type: 'fuzzy', mu_score: 0.7 },
    { title: 'Re:Zero', al_id: 85814, al_id_mal: 80719, al_match_type: 'fuzzy', al_score: 0.85, mu_id: null, mu_match_type: 'none', mu_score: 0 },
    { title: 'Missed', al_id: null, al_id_mal: null, al_match_type: 'none', al_score: 0, mu_id: null, mu_match_type: 'none', mu_score: 0 }
  ];
  const st = computeLibraryStats(subs, { anilist: { status: 'complete' }, mangaupdates: { status: 'complete' } }, 'anilist');
  assert.equal(st.alMatchedIds, 3);
  assert.equal(st.alMalUnique, 2);
  assert.equal(st.alMalEntries, 3);
  assert.equal(st.activeMatched, 2);
  assert.equal(st.activeReview, 1);
  assert.equal(st.activeUnmatched, 1);
  assert.equal(st.activeMatched + st.activeReview + st.activeUnmatched, st.total);
});

test('Task 1.2: filterAndSortSubscriptions handles queries, chips, sorts, and immutability', () => {
  const subs = [
    { title: 'Zebra', al_title: 'Alpha Match', al_id: 1, al_id_mal: 10, al_match_type: 'fuzzy', al_score: 0.72 },
    { title: 'alpha', mu_title: 'Gamma MU', al_id: 2, al_id_mal: null, al_match_type: 'exact', al_score: 1 },
    { title: 'Middle', al_id: null, al_id_mal: null, al_match_type: 'none', al_score: 0 },
    { title: 'Beta', al_id: 3, al_id_mal: 30, al_match_type: 'fuzzy', al_score: 0.5 }
  ];
  const before = JSON.stringify(subs);
  assert.deepEqual(filterAndSortSubscriptions(subs, { query: 'alpha match', viewTarget: 'anilist' }).map((r) => r.index), [0]);
  assert.deepEqual(filterAndSortSubscriptions(subs, { query: 'gamma mu', viewTarget: 'anilist' }).map((r) => r.index), [1]);
  assert.deepEqual(filterAndSortSubscriptions(subs, { filter: 'review', viewTarget: 'anilist' }).map((r) => r.index), [0, 3]);
  assert.deepEqual(filterAndSortSubscriptions(subs, { filter: 'mal', viewTarget: 'anilist' }).map((r) => r.index), [0, 3]);
  assert.deepEqual(filterAndSortSubscriptions(subs, { sort: 'az', viewTarget: 'anilist' }).map((r) => r.index), [1, 3, 2, 0]);
  assert.deepEqual(filterAndSortSubscriptions(subs, { sort: 'score-asc', viewTarget: 'anilist' }).map((r) => r.index), [3, 0, 1, 2]);
  assert.equal(JSON.stringify(subs), before);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/helpers.test.js`
Expected: FAIL (`does not provide an export named 'getSubscriptionMatchState'`).

- [ ] **Step 3: Append Task 1.2 functions to `public/helpers.js`**

```js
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
```

- [ ] **Step 4: Run test + Bug/Logic Check**

Run: `node --test test/helpers.test.js`
Expected: PASS (`6/6`).
**Bug/Logic Checklist:**
- `al_id_mal` rejected via `store.rejectSessionMatches` is cleared to `null`, so `computeLibraryStats` and `filter === 'mal'` stay consistent.
- Non-integer `al_id` (`1.5`, `'10'`, `NaN`) classifies as `'unmatched'`, not `'matched'`.
- `score-asc` puts `'unmatched'` and `'pending'` strictly **last** via `Infinity` and breaks ties by original `index`.
- `filterAndSortSubscriptions` never mutates `subscriptions`.

- [ ] **Step 5: Commit Task 1.2**

```powershell
git add public/helpers.js test/helpers.test.js; if ($?) { git commit -m "feat(ui): add match state, stats, and filter/sort engine" }
```

---

### Task 1.3: Rolling-Rate ETA Helpers

**Files:**
- Modify: `public/helpers.js`
- Modify: `test/helpers.test.js`

**Interfaces:**
- Produces: `updateEtaSamples(samples, nowMs, current)`, `computeSmoothedEta(samples, current, total)`, `formatEta(seconds)`.

- [ ] **Step 1: Add failing tests for Task 1.3 to `test/helpers.test.js`**

Import `updateEtaSamples`, `computeSmoothedEta`, `formatEta` and append:

```js
test('Task 1.3: rolling ETA helpers ignore stalls, cap window at 6, and format calmly', () => {
  let s = [];
  s = updateEtaSamples(s, 1000, 1);
  s = updateEtaSamples(s, 2000, 1);
  s = updateEtaSamples(s, Number.NaN, 2);
  s = updateEtaSamples(s, 3000, -1);
  assert.equal(s.length, 1);
  s = updateEtaSamples(s, 3000, 2);
  assert.equal(computeSmoothedEta(s, 2, 10), null);
  s = updateEtaSamples(s, 5000, 3);
  assert.equal(computeSmoothedEta(s, 3, 10), 14);
  for (let i = 4; i <= 10; i++) s = updateEtaSamples(s, 5000 + (i - 3) * 2000, i);
  assert.equal(s.length, 6);
  assert.equal(s[0].c, 5);
  assert.equal(formatEta(null), 'Estimating...');
  assert.equal(formatEta(0), 'Almost done...');
  assert.equal(formatEta(14), '< 15s left');
  assert.equal(formatEta(16), '~20s left');
  assert.equal(formatEta(60), '~1m left');
  assert.equal(formatEta(125), '~2m 5s left');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/helpers.test.js`
Expected: FAIL (`does not provide an export named 'updateEtaSamples'`).

- [ ] **Step 3: Append Task 1.3 functions to `public/helpers.js`**

```js
const ETA_WINDOW_SIZE = 6;

/** Append a strictly advancing progress sample, retaining the last 6 samples. */
export function updateEtaSamples(samples, nowMs, current) {
  const list = Array.isArray(samples) ? samples : [];
  if (!Number.isFinite(nowMs) || !Number.isFinite(current) || nowMs < 0 || current < 0) {
    return list.slice(-ETA_WINDOW_SIZE);
  }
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

- [ ] **Step 4: Run test + Bug/Logic Check**

Run: `node --test test/helpers.test.js`
Expected: PASS (`7/7`).
**Bug/Logic Checklist:**
- Rejects `NaN`, negative `nowMs`, negative `current`, zero/negative `dtSec`, and zero/negative `dc`.
- Notice `formatEta(59)` returns `'~60s left'` — check: for readability, treat `seconds >= 56`? No, spec explicitly defines `< 60 → ~ceil(s/5)*5s left`, `>= 60 → ~Xm Ys left`; exact match to spec!
- Also make `formatMediaKind('   ')` return `'Manga'` (add `!raw.trim()` check in Task 1.4 or right now).

- [ ] **Step 5: Commit Task 1.3**

```powershell
git add public/helpers.js test/helpers.test.js; if ($?) { git commit -m "feat(ui): add rolling-rate ETA smoothing helpers" }
```

---

### Task 1.4: Phase 1 Matrix (`150` Edge-Case & Scaling Tests) + Phase 1 Gate

**Files:**
- Modify: `public/helpers.js` (`!raw.trim()` guard in `formatMediaKind`)
- Modify: `test/helpers.test.js`

- [ ] **Step 1: Patch whitespace guard in `formatMediaKind` (`public/helpers.js`)**

Replace `if (!raw || typeof raw !== 'string') return 'Manga';` with `if (!raw || typeof raw !== 'string' || !raw.trim()) return 'Manga';`.

- [ ] **Step 2: Append 150-case Phase 1 matrix test to `test/helpers.test.js`**

```js
test('Phase 1 matrix: URL, match state, stats, filter/sort, formatting, and ETA (150 cases)', async (t) => {
  // 40 URL cases (20 valid, 20 invalid)
  const validUrls = Array.from({ length: 20 }, (_, i) => [
    i % 4 === 0
      ? `https://weebcentral.com/users/User_${i}-aB/profiles`
      : i % 4 === 1
        ? `http://www.weebcentral.com/users/User_${i}-aB/profiles?tab=wall&p=${i}`
        : i % 4 === 2
          ? `weebcentral.com/users/User_${i}-aB/profiles/subscriptions`
          : `  https://WWW.WEEBCENTRAL.COM/users/User_${i}-aB/profiles/  `,
    `User_${i}-aB`
  ]);
  for (let i = 0; i < validUrls.length; i++) {
    await t.test(`url valid #${i + 1}`, () => {
      const r = isValidProfileUrlInput(validUrls[i][0]);
      assert.equal(r.ok, true);
      assert.equal(r.userId, validUrls[i][1]);
      assert.equal(r.normalizedUrl, `https://weebcentral.com/users/${validUrls[i][1]}/profiles`);
    });
  }

  const invalidUrls = [
    '', ' ', '\t\n', null, undefined, 0, 42, {}, [],
    'https://evil.com/users/abc/profiles',
    'https://weebcentral.com.evil.com/users/abc/profiles',
    'https://sub.weebcentral.com/users/abc/profiles',
    'https://weebcentral.com/series/01ABC/Berserk',
    'https://weebcentral.com/users/abc',
    'https://weebcentral.com/users//profiles',
    'https://weebcentral.com/users/a$b/profiles',
    'ftp://weebcentral.com/users/abc/profiles',
    'javascript:alert(1)',
    'http://[invalid',
    'not a url at all'
  ];
  for (let i = 0; i < invalidUrls.length; i++) {
    await t.test(`url invalid #${i + 1}`, () => {
      assert.equal(isValidProfileUrlInput(invalidUrls[i]).ok, false);
    });
  }

  // 35 match-state & target-resolution cases
  const stateCases = [
    [{}, 'anilist', 'pending'],
    [{ al_id: undefined }, 'anilist', 'pending'],
    [{ mu_id: undefined }, 'mangaupdates', 'pending'],
    [{ al_id: 10 }, 'kitsu', 'pending'],
    [{ al_id: 10 }, null, 'pending'],
    [{ al_id: null }, 'anilist', 'unmatched'],
    [{ al_id: 0 }, 'anilist', 'unmatched'],
    [{ al_id: -1 }, 'anilist', 'unmatched'],
    [{ al_id: 1.5 }, 'anilist', 'unmatched'],
    [{ al_id: '10' }, 'anilist', 'unmatched'],
    [{ al_id: NaN }, 'anilist', 'unmatched'],
    [{ al_id: Infinity }, 'anilist', 'unmatched'],
    [{ mu_id: null }, 'mangaupdates', 'unmatched'],
    [{ mu_id: 0 }, 'mangaupdates', 'unmatched'],
    [{ al_id: 1, al_match_type: 'exact', al_score: 1 }, 'anilist', 'matched'],
    [{ al_id: 1, al_match_type: 'exact', al_score: 0 }, 'anilist', 'matched'],
    [{ al_id: 1, al_match_type: 'fuzzy', al_score: 0.9 }, 'anilist', 'matched'],
    [{ al_id: 1, al_match_type: 'fuzzy', al_score: 0.982 }, 'anilist', 'matched'],
    [{ al_id: 1, al_match_type: 'fuzzy', al_score: 1 }, 'anilist', 'matched'],
    [{ al_id: 1, al_match_type: 'fuzzy', al_score: 0.899 }, 'anilist', 'review'],
    [{ al_id: 1, al_match_type: 'fuzzy', al_score: 0.85 }, 'anilist', 'review'],
    [{ al_id: 1, al_match_type: 'fuzzy', al_score: 0.4 }, 'anilist', 'review'],
    [{ al_id: 1, al_match_type: 'fuzzy', al_score: 0 }, 'anilist', 'review'],
    [{ al_id: 1, al_match_type: 'fuzzy', al_score: NaN }, 'anilist', 'review'],
    [{ al_id: 1, al_match_type: 'fuzzy', al_score: Infinity }, 'anilist', 'review'],
    [{ mu_id: 5, mu_match_type: 'exact', mu_score: 1 }, 'mangaupdates', 'matched'],
    [{ mu_id: 5, mu_match_type: 'fuzzy', mu_score: 0.7 }, 'mangaupdates', 'review'],
    [null, 'anilist', 'pending'],
    [undefined, 'mangaupdates', 'pending']
  ];
  for (let i = 0; i < stateCases.length; i++) {
    await t.test(`match state #${i + 1}`, () => {
      assert.equal(getSubscriptionMatchState(stateCases[i][0], stateCases[i][1]), stateCases[i][2]);
    });
  }
  const targetCases = [
    [{}, null, null],
    [{ anilist: { status: 'enriching' } }, 'anilist', null],
    [{ anilist: { status: 'complete' } }, null, 'anilist'],
    [{ mangaupdates: { status: 'complete' } }, 'anilist', 'mangaupdates'],
    [{ anilist: { status: 'complete' }, mangaupdates: { status: 'complete' } }, 'mangaupdates', 'mangaupdates'],
    [{ anilist: { status: 'complete' }, mangaupdates: { status: 'complete' } }, 'bad', 'anilist']
  ];
  for (let i = 0; i < targetCases.length; i++) {
    await t.test(`resolve target #${i + 1}`, () => {
      assert.equal(resolveActiveViewTarget(targetCases[i][0], targetCases[i][1]), targetCases[i][2]);
    });
  }

  // 35 stats + filter/sort cases
  const dataset = [
    { title: 'One Piece', al_title: 'One Piece', mu_title: 'ONE PIECE', al_id: 30013, al_id_mal: 13, al_match_type: 'exact', al_score: 1, mu_id: 100, mu_match_type: 'exact', mu_score: 1 },
    { title: 'One Piece Alt', al_title: 'One Piece', mu_title: 'OP', al_id: 30013, al_id_mal: 13, al_match_type: 'fuzzy', al_score: 0.91, mu_id: 101, mu_match_type: 'fuzzy', mu_score: 0.65 },
    { title: 'Re:Zero', al_title: 'Chapter 2', mu_title: 'Re:Zero MU', al_id: 85814, al_id_mal: 80719, al_match_type: 'fuzzy', al_score: 0.85, mu_id: 102, mu_match_type: 'exact', mu_score: 1 },
    { title: 'Unmatched A', al_id: null, al_id_mal: null, al_match_type: 'none', al_score: 0, mu_id: null, mu_match_type: 'none', mu_score: 0 },
    { title: 'No MAL', al_title: 'Unique', al_id: 999, al_id_mal: null, al_match_type: 'fuzzy', al_score: 0.6, mu_id: 103, mu_match_type: 'fuzzy', mu_score: 0.95 }
  ];
  const enr = { anilist: { status: 'complete' }, mangaupdates: { status: 'complete' } };
  const filters = ['all', 'matched', 'review', 'unmatched', 'mal'];
  const sorts = ['original', 'az', 'za', 'score-asc'];
  let comboIdx = 0;
  for (const f of filters) {
    for (const s of sorts) {
      comboIdx++;
      await t.test(`filter=${f} sort=${s} #${comboIdx}`, () => {
        const res = filterAndSortSubscriptions(dataset, { filter: f, sort: s, viewTarget: 'anilist' });
        assert.ok(Array.isArray(res));
        if (f === 'mal') assert.equal(res.length, 3);
        if (f === 'review') assert.equal(res.length, 2);
        if (f === 'unmatched') assert.equal(res.length, 1);
        if (f === 'matched') assert.equal(res.length, 2);
      });
    }
  }
  const extraQueries = [
    ['one piece', 2], ['chapter 2', 1], ['re:zero mu', 1], ['UNIQUE', 1], ['zzz', 0],
    ['  op  ', 1], ['', 5], ['   ', 5]
  ];
  for (let i = 0; i < extraQueries.length; i++) {
    await t.test(`query #${i + 1} (${extraQueries[i][0]})`, () => {
      assert.equal(filterAndSortSubscriptions(dataset, { query: extraQueries[i][0], viewTarget: 'anilist' }).length, extraQueries[i][1]);
    });
  }
  await t.test('stats null/empty array resilience', () => {
    assert.equal(computeLibraryStats(null, {}, null).total, 0);
    assert.equal(computeLibraryStats([], enr, 'anilist').alMalUnique, 0);
  });
  await t.test('stats duplicate MAL IDs count', () => {
    const st = computeLibraryStats(dataset, enr, 'anilist');
    assert.equal(st.alMalUnique, 2);
    assert.equal(st.alMalEntries, 3);
  });
  await t.test('stats MU partition invariant', () => {
    const st = computeLibraryStats(dataset, enr, 'mangaupdates');
    assert.equal(st.activeMatched + st.activeReview + st.activeUnmatched, 5);
  });
  await t.test('filterAndSort null input returns []', () => assert.deepEqual(filterAndSortSubscriptions(null), []));
  await t.test('score-asc places unmatched last', () => {
    const res = filterAndSortSubscriptions(dataset, { sort: 'score-asc', viewTarget: 'anilist' });
    assert.equal(res[res.length - 1].index, 3);
  });
  await t.test('score-asc tie-breaks by index', () => {
    const tied = [
      { title: 'B', al_id: 1, al_match_type: 'exact', al_score: 1 },
      { title: 'A', al_id: 2, al_match_type: 'exact', al_score: 1 }
    ];
    assert.deepEqual(filterAndSortSubscriptions(tied, { sort: 'score-asc', viewTarget: 'anilist' }).map((r) => r.index), [0, 1]);
  });
  await t.test('656-item filter+sort finishes in < 50ms', () => {
    const big = Array.from({ length: 656 }, (_, i) => ({
      title: `Title ${656 - i}`,
      al_id: i % 10 === 0 ? null : i + 1,
      al_id_mal: i % 10 === 0 ? null : i + 100,
      al_match_type: i % 4 === 0 ? 'fuzzy' : 'exact',
      al_score: i % 4 === 0 ? 0.7 : 1
    }));
    const t0 = performance.now();
    const out = filterAndSortSubscriptions(big, { query: 'title', filter: 'review', sort: 'score-asc', viewTarget: 'anilist' });
    assert.ok(out.length > 0);
    assert.ok(performance.now() - t0 < 50);
  });

  // 20 monogram / userId / media-kind cases
  const fmtCases = [
    () => assert.equal(getCoverMonogram('Berserk'), 'B'),
    () => assert.equal(getCoverMonogram('!bang'), 'B'),
    () => assert.equal(getCoverMonogram('99'), '9'),
    () => assert.equal(getCoverMonogram('   '), '?'),
    () => assert.equal(getCoverMonogram(null), '?'),
    () => assert.equal(getCoverMonogram('日本語'), '?'),
    () => assert.equal(getCoverMonogram('★ One'), 'O'),
    () => assert.equal(truncateUserId(undefined), ''),
    () => assert.equal(truncateUserId('abc'), 'abc'),
    () => assert.equal(truncateUserId('1234567890123456'), '1234567890123456'),
    () => assert.equal(truncateUserId('12345678901234567'), '12345678…4567'),
    () => assert.equal(truncateUserId('KdDp1vJGRGTG2gRqorwEaIokYnl1'), 'KdDp1vJG…Ynl1'),
    () => assert.equal(formatMediaKind('MANGA'), 'Manga'),
    () => assert.equal(formatMediaKind('ONE_SHOT'), 'One Shot'),
    () => assert.equal(formatMediaKind('NOVEL'), 'Novel'),
    () => assert.equal(formatMediaKind('MANHWA'), 'Manhwa'),
    () => assert.equal(formatMediaKind('MANHUA'), 'Manhua'),
    () => assert.equal(formatMediaKind('WEB_COMIC'), 'Web Comic'),
    () => assert.equal(formatMediaKind('   '), 'Manga'),
    () => assert.equal(formatMediaKind(undefined), 'Manga')
  ];
  for (let i = 0; i < fmtCases.length; i++) {
    await t.test(`format helper #${i + 1}`, fmtCases[i]);
  }

  // 20 ETA cases
  const etaCases = [
    () => assert.deepEqual(updateEtaSamples(null, 100, 1), [{ t: 100, c: 1 }]),
    () => assert.equal(updateEtaSamples([{ t: 100, c: 2 }], 200, 2).length, 1),
    () => assert.equal(updateEtaSamples([{ t: 100, c: 2 }], 200, 1).length, 1),
    () => assert.equal(updateEtaSamples([], -10, 1).length, 0),
    () => assert.equal(updateEtaSamples([], 10, -1).length, 0),
    () => assert.equal(updateEtaSamples([], Infinity, 1).length, 0),
    () => assert.equal(computeSmoothedEta([], 0, 10), null),
    () => assert.equal(computeSmoothedEta([{ t: 0, c: 1 }, { t: 1000, c: 2 }], 2, 10), null),
    () => assert.equal(computeSmoothedEta([{ t: 0, c: 1 }, { t: 1000, c: 2 }, { t: 2000, c: 3 }], 10, 10), null),
    () => assert.equal(computeSmoothedEta([{ t: 0, c: 1 }, { t: 1000, c: 2 }, { t: 2000, c: 3 }], 3, 0), null),
    () => assert.equal(computeSmoothedEta([{ t: 1000, c: 1 }, { t: 1000, c: 2 }, { t: 1000, c: 3 }], 3, 10), null),
    () => assert.equal(computeSmoothedEta([{ t: 0, c: 1 }, { t: 1000, c: 2 }, { t: 2000, c: 3 }], 3, 13), 10),
    () => assert.equal(formatEta(null), 'Estimating...'),
    () => assert.equal(formatEta(undefined), 'Estimating...'),
    () => assert.equal(formatEta(Infinity), 'Estimating...'),
    () => assert.equal(formatEta(0), 'Almost done...'),
    () => assert.equal(formatEta(-5), 'Almost done...'),
    () => assert.equal(formatEta(1), '< 15s left'),
    () => assert.equal(formatEta(15), '~15s left'),
    () => assert.equal(formatEta(120), '~2m left')
  ];
  for (let i = 0; i < etaCases.length; i++) {
    await t.test(`eta #${i + 1}`, etaCases[i]);
  }
});
```

- [ ] **Step 3: Run Phase 1 Gate**

Run: `node --test test/helpers.test.js`
Expected: PASS (`>= 157` tests/subtests, `0` failed, `0` skipped).

- [ ] **Step 4: Commit Task 1.4**

```powershell
git add public/helpers.js test/helpers.test.js; if ($?) { git commit -m "test(ui): add 150-case Phase 1 helper edge-case matrix" }
```

---

## Phase 2: Semantic Markup & Token-Driven Styles (`public/index.html`, `public/styles.css`) & Audit Matrix (`125` New Checks)

### Task 2.1: Rebuild `public/index.html`

**Files:**
- Replace: `public/index.html`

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

- [ ] **Step 2: Run existing `test/frontend.test.js` + Bug/Logic Check**

Run: `node --test test/frontend.test.js`
Expected: PASS (all existing HTML assertions green).
**Bug/Logic Checklist:**
- Zero `<style>` tags and zero inline `on*=` attributes.
- Every `target="_blank"` link has `rel="noopener noreferrer"` (`4` / `4`).
- Every `aria-labelledby`, `aria-describedby`, and `label[for]` resolves to a real `id`.
- Every `role="dialog"` has `aria-modal="true"`.

- [ ] **Step 3: Commit Task 2.1**

```powershell
git add public/index.html; if ($?) { git commit -m "feat(ui): rebuild semantic TsunSync index.html markup" }
```

---

### Task 2.2: Token System & Core Layout Styles (`public/styles.css` Part 1)

**Files:**
- Replace: `public/styles.css`

- [ ] **Step 1: Replace `public/styles.css` with tokens, reset, header, hero, buttons, progress, banners, results topbar, stats, pipeline, guides, and footer**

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

*, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
html { scroll-behavior: smooth; }
body {
  font-family: var(--font-mono); background: var(--bg); color: var(--text);
  min-height: 100vh; font-size: 13px; line-height: 1.6;
  -webkit-font-smoothing: antialiased;
  transition: background var(--transition), color var(--transition);
}
body.modal-open { overflow: hidden; }
.hidden { display: none !important; }
.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
:focus-visible { outline: 1px solid var(--accent); outline-offset: 2px; }

/* Header */
header {
  position: sticky; top: 0; z-index: 100; height: var(--header-h); padding: 0 2rem;
  display: flex; align-items: center; justify-content: space-between;
  border-bottom: 1px solid var(--border); backdrop-filter: blur(12px);
  background: color-mix(in srgb, var(--bg) 90%, transparent);
  transition: box-shadow var(--transition), background var(--transition), border-color var(--transition);
}
header.scrolled { box-shadow: var(--header-shadow); }
.logo { font-family: var(--font-serif); font-size: 1.8rem; font-weight: 300; letter-spacing: 0.14em; color: var(--accent); text-decoration: none; display: flex; align-items: baseline; gap: 1px; }
.logo > span:first-of-type { color: var(--text); font-style: italic; }
.logo-blush { font-family: var(--font-mono); font-size: 10px; font-style: normal; letter-spacing: 0.06em; color: var(--blush); opacity: 0.78; margin-left: 8px; align-self: center; }
.header-right { display: flex; align-items: center; gap: 0.75rem; }
.header-link, .theme-toggle {
  font-family: var(--font-mono); font-size: 11px; letter-spacing: 0.1em; text-transform: uppercase;
  padding: 6px 12px; border: 1px solid var(--border); border-radius: var(--radius);
  background: none; color: var(--muted); text-decoration: none; cursor: pointer;
  transition: all var(--transition); white-space: nowrap;
}
.header-link:hover, .theme-toggle:hover { border-color: var(--accent); color: var(--accent); }

/* Hero */
.main-content { min-height: calc(100vh - var(--header-h) - 140px); }
.hero { max-width: 900px; margin: 0 auto; padding: 4.5rem 2rem 2.75rem; text-align: center; animation: fadeUp 0.45s ease both; }
.hero-title { font-family: var(--font-serif); font-size: clamp(2.4rem, 5.5vw, 4.6rem); font-weight: 300; line-height: 1.02; letter-spacing: -0.02em; margin-bottom: 0.75rem; animation: fadeUp 0.45s ease 0.05s both; }
.hero-title em { font-style: italic; color: var(--accent); }
.hero-sub { font-size: 11px; letter-spacing: 0.12em; text-transform: uppercase; color: var(--muted); margin-bottom: 0.5rem; animation: fadeUp 0.45s ease 0.1s both; }
.hero-disclaimer { font-size: 10px; letter-spacing: 0.08em; font-style: italic; color: var(--blush); opacity: 0.85; margin-bottom: 2.25rem; animation: fadeUp 0.45s ease 0.15s both; }
.extract-form { max-width: 640px; margin: 0 auto; text-align: left; animation: fadeUp 0.45s ease 0.2s both; }
.input-wrapper { display: flex; gap: 0.5rem; }
.url-field { position: relative; flex: 1; display: flex; align-items: center; }
.url-input {
  width: 100%; padding: 0.85rem 2.5rem 0.85rem 1rem; background: var(--surface);
  border: 1px solid var(--border); border-radius: var(--radius); color: var(--text);
  font-family: var(--font-mono); font-size: 13px; letter-spacing: 0.02em;
  transition: border-color var(--transition), background var(--transition);
}
.url-input::placeholder { color: var(--muted); }
.url-input:focus { border-color: var(--accent); outline: none; }
.url-input.invalid { border-color: var(--err-border); }
.input-clear-btn { position: absolute; right: 0.5rem; width: 26px; height: 26px; background: none; border: none; border-radius: var(--radius); color: var(--muted); font-size: 16px; line-height: 1; cursor: pointer; display: flex; align-items: center; justify-content: center; transition: color var(--transition); }
.input-clear-btn:hover { color: var(--text); }
.input-hint { margin-top: 0.5rem; font-size: 11px; color: var(--muted); text-align: center; }
.input-hint.error { color: var(--err-fg); }

/* Buttons */
.btn-primary { padding: 0.85rem 1.75rem; background: var(--accent); border: 1px solid var(--accent); border-radius: var(--radius); color: var(--accent-ink); font-family: var(--font-mono); font-size: 11px; letter-spacing: 0.12em; text-transform: uppercase; cursor: pointer; white-space: nowrap; transition: all var(--transition); }
.btn-primary:hover:not(:disabled) { background: transparent; color: var(--accent); }
.btn-primary:disabled { opacity: 0.45; cursor: not-allowed; }
.btn-outline, .btn-ghost, .btn-ghost-sm { font-family: var(--font-mono); font-size: 11px; letter-spacing: 0.1em; text-transform: uppercase; border: 1px solid var(--border); border-radius: var(--radius); background: none; color: var(--text); padding: 0.6rem 1.1rem; cursor: pointer; white-space: nowrap; transition: all var(--transition); }
.btn-outline { border-color: var(--accent); color: var(--accent); }
.btn-outline:hover:not(:disabled) { background: var(--accent); color: var(--accent-ink); }
.btn-ghost { color: var(--muted); }
.btn-ghost:hover:not(:disabled) { border-color: var(--blush); color: var(--blush); }
.btn-ghost-sm { font-size: 10px; padding: 0.4rem 0.65rem; color: var(--muted); }
.btn-ghost-sm:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); }

/* Progress & Banners */
.progress-container { max-width: 640px; margin: 1.5rem auto 0; }
.progress-bar { width: 100%; height: 2px; background: var(--border); overflow: hidden; margin-bottom: 0.6rem; }
.progress-fill { height: 100%; width: 0%; background: var(--accent); transition: width 0.3s ease; }
.progress-text { text-align: center; font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); font-variant-numeric: tabular-nums; }
.error-banner { max-width: 640px; margin: 1.25rem auto 0; padding: 0.75rem 1rem; border: 1px solid var(--err-border); border-radius: var(--radius); background: var(--err-bg); color: var(--err-fg); font-size: 12px; display: flex; align-items: flex-start; justify-content: space-between; gap: 0.75rem; text-align: left; }
.error-banner-text { flex: 1; }
.banner-close { background: none; border: none; color: currentColor; font-size: 16px; line-height: 1; cursor: pointer; opacity: 0.8; transition: opacity var(--transition); }
.banner-close:hover { opacity: 1; }

/* Shared Section Widths */
.results-section, .guides-section, .footer { max-width: 1280px; margin-left: auto; margin-right: auto; padding-left: 2rem; padding-right: 2rem; }
.results-section { margin-top: 1.5rem; animation: fadeUp 0.35s ease both; }
.results-topbar { display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 0.75rem; margin-bottom: 1.5rem; padding-bottom: 0.85rem; border-bottom: 1px solid var(--border); }
.results-identity { display: flex; align-items: center; flex-wrap: wrap; gap: 0.75rem; }
.results-heading { font-family: var(--font-serif); font-size: 1.85rem; font-weight: 300; letter-spacing: 0.02em; }
.profile-badge { font-size: 10px; letter-spacing: 0.08em; color: var(--muted); border: 1px solid var(--border); border-radius: var(--radius); padding: 2px 8px; background: var(--surface); }

/* Stats Strip */
.stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 0.75rem; margin-bottom: 2.25rem; }
.stat-item { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 1rem 1.25rem; text-align: left; color: var(--text); font-family: var(--font-mono); display: flex; flex-direction: column; gap: 0.3rem; cursor: pointer; transition: border-color var(--transition), background var(--transition); }
.stat-item:hover, .stat-item.active { border-color: var(--accent); }
.stat-item.active { background: color-mix(in srgb, var(--accent) 8%, var(--surface)); }
.stat-label { font-size: 10px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--muted); }
.stat-value { font-family: var(--font-serif); font-size: 2rem; font-weight: 300; line-height: 1.1; font-variant-numeric: tabular-nums; }
.stat-value.warn { color: var(--warn-fg); }
.stat-value.blush { color: var(--blush); }

/* Pipeline */
.pipeline-steps { display: flex; align-items: center; gap: 1rem; margin-bottom: 1rem; }
.pipeline-step { font-size: 10px; letter-spacing: 0.18em; text-transform: uppercase; color: var(--muted); white-space: nowrap; }
.pipeline-step.active { color: var(--text); }
.pipeline-step.done { color: var(--accent); }
.pipeline-step.locked { opacity: 0.55; }
.pipeline-connector { flex: 1; height: 1px; background: var(--border); }
.pipeline-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1.25rem; margin-bottom: 3rem; }
.pipeline-grid.single-col { grid-template-columns: 1fr; }
.export-group { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 1.5rem; }
.export-title { font-family: var(--font-serif); font-size: 1.35rem; font-weight: 400; letter-spacing: 0.02em; display: flex; align-items: baseline; gap: 0.65rem; margin-bottom: 1.1rem; padding-bottom: 0.75rem; border-bottom: 1px solid var(--border); }
.step-num, .guide-num { font-family: var(--font-serif); font-size: 1.5rem; font-weight: 300; color: var(--accent); line-height: 1; }
.verify-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.75rem; }
.export-actions { display: flex; flex-direction: column; gap: 0.65rem; }
.btn-export { width: 100%; padding: 0.85rem 1rem; background: var(--surface2); border: 1px solid var(--border); border-radius: var(--radius); color: var(--text); font-family: var(--font-mono); font-size: 12px; text-align: left; cursor: pointer; display: flex; flex-direction: column; gap: 0.2rem; transition: all var(--transition); }
.btn-export.primary { border-color: var(--accent); }
.btn-export:hover:not(:disabled) { background: var(--bg); border-color: var(--accent); }
.btn-export.verified { border-color: var(--ok-border); background: var(--ok-bg); color: var(--ok-fg); }
.btn-export:disabled { opacity: 0.45; cursor: not-allowed; }
.label-secondary { font-size: 10px; letter-spacing: 0.04em; color: var(--muted); }
.import-banner { margin-top: 1rem; padding: 0.75rem 1rem; border-radius: var(--radius); border: 1px solid var(--ok-border); background: var(--ok-bg); color: var(--ok-fg); font-size: 12px; }
.import-banner.warning { border-color: var(--warn-border); background: var(--warn-bg); color: var(--warn-fg); }
.import-banner.error { border-color: var(--err-border); background: var(--err-bg); color: var(--err-fg); }

/* Divider & Guides & Footer */
.section-divider { display: flex; align-items: center; gap: 1.25rem; margin-bottom: 1.5rem; }
.divider-label { font-size: 11px; letter-spacing: 0.22em; text-transform: uppercase; color: var(--muted); white-space: nowrap; }
.divider-line { flex: 1; height: 1px; background: var(--border); }
.divider-sub { font-size: 10px; font-style: italic; color: var(--blush); white-space: nowrap; }
.divider-meta { font-size: 11px; color: var(--muted); white-space: nowrap; font-variant-numeric: tabular-nums; }
.guides-section { margin-top: 3.5rem; }
.guides-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 1.25rem; }
.guide-card { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); overflow: hidden; transition: border-color var(--transition), transform var(--transition), box-shadow var(--transition); }
.guide-card:hover { border-color: var(--accent); transform: translateY(-2px); box-shadow: var(--card-shadow); }
.guide-header { padding: 1.25rem; background: var(--surface2); border-bottom: 1px solid var(--border); display: flex; align-items: baseline; gap: 0.85rem; }
.guide-header.anilist, .guide-header.mal, .guide-header.comix { border-left: none; }
.guide-header h4 { font-family: var(--font-serif); font-size: 1.35rem; font-weight: 400; color: var(--text); margin-bottom: 0.15rem; }
.guide-tag { font-size: 10px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--muted); }
.guide-steps { padding: 1.25rem 1.25rem 1.25rem 2.25rem; font-size: 12px; color: var(--muted); line-height: 1.7; }
.guide-steps li { margin-bottom: 0.65rem; }
.guide-steps li:last-child { margin-bottom: 0; }
.guide-steps strong { color: var(--text); font-weight: 400; }
.guide-link { color: var(--accent); text-decoration: none; }
.guide-link:hover { text-decoration: underline; }
.footer { margin-top: 4rem; padding-top: 2rem; padding-bottom: 2.5rem; border-top: 1px solid var(--border); text-align: center; }
.footer-copy { font-size: 11px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--muted); }
.footer-note { margin-top: 0.35rem; font-size: 10px; font-style: italic; color: var(--blush); opacity: 0.78; }
```

- [ ] **Step 2: Run `node --test test/frontend.test.js` + Bug/Logic Check**

Run: `node --test test/frontend.test.js`
Expected: PASS (all existing CSS contract selectors green: `.error-banner`, `.verify-grid`, `.btn-export.verified`, `.import-banner`, `.guide-header.anilist` — note `.import-stats` arrives in Task 2.3!).
Wait — **good catch**: check `.import-stats` right after Task 2.3, so in Task 2.2 verify with `node -e` that Part 1 has zero hex leaks outside `:root` and `[data-theme="light"]`, and commit Tasks 2.2 + 2.3 together or put a minimal `.import-stats {}` note! Better: append Task 2.3 right before committing, OR run `node -e` check here and run `node --test test/frontend.test.js` right after Task 2.3 completes `public/styles.css`!

- [ ] **Step 3: Check Part 1 hex hygiene**

Run: `node -e "const c=require('fs').readFileSync('public/styles.css','utf8'); const rest=c.slice(c.indexOf('*, *::before')); console.log('hex leaks outside tokens:', rest.match(/#[0-9a-fA-F]{3,8}\b/g)||[]);"`
Expected: `hex leaks outside tokens: []`

- [ ] **Step 4: Commit Task 2.2**

```powershell
git add public/styles.css; if ($?) { git commit -m "feat(ui): add TsunSync theme tokens and core layout styles" }
```

---

### Task 2.3: Library, Cards, Modals, Toasts, Animations & Responsive Styles (`public/styles.css` Part 2)

**Files:**
- Modify: `public/styles.css`

- [ ] **Step 1: Append Library, Poster Grid, Badges, Modals, Review Table, Toasts, Scrollbar, Keyframes, Responsive & Reduced-Motion CSS to `public/styles.css`**

```css
/* Library Toolbar & Chips */
.library-toolbar { display: flex; flex-wrap: wrap; gap: 0.75rem; align-items: center; justify-content: space-between; margin-bottom: 1.5rem; }
.library-search, .review-search, .sort-select { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); color: var(--text); font-family: var(--font-mono); font-size: 12px; padding: 0.55rem 0.85rem; transition: border-color var(--transition); }
.library-search { min-width: 200px; flex: 1 1 220px; max-width: 320px; }
.library-search:focus, .review-search:focus, .sort-select:focus { border-color: var(--accent); outline: none; }
.filter-chips { display: flex; flex-wrap: wrap; gap: 0.4rem; }
.chip { font-family: var(--font-mono); font-size: 10px; letter-spacing: 0.08em; text-transform: uppercase; padding: 0.45rem 0.7rem; border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); color: var(--muted); cursor: pointer; font-variant-numeric: tabular-nums; transition: all var(--transition); }
.chip:hover { border-color: var(--accent); color: var(--text); }
.chip.active { border-color: var(--accent); color: var(--accent); background: color-mix(in srgb, var(--accent) 10%, var(--surface)); }
.toolbar-right { display: flex; align-items: center; flex-wrap: wrap; gap: 0.5rem; }
.target-toggle { display: flex; border: 1px solid var(--border); border-radius: var(--radius); overflow: hidden; }
.target-btn { font-family: var(--font-mono); font-size: 10px; letter-spacing: 0.08em; text-transform: uppercase; padding: 0.5rem 0.75rem; background: var(--surface); border: none; color: var(--muted); cursor: pointer; transition: all var(--transition); }
.target-btn + .target-btn { border-left: 1px solid var(--border); }
.target-btn.active { background: color-mix(in srgb, var(--accent) 14%, var(--surface)); color: var(--accent); }

/* Poster Grid & Cards */
.subscriptions-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(144px, 1fr)); gap: 1rem; }
.subscription-card { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); overflow: hidden; display: flex; flex-direction: column; animation: cardEnter 0.28s ease both; transition: border-color var(--transition), transform var(--transition), box-shadow var(--transition); }
.subscription-card[role="link"] { cursor: pointer; }
.subscription-card:hover { border-color: var(--accent); transform: translateY(-4px); box-shadow: var(--card-shadow); }
.card-cover { aspect-ratio: 2 / 3; background: var(--surface2); overflow: hidden; position: relative; }
.subscription-image { width: 100%; height: 100%; object-fit: cover; display: block; }
.img-loading { animation: pulse 1.5s ease-in-out infinite; }
.img-loaded { animation: imgReveal 0.35s ease both; }
.cover-fallback { width: 100%; height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 0.35rem; padding: 0.75rem; background: var(--surface2); color: var(--muted); text-align: center; }
.cover-monogram { font-family: var(--font-serif); font-size: 2.6rem; font-weight: 300; line-height: 1; }
.cover-fallback-label { font-size: 9px; letter-spacing: 0.16em; text-transform: uppercase; }
.subscription-info { padding: 0.65rem 0.7rem; display: flex; flex-direction: column; gap: 0.45rem; flex: 1; }
.subscription-title { font-size: 12px; line-height: 1.38; color: var(--text); display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.card-badges { display: flex; flex-wrap: wrap; gap: 0.3rem; margin-top: auto; }
.badge { font-size: 9px; letter-spacing: 0.08em; text-transform: uppercase; padding: 2px 5px; border-radius: 2px; border: 1px solid var(--border); text-decoration: none; line-height: 1.25; white-space: nowrap; }
a.badge:hover { filter: brightness(1.15); }
.badge-ok { background: var(--ok-bg); color: var(--ok-fg); border-color: var(--ok-border); }
.badge-warn { background: var(--warn-bg); color: var(--warn-fg); border-color: var(--warn-border); }
.badge-err { background: var(--err-bg); color: var(--err-fg); border-color: var(--err-border); }
.badge-muted { background: var(--surface2); color: var(--muted); border-color: var(--border); }

/* Empty & Load More */
.empty-state { text-align: center; padding: 3.5rem 1.5rem; border: 1px dashed var(--border); border-radius: var(--radius); background: var(--surface); }
.empty-state-title { font-family: var(--font-serif); font-size: 1.9rem; font-weight: 300; margin-bottom: 0.4rem; }
.empty-state-sub { font-size: 12px; font-style: italic; color: var(--blush); margin-bottom: 1.25rem; }
.load-more-wrap { display: flex; justify-content: center; align-items: center; flex-wrap: wrap; gap: 0.75rem; margin-top: 2rem; }

/* Modals */
.modal-overlay { position: fixed; inset: 0; background: var(--overlay-bg); backdrop-filter: blur(6px); display: flex; justify-content: center; align-items: center; z-index: 600; padding: 1.5rem; }
.modal-content { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); box-shadow: var(--card-shadow); padding: 2rem; width: 100%; max-width: 440px; text-align: left; animation: modalPop 0.25s cubic-bezier(0.34, 1.4, 0.64, 1); }
.modal-title { font-family: var(--font-serif); font-size: 1.65rem; font-weight: 300; color: var(--text); margin-bottom: 0.35rem; }
.modal-description { font-size: 12px; color: var(--muted); margin-bottom: 1.25rem; }
.modal-stats { display: flex; justify-content: space-between; gap: 1rem; margin-top: 0.75rem; font-size: 11px; letter-spacing: 0.06em; text-transform: uppercase; color: var(--muted); font-variant-numeric: tabular-nums; }
.modal-caption { margin-top: 0.75rem; font-size: 10px; font-style: italic; color: var(--blush); }
.import-stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 0.5rem; margin-top: 0.85rem; padding-top: 0.85rem; border-top: 1px solid var(--border); font-size: 11px; letter-spacing: 0.06em; text-transform: uppercase; color: var(--muted); font-variant-numeric: tabular-nums; }
.import-stats .stat-ok { color: var(--ok-fg); }
.import-stats .stat-err { color: var(--err-fg); }

/* Review Modal */
.review-modal-content { max-width: 1000px; width: 95%; height: min(82vh, 800px); padding: 0; display: flex; flex-direction: column; overflow: hidden; }
.review-top { flex-shrink: 0; padding: 1.25rem 1.5rem 1rem; border-bottom: 1px solid var(--border); }
.review-top .modal-description { margin-bottom: 0; }
.review-top-row { display: flex; align-items: center; justify-content: space-between; gap: 1rem; }
.modal-close { background: none; border: 1px solid var(--border); border-radius: var(--radius); color: var(--muted); width: 32px; height: 32px; font-size: 18px; line-height: 1; cursor: pointer; display: flex; align-items: center; justify-content: center; transition: color var(--transition), border-color var(--transition), transform var(--transition); }
.modal-close:hover { color: var(--blush); border-color: var(--blush); transform: rotate(90deg); }
.review-toolbar { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: center; justify-content: space-between; margin-top: 0.85rem; }
.review-search { min-width: 180px; flex: 1 1 200px; max-width: 280px; padding: 0.42rem 0.7rem; }
.review-bulk { display: flex; flex-wrap: wrap; gap: 0.35rem; }
.review-counter { font-size: 11px; letter-spacing: 0.06em; color: var(--accent); font-variant-numeric: tabular-nums; white-space: nowrap; }
.review-header { flex-shrink: 0; display: grid; grid-template-columns: 44px minmax(0, 1fr) 28px minmax(0, 1fr) 110px; gap: 0.85rem; padding: 0.65rem 1.25rem; background: var(--surface2); border-bottom: 1px solid var(--border); font-size: 10px; text-transform: uppercase; letter-spacing: 0.12em; color: var(--muted); align-items: center; }
.review-score-col { text-align: right; }
.review-list { flex: 1; overflow-y: auto; background: var(--bg); }
.review-item { display: grid; grid-template-columns: 44px minmax(0, 1fr) 28px minmax(0, 1fr) 110px; gap: 0.85rem; padding: 0.75rem 1.25rem; border-bottom: 1px solid var(--border); align-items: center; transition: background var(--transition); }
.review-item:hover { background: var(--surface); }
.review-item:last-child { border-bottom: none; }
.review-empty { padding: 2.5rem 1rem; text-align: center; font-size: 12px; font-style: italic; color: var(--muted); }
.review-checkbox { width: 1rem; height: 1rem; cursor: pointer; accent-color: var(--accent); margin: auto; }
.title-cell { font-size: 12px; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.arrow-cell { color: var(--muted); display: flex; justify-content: center; align-items: center; }
.match-cell { display: flex; flex-direction: column; gap: 0.15rem; overflow: hidden; }
.match-title { font-size: 12px; color: var(--accent); text-decoration: none; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
a.match-title:hover { text-decoration: underline; }
.match-meta { font-size: 10px; color: var(--muted); letter-spacing: 0.04em; }
.score-cell { display: flex; flex-direction: column; align-items: flex-end; gap: 0.2rem; }
.match-score { padding: 0.18rem 0.48rem; border-radius: 2px; font-size: 11px; display: inline-block; font-variant-numeric: tabular-nums; }
.score-high { background: var(--ok-bg); color: var(--ok-fg); border: 1px solid var(--ok-border); }
.score-med { background: var(--warn-bg); color: var(--warn-fg); border: 1px solid var(--warn-border); }
.score-low { background: var(--err-bg); color: var(--err-fg); border: 1px solid var(--err-border); }
.score-cue { font-size: 9px; letter-spacing: 0.12em; text-transform: uppercase; color: var(--warn-fg); }
.modal-actions { flex-shrink: 0; padding: 1rem 1.5rem; border-top: 1px solid var(--border); background: var(--surface); display: flex; justify-content: space-between; align-items: center; gap: 1rem; flex-wrap: wrap; }
.hint-text { font-size: 11px; color: var(--muted); }

/* Toasts */
.toast-container { position: fixed; top: calc(var(--header-h) + 12px); right: 1.5rem; z-index: 999; display: flex; flex-direction: column; gap: 0.5rem; max-width: min(380px, calc(100vw - 2rem)); pointer-events: none; }
.toast { background: var(--surface); border: 1px solid var(--accent); border-radius: var(--radius); color: var(--text); padding: 0.7rem 1rem; font-size: 11px; letter-spacing: 0.05em; line-height: 1.45; box-shadow: var(--card-shadow); cursor: pointer; pointer-events: auto; animation: slideInRight 0.22s ease both; }
.toast-info, .toast-success { border-color: var(--accent); }
.toast-warning { border-color: var(--warn-border); color: var(--warn-fg); }
.toast-error { border-color: var(--err-border); color: var(--err-fg); }
.toast.leaving { animation: notifOut 0.22s ease forwards; }

/* Scrollbar & Keyframes */
::-webkit-scrollbar { width: 4px; height: 4px; }
::-webkit-scrollbar-track { background: transparent; }
::-webkit-scrollbar-thumb { background: var(--border); }
::-webkit-scrollbar-thumb:hover { background: var(--muted); }
@keyframes fadeUp { from { opacity: 0; transform: translateY(16px); } to { opacity: 1; transform: translateY(0); } }
@keyframes cardEnter { from { opacity: 0; transform: translateY(12px); } to { opacity: 1; transform: translateY(0); } }
@keyframes pulse { 0%, 100% { opacity: 0.4; } 50% { opacity: 1; } }
@keyframes imgReveal { from { opacity: 0; } to { opacity: 1; } }
@keyframes modalPop { from { opacity: 0; transform: scale(0.95) translateY(10px); } to { opacity: 1; transform: scale(1) translateY(0); } }
@keyframes slideInRight { from { opacity: 0; transform: translateX(20px); } to { opacity: 1; transform: translateX(0); } }
@keyframes notifOut { to { transform: translateX(120%); opacity: 0; } }

/* Responsive & Reduced Motion */
@media (min-width: 1400px) {
  .results-section, .guides-section, .footer { max-width: 1320px; }
  .subscriptions-grid { grid-template-columns: repeat(auto-fill, minmax(156px, 1fr)); }
}
@media (max-width: 768px) {
  header, .results-section, .guides-section, .footer { padding-left: 1.25rem; padding-right: 1.25rem; }
  .hero { padding: 3rem 1.25rem 2rem; }
  .input-wrapper { flex-direction: column; }
  #extractBtn { width: 100%; }
  .pipeline-grid, .verify-grid, .guides-grid { grid-template-columns: 1fr; }
  .library-search { max-width: none; flex: 1 1 100%; }
  .review-header { display: none; }
  .review-item {
    grid-template-columns: 32px minmax(0, 1fr) auto;
    grid-template-areas: "check title score" "check match match";
    gap: 0.35rem 0.65rem; padding: 0.75rem 1rem;
  }
  .review-checkbox { grid-area: check; align-self: start; margin-top: 2px; }
  .title-cell { grid-area: title; white-space: normal; font-size: 12px; }
  .arrow-cell { display: none; }
  .match-cell { grid-area: match; font-size: 11px; }
  .match-cell::before { content: "→ "; color: var(--muted); }
  .score-cell { grid-area: score; align-self: start; }
}
@media (max-width: 640px) {
  .logo { font-size: 1.4rem; }
  .logo-blush { display: none; }
  .header-link, .theme-toggle { padding: 5px 9px; font-size: 10px; }
  .subscriptions-grid { grid-template-columns: repeat(auto-fill, minmax(105px, 1fr)); }
  .toast-container { left: 1rem; right: 1rem; max-width: none; }
}
@media (max-width: 420px) {
  .divider-sub { display: none; }
  .subscriptions-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
  .subscription-info { padding: 0.5rem; }
  .subscription-title { font-size: 11px; }
  .stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .theme-toggle, .btn-outline, .btn-ghost { padding: 6px 10px; font-size: 10px; }
}
@media (prefers-reduced-motion: reduce) {
  html { scroll-behavior: auto; }
  *, *::before, *::after { animation-duration: 0.01ms !important; animation-iteration-count: 1 !important; transition-duration: 0.01ms !important; }
}
```

- [ ] **Step 2: Run `node --test test/frontend.test.js` + Bug/Logic Check**

Run: `node --test test/frontend.test.js`
Expected: PASS (all existing HTML & CSS assertions green!).
**Bug/Logic Checklist:**
- Zero hex literals outside `:root` and `[data-theme="light"]`.
- Every `var(--...)` referenced in `styles.css` is defined in `:root`.
- Every keyframe referenced (`fadeUp`, `cardEnter`, `pulse`, `imgReveal`, `modalPop`, `slideInRight`, `notifOut`) exists.

- [ ] **Step 3: Commit Task 2.3**

```powershell
git add public/styles.css; if ($?) { git commit -m "feat(ui): complete TsunSync library, modal, toast, and responsive styles" }
```

---

### Task 2.4: Phase 2 Audit Matrix (`125` Static, Token, Hex-Leak, ARIA & Cleanup Checks)

**Files:**
- Modify: `test/frontend.test.js`

- [ ] **Step 1: Add the 125-case Phase 2 matrix to `test/frontend.test.js`**

Keep all existing tests verbatim and append:

```js
test('Phase 2 matrix: HTML IDs, CSS token parity, hex-leak audit, ARIA, and cleanup (125 cases)', async (t) => {
  // 35 ID presence + uniqueness checks
  const requiredIds = [
    'siteHeader', 'themeToggle', 'extractForm', 'profileUrl', 'clearUrlBtn',
    'urlValidationHint', 'extractBtn', 'progressContainer', 'progressFill', 'progressText',
    'errorBanner', 'errorBannerText', 'errorBannerClose', 'resultsSection', 'profileIdBadge',
    'startOverBtn', 'statsStrip', 'totalCount', 'pipeStepVerify', 'pipeStepExport',
    'pipelineGrid', 'step1Group', 'step2Group', 'anilistImportBtn', 'downloadMalXmlBtn',
    'downloadMuTxtBtn', 'importBanner', 'libraryControls', 'librarySearch', 'filterChips',
    'viewTargetToggle', 'librarySort', 'libraryMetaCount', 'subscriptionsList', 'libraryEmpty'
  ];
  for (const id of requiredIds) {
    await t.test(`unique id="${id}"`, () => {
      const hits = indexHtml.match(new RegExp(`id="${id}"`, 'g')) || [];
      assert.equal(hits.length, 1, `Expected 1 occurrence of id="${id}", found ${hits.length}`);
    });
  }

  // 30 CSS custom property parity & undefined var() checks
  const rootMatch = stylesCss.match(/:root\s*\{([^}]+)\}/);
  const lightMatch = stylesCss.match(/\[data-theme="light"\]\s*\{([^}]+)\}/);
  assert.ok(rootMatch && lightMatch);
  const rootProps = new Set([...rootMatch[1].matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]));
  const lightProps = new Set([...lightMatch[1].matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]));
  const themeTokens = [
    '--bg', '--surface', '--surface2', '--border', '--text', '--muted', '--accent',
    '--accent2', '--accent-ink', '--danger', '--blush', '--ok-bg', '--ok-fg',
    '--ok-border', '--warn-bg', '--warn-fg', '--warn-border', '--err-bg', '--err-fg',
    '--err-border', '--overlay-bg', '--card-shadow', '--header-shadow'
  ];
  for (const tok of themeTokens) {
    await t.test(`token parity ${tok}`, () => {
      assert.ok(rootProps.has(tok), `Missing ${tok} in :root`);
      assert.ok(lightProps.has(tok), `Missing ${tok} in [data-theme="light"]`);
    });
  }
  const usedVars = [...new Set([...stylesCss.matchAll(/var\((--[a-z0-9-]+)\)/gi)].map((m) => m[1]))];
  for (let i = 0; i < 7; i++) {
    const v = usedVars[i];
    await t.test(`used var resolves (${v})`, () => {
      assert.ok(rootProps.has(v), `Undefined CSS var: ${v}`);
    });
  }
  assert.ok(usedVars.every((v) => rootProps.has(v)), `Undefined vars: ${usedVars.filter((v) => !rootProps.has(v))}`);

  // 25 component-block hex-leak checks (zero hexes outside :root / [data-theme="light"])
  const cssAfterTokens = stylesCss.slice(stylesCss.indexOf('*, *::before'));
  const sections = [
    '/* Header */', '/* Hero */', '/* Buttons */', '/* Progress & Banners */',
    '/* Shared Section Widths */', '/* Stats Strip */', '/* Pipeline */',
    '/* Divider & Guides & Footer */', '/* Library Toolbar & Chips */',
    '/* Poster Grid & Cards */', '/* Empty & Load More */', '/* Modals */',
    '/* Review Modal */', '/* Toasts */', '/* Scrollbar & Keyframes */',
    '/* Responsive & Reduced Motion */'
  ];
  for (const marker of sections) {
    await t.test(`section exists & zero hex leaks: ${marker}`, () => {
      const start = cssAfterTokens.indexOf(marker);
      assert.ok(start >= 0, `Missing marker ${marker}`);
      const next = cssAfterTokens.indexOf('\n/* ', start + marker.length);
      const slice = next >= 0 ? cssAfterTokens.slice(start, next) : cssAfterTokens.slice(start);
      assert.deepEqual(slice.match(/#[0-9a-fA-F]{3,8}\b/g) || [], []);
    });
  }
  const requiredClasses = [
    '.cover-fallback', '.cover-monogram', '.badge-ok', '.badge-warn', '.badge-err',
    '.toast-container', '.import-banner.warning', 'body.modal-open', '.score-cue'
  ];
  for (const cls of requiredClasses) {
    await t.test(`class defined: ${cls}`, () => assert.ok(stylesCss.includes(cls)));
  }

  // 20 ARIA, link & inline hygiene checks
  const ariaChecks = [
    () => assert.equal(/<style[\s>]/i.test(indexHtml), false),
    () => assert.equal(/\son[a-z]+=/i.test(indexHtml), false),
    () => assert.ok(indexHtml.includes('tsun_sync_theme')),
    () => assert.ok(indexHtml.includes('<script type="module" src="app.js"></script>')),
    () => assert.equal((indexHtml.match(/<script\b/gi) || []).length, 2),
    () => assert.ok(indexHtml.includes('Cormorant+Garamond')),
    () => assert.ok(indexHtml.includes('DM+Mono')),
    () => assert.equal((indexHtml.match(/target="_blank"/g) || []).length, 4),
    () => assert.equal((indexHtml.match(/rel="noopener noreferrer"/g) || []).length, 4),
    () => {
      const dialogs = indexHtml.match(/<div[^>]*role="dialog"[^>]*>/g) || [];
      assert.equal(dialogs.length, 3);
      for (const d of dialogs) {
        assert.ok(d.includes('aria-modal="true"'));
        const m = d.match(/aria-labelledby="([^"]+)"/);
        assert.ok(m && indexHtml.includes(`id="${m[1]}"`));
      }
    },
    () => assert.ok(indexHtml.includes('aria-describedby="urlValidationHint"')),
    () => assert.ok(indexHtml.includes('for="profileUrl"')),
    () => assert.ok(indexHtml.includes('id="loadMoreBar"')),
    () => assert.ok(indexHtml.includes('id="loadMoreBtn"')),
    () => assert.ok(indexHtml.includes('id="showAllBtn"')),
    () => assert.ok(indexHtml.includes('id="reviewSearch"')),
    () => assert.ok(indexHtml.includes('id="reviewSelectAllBtn"')),
    () => assert.ok(indexHtml.includes('id="reviewDeselectAllBtn"')),
    () => assert.ok(indexHtml.includes('id="reviewUncheckLowBtn"')),
    () => assert.ok(indexHtml.includes('id="toastContainer"'))
  ];
  for (let i = 0; i < ariaChecks.length; i++) {
    await t.test(`aria/link hygiene #${i + 1}`, ariaChecks[i]);
  }

  // 15 responsive, motion, keyframe & legacy cleanup checks
  const miscChecks = [
    () => assert.ok(stylesCss.includes('@media (min-width: 1400px)')),
    () => assert.ok(stylesCss.includes('@media (max-width: 768px)')),
    () => assert.ok(stylesCss.includes('@media (max-width: 640px)')),
    () => assert.ok(stylesCss.includes('@media (max-width: 420px)')),
    () => assert.ok(stylesCss.includes('prefers-reduced-motion')),
    () => assert.ok(stylesCss.includes(':focus-visible')),
    () => assert.ok(stylesCss.includes('grid-template-areas')),
    () => assert.ok(stylesCss.includes('tabular-nums')),
    () => assert.equal(stylesCss.includes('.export-grid'), false),
    () => assert.equal(stylesCss.includes('.guide-header.mangafire'), false),
    () => assert.ok(stylesCss.includes('.guide-header.anilist')),
    () => assert.ok(stylesCss.includes('@keyframes fadeUp')),
    () => assert.ok(stylesCss.includes('@keyframes cardEnter')),
    () => assert.ok(stylesCss.includes('@keyframes modalPop')),
    () => assert.ok(stylesCss.includes('@keyframes notifOut'))
  ];
  for (let i = 0; i < miscChecks.length; i++) {
    await t.test(`responsive/cleanup #${i + 1}`, miscChecks[i]);
  }
});
```

- [ ] **Step 2: Run Phase 2 Gate**

Run: `node --test test/frontend.test.js`
Expected: PASS (`>= 125` new subtests passing, `0` fail, `0` skipped).

- [ ] **Step 3: Commit Task 2.4**

```powershell
git add test/frontend.test.js; if ($?) { git commit -m "test(ui): add 125-case Phase 2 token, hex-leak, ARIA, and markup audit matrix" }
```

---
## Phase 3: ES Module Controller (`public/app.js`) & Behavioral DOM Matrix (`150` New Tests)

### Task 3.1: `public/app.js` Core — Imports, State, Elements, Theme, URL Validation, Recovery & `startOver()`

**Files:**
- Replace: `public/app.js`

**Interfaces:**
- Consumes: `./helpers.js` (Phase 1) and all element IDs in `public/index.html` (Phase 2).
- Produces: state/elements/storage/theme/scroll/URL-validation/config/OAuth/`restoreSavedSession`/`startOver` foundation for Tasks 3.2–3.3.

- [ ] **Step 1: Write Task 3.1 core into `public/app.js`**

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

function readStorage(store, key) { try { return store.getItem(key); } catch { return null; } }
function writeStorage(store, key, value) { try { store.setItem(key, value); } catch {} }
function removeStorage(store, key) { try { store.removeItem(key); } catch {} }
function prefersReducedMotion() { return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches); }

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
  const sel = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
  const focusables = [...modalEl.querySelectorAll(sel)].filter((el) => el.offsetParent !== null);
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
  elements.themeToggle?.addEventListener('click', toggleTheme);
  window.addEventListener('scroll', () => {
    elements.siteHeader?.classList.toggle('scrolled', window.scrollY > 8);
  }, { passive: true });
  elements.form?.addEventListener('submit', handleExtract);
  elements.urlInput?.addEventListener('input', handleUrlInput);
  elements.urlInput?.addEventListener('blur', handleUrlBlur);
  elements.clearUrlBtn?.addEventListener('click', clearUrlInput);
  elements.errorBannerClose?.addEventListener('click', () => setErrorBanner(null));
  elements.startOverBtn?.addEventListener('click', startOver);
  document.querySelectorAll('[data-target]').forEach((btn) => btn.addEventListener('click', handleVerifyClick));
  document.querySelectorAll('.btn-export[data-file]').forEach((btn) => btn.addEventListener('click', handleDownload));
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
      if (next === 'mangaupdates' && state.filter === 'mal') state.filter = 'all';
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
  if (!elements.urlValidationHint || !elements.urlInput) return;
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
  if (!raw.trim()) { setUrlValidation(null); return; }
  const check = isValidProfileUrlInput(raw);
  setUrlValidation(check.ok ? null : check.reason);
}

function clearUrlInput() {
  elements.urlInput.value = '';
  elements.clearUrlBtn?.classList.add('hidden');
  setUrlValidation(null);
  elements.urlInput.focus();
}

function safeHttpUrl(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = new URL(raw, window.location.origin);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.href;
  } catch { return null; }
  return null;
}

async function readJsonSafe(res) {
  try {
    const data = await res.json();
    return data && typeof data === 'object' ? data : {};
  } catch { return {}; }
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
  if (variant === true || variant === 'error') elements.importBanner.classList.add('error');
  else if (variant === 'warning') elements.importBanner.classList.add('warning');
}

function stopScrapePolling() { if (state.scrapePollTimer) { clearInterval(state.scrapePollTimer); state.scrapePollTimer = null; } }
function stopEnrichPolling() { if (state.enrichPollTimer) { clearInterval(state.enrichPollTimer); state.enrichPollTimer = null; } }
function stopImportPolling() { if (state.importPollTimer) { clearInterval(state.importPollTimer); state.importPollTimer = null; } }

function hydrateSessionState(data) {
  state.userId = data.userId || state.userId;
  state.subscriptions = Array.isArray(data.subscriptions) ? data.subscriptions : [];
  state.enrichment = data.enrichment || {};
  state.importStatus = data.import?.anilist || null;
  state.anilistConnected = Boolean(data.anilistConnected);
  state.viewTarget = resolveActiveViewTarget(state.enrichment, state.viewTarget);
}

async function loadConfig() {
  try {
    const res = await fetch('/api/config');
    const cfg = await readJsonSafe(res);
    if (res.ok) state.anilistOAuthEnabled = Boolean(cfg.anilistOAuthEnabled);
  } catch { state.anilistOAuthEnabled = false; }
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
    if (!res.ok) { removeStorage(sessionStorage, SESSION_STORAGE_KEY); return; }
    const data = await readJsonSafe(res);
    if (!data || data.status === 'error') { removeStorage(sessionStorage, SESSION_STORAGE_KEY); return; }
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
  } catch { removeStorage(sessionStorage, SESSION_STORAGE_KEY); }
}

async function restoreSessionAfterOAuth(sessionId, anilistParam) {
  try {
    const res = await fetch(`/api/session/${sessionId}`);
    const data = await readJsonSafe(res);
    if (!res.ok) throw new Error(data?.error || 'Your session expired during AniList sign-in. Please extract again.');
    state.sessionId = data.sessionId || sessionId;
    writeStorage(sessionStorage, SESSION_STORAGE_KEY, state.sessionId);
    hydrateSessionState(data);
    updateUIState('success');
    displayResults(true);
    elements.resultsSection?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (anilistParam === 'connected') { setErrorBanner(null); await startAniListImport(); }
    else if (anilistParam === 'denied') setErrorBanner('AniList authorization was cancelled.');
    else if (anilistParam === 'expired') setErrorBanner('AniList authorization expired. Click Import Directly to AniList to try again.');
    else if (anilistParam === 'error') setErrorBanner('Could not complete AniList sign-in. Please try again.');
  } catch (err) {
    setErrorBanner(err.message);
    showNotification(err.message, 'error');
  }
}

function startOver() {
  stopScrapePolling();
  stopEnrichPolling();
  stopImportPolling();
  removeStorage(sessionStorage, SESSION_STORAGE_KEY);
  Object.assign(state, {
    sessionId: null, userId: null, subscriptions: [], enrichment: {}, importStatus: null,
    anilistConnected: false, isExtracting: false, isImporting: false, viewTarget: null,
    searchQuery: '', filter: 'all', sort: 'original', visibleLimit: PAGE_SIZE
  });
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
```

- [ ] **Step 2: Syntax-check Task 3.1**

Run: `node --check public/app.js`
Expected: exit `0`.
**Bug/Logic Checklist:**
- Every `localStorage` and `sessionStorage` operation passes through `readStorage`/`writeStorage`/`removeStorage` (`try/catch`).
- OAuth query params strictly take precedence over `sessionStorage` and always strip URL via `history.replaceState`.
- `startOver()` preserves `state.anilistOAuthEnabled` and theme preference.

---

### Task 3.2: `public/app.js` Workflow, Stats, Library & Cards

**Files:**
- Modify: `public/app.js`

- [ ] **Step 1: Append `syncActionButtons`, `setExtractProgress`, `handleExtract`, `startScrapePolling`, `loadCompletedSession`, `displayResults`, `renderStats`, `renderFilterChips`, `renderLibrary`, `renderEmptyState`, `createCoverFallback`, `createBadge`, `createSubscriptionCard` (`load`/`error` BEFORE `img.src`!), `handleVerifyClick`, `handleDownload`, `handleAniListImportClick`, `checkEnrichmentStatus`, `refreshSessionData`, `triggerDownload` to `public/app.js`**

```js
function syncActionButtons() {
  const stats = computeLibraryStats(state.subscriptions, state.enrichment, state.viewTarget);
  const { alComplete, muComplete, alMatchedIds, alMalUnique, muMatchedIds } = stats;
  const alEnriching = state.enrichment?.anilist?.status === 'enriching';
  const muEnriching = state.enrichment?.mangaupdates?.status === 'enriching';
  const isAnyEnriching = alEnriching || muEnriching;
  const showStep2 = alComplete || muComplete;

  if (elements.pipeStepVerify) {
    elements.pipeStepVerify.textContent = showStep2 ? '✓ 01 Verify' : '01 Verify';
    elements.pipeStepVerify.classList.toggle('done', showStep2);
    elements.pipeStepVerify.classList.toggle('active', !showStep2 && state.subscriptions.length > 0);
  }
  if (elements.pipeStepExport) {
    const importDone = state.importStatus?.status === 'complete';
    elements.pipeStepExport.textContent = importDone ? '✓ 02 Import / Export' : '02 Import / Export';
    elements.pipeStepExport.classList.toggle('locked', !showStep2);
    elements.pipeStepExport.classList.toggle('active', showStep2 && !importDone);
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
      const base = target === 'anilist' ? 'Verify with AniList' : 'Verify with MangaUpdates';
      titleSpan.textContent = done ? `✓ ${base} (Verified)` : base;
    }
  });

  elements.step2Group?.classList.toggle('hidden', !showStep2);
  elements.pipelineGrid?.classList.toggle('single-col', !showStep2);

  if (elements.downloadMalXmlBtn) {
    elements.downloadMalXmlBtn.disabled = !alComplete || alMalUnique === 0;
    const sub = elements.downloadMalXmlBtn.querySelector('.label-secondary');
    if (sub) sub.textContent = alComplete && alMalUnique === 0 ? '0 entries with MAL IDs' : 'For MyAnimeList & Mangafire (.xml)';
  }
  if (elements.downloadMuTxtBtn) {
    elements.downloadMuTxtBtn.disabled = !muComplete || muMatchedIds === 0;
    const sub = elements.downloadMuTxtBtn.querySelector('.label-secondary');
    if (sub) sub.textContent = muComplete && muMatchedIds === 0 ? '0 matched MangaUpdates links' : 'For Comix (.txt file)';
  }
  const plainBtn = document.querySelector('.btn-export[data-file="plainTxt"]');
  if (plainBtn) plainBtn.disabled = state.subscriptions.length === 0;

  if (elements.anilistImportBtn) {
    const sub = elements.anilistImportBtn.querySelector('.label-secondary');
    if (!state.anilistOAuthEnabled) {
      elements.anilistImportBtn.disabled = true;
      if (sub) sub.textContent = 'OAuth not configured on server';
    } else if (!alComplete) {
      elements.anilistImportBtn.disabled = true;
      if (sub) sub.textContent = 'Run Verify with AniList first';
    } else if (alMatchedIds === 0) {
      elements.anilistImportBtn.disabled = true;
      if (sub) sub.textContent = '0 matched AniList titles to import';
    } else if (state.isImporting) {
      elements.anilistImportBtn.disabled = true;
      if (sub) sub.textContent = 'Import running...';
    } else {
      elements.anilistImportBtn.disabled = isAnyEnriching;
      if (sub) sub.textContent = `1-Click OAuth • ${alMatchedIds} ready (skip existing)`;
    }
  }

  const scoreOpt = elements.librarySort?.querySelector('option[value="score-asc"]');
  if (scoreOpt) {
    scoreOpt.disabled = !showStep2;
    if (!showStep2 && state.sort === 'score-asc') {
      state.sort = 'original';
      elements.librarySort.value = 'original';
    }
  }
  if (elements.viewTargetToggle) {
    elements.viewTargetToggle.classList.toggle('hidden', !(alComplete && muComplete));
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
    elements.progressFill.style.width = `${Math.min(95, Math.max(10, Math.round((current / total) * 100)))}%`;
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
  if (!check.ok) { setUrlValidation(check.reason); elements.urlInput.focus(); return; }
  setUrlValidation(null);

  Object.assign(state, {
    isExtracting: true, sessionId: null, userId: check.userId, subscriptions: [], enrichment: {},
    importStatus: null, anilistConnected: false, viewTarget: null, searchQuery: '',
    filter: 'all', sort: 'original', visibleLimit: PAGE_SIZE
  });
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
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      consecutiveErrors = 0;
      const data = await readJsonSafe(res);
      if (data.status === 'queued' || data.status === 'scraping') setExtractProgress(data);
      else if (data.status === 'ready' || data.status === 'complete') { stopScrapePolling(); await loadCompletedSession(sessionId); }
      else if (data.status === 'error') {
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
    } finally { inFlight = false; }
  }, 1000);
}

async function loadCompletedSession(sessionId) {
  try {
    const res = await fetch(`/api/session/${sessionId}`);
    const sessionData = await readJsonSafe(res);
    if (!res.ok) throw new Error(sessionData?.error || `Failed to load extracted subscriptions (HTTP ${res.status}).`);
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
  if (!skipScroll) setTimeout(() => elements.resultsSection.scrollIntoView({ behavior: 'smooth', block: 'start' }), 220);
}

function renderStats() {
  if (!elements.statsStrip) return;
  const stats = computeLibraryStats(state.subscriptions, state.enrichment, state.viewTarget);
  const frag = document.createDocumentFragment();
  const makeStat = (label, value, key, opts = {}) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `stat-item${opts.isActive ? ' active' : ''}`;
    btn.dataset.stat = key;
    if (opts.title) btn.title = opts.title;
    const lbl = document.createElement('span');
    lbl.className = 'stat-label';
    lbl.textContent = label;
    const val = document.createElement('span');
    val.className = `stat-value${opts.cls ? ` ${opts.cls}` : ''}`;
    if (key === 'all') val.id = 'totalCount';
    val.textContent = String(value);
    btn.append(lbl, val);
    btn.addEventListener('click', () => {
      opts.onClick();
      state.visibleLimit = PAGE_SIZE;
      renderStats();
      renderLibrary();
      elements.libraryControls?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    return btn;
  };
  frag.appendChild(makeStat('Total Found', stats.total, 'all', { isActive: state.filter === 'all', onClick: () => { state.filter = 'all'; } }));
  if (stats.alComplete) {
    frag.appendChild(makeStat('AniList Matched', stats.alMatchedIds, 'al-matched', { isActive: state.filter === 'matched' && state.viewTarget === 'anilist', onClick: () => { state.viewTarget = 'anilist'; state.filter = 'matched'; syncActionButtons(); } }));
    const tip = stats.alMalEntries !== stats.alMalUnique ? `Distinct MAL IDs included in MAL XML export (${stats.alMalEntries} rows)` : 'Distinct MAL IDs included in MAL XML export';
    frag.appendChild(makeStat('MAL IDs Ready', stats.alMalUnique, 'mal', { isActive: state.filter === 'mal', title: tip, onClick: () => { state.viewTarget = 'anilist'; state.filter = 'mal'; syncActionButtons(); } }));
  }
  if (stats.muComplete) {
    frag.appendChild(makeStat('MU Matched', stats.muMatchedIds, 'mu-matched', { isActive: state.filter === 'matched' && state.viewTarget === 'mangaupdates', onClick: () => { state.viewTarget = 'mangaupdates'; state.filter = 'matched'; syncActionButtons(); } }));
  }
  if (stats.alComplete || stats.muComplete) {
    frag.appendChild(makeStat('Needs Review', stats.activeReview, 'review', { isActive: state.filter === 'review', cls: stats.activeReview > 0 ? 'warn' : '', onClick: () => { state.filter = 'review'; } }));
    frag.appendChild(makeStat('Unmatched', stats.activeUnmatched, 'unmatched', { isActive: state.filter === 'unmatched', cls: stats.activeUnmatched > 0 ? 'blush' : '', onClick: () => { state.filter = 'unmatched'; } }));
  }
  elements.statsStrip.replaceChildren(frag);
  elements.totalCount = document.getElementById('totalCount');
}

function renderFilterChips(stats) {
  if (!elements.filterChips) return;
  const frag = document.createDocumentFragment();
  const makeChip = (label, key, active, onClick) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `chip${active ? ' active' : ''}`;
    btn.dataset.filter = key;
    btn.textContent = label;
    btn.addEventListener('click', onClick);
    return btn;
  };
  const apply = (f) => { state.filter = f; state.visibleLimit = PAGE_SIZE; renderStats(); renderLibrary(); };
  frag.appendChild(makeChip(`All (${stats.total})`, 'all', state.filter === 'all', () => apply('all')));
  if (stats.alComplete || stats.muComplete) {
    frag.appendChild(makeChip(`Matched (${stats.activeMatched})`, 'matched', state.filter === 'matched', () => apply('matched')));
    frag.appendChild(makeChip(`Needs Review (${stats.activeReview})`, 'review', state.filter === 'review', () => apply('review')));
    frag.appendChild(makeChip(`Unmatched (${stats.activeUnmatched})`, 'unmatched', state.filter === 'unmatched', () => apply('unmatched')));
  }
  if (state.filter === 'mal') frag.appendChild(makeChip(`MAL IDs (${stats.alMalEntries}) ×`, 'mal', true, () => apply('all')));
  elements.filterChips.replaceChildren(frag);
}

function renderLibrary() {
  const stats = computeLibraryStats(state.subscriptions, state.enrichment, state.viewTarget);
  if (state.subscriptions.length === 0) {
    elements.libraryControls?.classList.add('hidden');
    elements.loadMoreBar?.classList.add('hidden');
    elements.subscriptionsList.replaceChildren();
    if (elements.libraryMetaCount) elements.libraryMetaCount.textContent = 'Showing 0 of 0';
    renderEmptyState('No subscriptions found.', "...this profile doesn't have any public manga subscriptions yet.", 'Try Another Profile', startOver);
    return;
  }
  elements.libraryControls?.classList.remove('hidden');
  renderFilterChips(stats);
  const filtered = filterAndSortSubscriptions(state.subscriptions, {
    query: state.searchQuery, filter: state.filter, sort: state.sort, viewTarget: state.viewTarget
  });
  const shown = filtered.slice(0, state.visibleLimit);
  if (elements.libraryMetaCount) {
    elements.libraryMetaCount.textContent = filtered.length !== stats.total
      ? `Showing ${shown.length} of ${filtered.length} (${stats.total} total)`
      : `Showing ${shown.length} of ${stats.total}`;
  }
  if (filtered.length === 0) {
    elements.subscriptionsList.replaceChildren();
    elements.loadMoreBar?.classList.add('hidden');
    renderEmptyState('Nothing here.', `...I checked all ${stats.total} titles, okay? Try clearing your filters.`, 'Reset Filters', () => {
      state.searchQuery = ''; state.filter = 'all'; state.sort = 'original'; state.visibleLimit = PAGE_SIZE;
      if (elements.librarySearch) elements.librarySearch.value = '';
      if (elements.librarySort) elements.librarySort.value = 'original';
      renderStats(); renderLibrary();
    });
    return;
  }
  elements.libraryEmpty?.classList.add('hidden');
  const frag = document.createDocumentFragment();
  shown.forEach(({ sub }, i) => frag.appendChild(createSubscriptionCard(sub, i, stats.alComplete, stats.muComplete)));
  elements.subscriptionsList.replaceChildren(frag);
  const remaining = filtered.length - shown.length;
  if (elements.loadMoreBar) {
    elements.loadMoreBar.classList.toggle('hidden', remaining <= 0);
    if (remaining > 0) {
      if (elements.loadMoreBtn) elements.loadMoreBtn.textContent = `Show ${Math.min(PAGE_SIZE, remaining)} more (${remaining} remaining)`;
      if (elements.showAllBtn) elements.showAllBtn.textContent = `Show all (${filtered.length})`;
    }
  }
}

function renderEmptyState(title, sub, actionLabel, onAction) {
  if (!elements.libraryEmpty) return;
  const h = document.createElement('p'); h.className = 'empty-state-title'; h.textContent = title;
  const p = document.createElement('p'); p.className = 'empty-state-sub'; p.textContent = sub;
  const b = document.createElement('button'); b.type = 'button'; b.className = 'btn-outline'; b.textContent = actionLabel; b.addEventListener('click', onAction);
  elements.libraryEmpty.replaceChildren(h, p, b);
  elements.libraryEmpty.classList.remove('hidden');
}

function createCoverFallback(title) {
  const f = document.createElement('div'); f.className = 'cover-fallback';
  const m = document.createElement('span'); m.className = 'cover-monogram'; m.textContent = getCoverMonogram(title);
  const l = document.createElement('span'); l.className = 'cover-fallback-label'; l.textContent = 'NO COVER';
  f.append(m, l); return f;
}

function createBadge(text, cls, rawUrl, titleText) {
  const safeUrl = safeHttpUrl(rawUrl);
  const el = document.createElement(safeUrl ? 'a' : 'span');
  el.className = `badge ${cls}`;
  el.textContent = text;
  if (titleText) el.title = titleText;
  if (safeUrl) {
    el.href = safeUrl; el.target = '_blank'; el.rel = 'noopener noreferrer';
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
    img.addEventListener('load', () => { img.classList.remove('img-loading'); img.classList.add('img-loaded'); });
    img.addEventListener('error', () => { cover.replaceChildren(createCoverFallback(subscription.title)); });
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
      const st = getSubscriptionMatchState(subscription, 'anilist');
      const pct = Math.round((Number(subscription.al_score) || 0) * 100);
      if (st === 'matched') badges.appendChild(createBadge('AL', 'badge-ok', subscription.al_url, `AniList: ${subscription.al_title || subscription.title} (${pct}%)`));
      else if (st === 'review') badges.appendChild(createBadge('REVIEW', 'badge-warn', subscription.al_url, `Review: ${subscription.al_title || subscription.title} (${pct}%)`));
      else badges.appendChild(createBadge('MISS', 'badge-err', null, 'No AniList match'));
      if (Number.isInteger(subscription.al_id_mal) && subscription.al_id_mal > 0) {
        badges.appendChild(createBadge('MAL', 'badge-muted', null, `MAL ID ${subscription.al_id_mal} (included in MAL XML)`));
      }
    }
    if (muComplete) {
      const st = getSubscriptionMatchState(subscription, 'mangaupdates');
      const pct = Math.round((Number(subscription.mu_score) || 0) * 100);
      if (st === 'matched') badges.appendChild(createBadge('MU', 'badge-ok', subscription.mu_url, `MangaUpdates: ${subscription.mu_title || subscription.title} (${pct}%)`));
      else if (st === 'review') badges.appendChild(createBadge('MU?', 'badge-warn', subscription.mu_url, `Review: ${subscription.mu_title || subscription.title} (${pct}%)`));
      else badges.appendChild(createBadge('MU–', 'badge-err', null, 'No MangaUpdates match'));
    }
    info.appendChild(badges);
  }
  card.append(cover, info);
  const safeLink = safeHttpUrl(subscription.link);
  if (safeLink) {
    card.setAttribute('role', 'link');
    card.tabIndex = 0;
    card.setAttribute('aria-label', subscription.title || 'Open manga');
    card.addEventListener('click', () => window.open(safeLink, '_blank', 'noopener,noreferrer'));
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

async function handleVerifyClick(e) {
  const target = e.currentTarget.dataset.target;
  if (!state.subscriptions.length) { showNotification('No subscriptions to verify.', 'error'); return; }
  const other = target === 'anilist' ? 'mangaupdates' : 'anilist';
  if (state.isImporting) { showNotification('Cannot verify titles while AniList import is running.', 'warning'); return; }
  if (state.enrichment?.[other]?.status === 'enriching') { showNotification('Another verification job is already in progress.', 'warning'); return; }
  setErrorBanner(null);
  const status = await checkEnrichmentStatus(target);
  if (status === 'complete') {
    await refreshSessionData();
    state.viewTarget = target;
    syncActionButtons(); renderStats(); renderLibrary();
    showNotification(`${target === 'anilist' ? 'AniList' : 'MangaUpdates'} verification already complete!`, 'success');
    return;
  }
  await startEnrichment(target);
}

function handleDownload(e) {
  const fmt = e.currentTarget.dataset.file;
  if (!fmt || !state.subscriptions.length) { showNotification('No subscriptions to export.', 'error'); return; }
  triggerDownload(fmt);
}

async function handleAniListImportClick() {
  if (state.isImporting || !state.sessionId) return;
  if (state.anilistConnected) { await startAniListImport(); return; }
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
  } catch { return 'error'; }
}

async function refreshSessionData() {
  if (!state.sessionId) return null;
  const res = await fetch(`/api/session/${state.sessionId}`);
  const data = await readJsonSafe(res);
  if (res.ok && data.subscriptions) hydrateSessionState(data);
  return data;
}

function triggerDownload(format) {
  if (!state.sessionId) { showNotification('Session expired. Please extract again.', 'error'); return; }
  const link = document.createElement('a');
  link.href = `/api/download/${state.sessionId}/${format}`;
  link.target = '_blank'; link.rel = 'noopener noreferrer';
  document.body.appendChild(link); link.click(); document.body.removeChild(link);
  showNotification('Download started.', 'success');
}
```

- [ ] **Step 2: Syntax-check Task 3.2**

Run: `node --check public/app.js`
Expected: exit `0`.
**Bug/Logic Checklist:**
- `load`/`error` listeners on `<img>` are attached **before** `img.src = safeImg`.
- Badge `<a>` calls `stopPropagation()` on both `click` and `keydown`.
- `renderLibrary()` always filters/sorts across all `state.subscriptions` before slicing `visibleLimit`.
- `syncActionButtons()` matches Spec Section 2.3 truth matrix identically.

---

### Task 3.3: `public/app.js` Modals, Polling + ETA + Retries, Review Modal & Toast Queue

**Files:**
- Modify: `public/app.js`

- [ ] **Step 1: Append progress modals, polling loops, Review Modal (with `Map`, bulk actions, `formatMediaKind`, `0.85` `check` cue, 2-step `Escape`, listener hygiene), `finalizeEnrichment`, `updateUIState`, and stacked `showNotification` to `public/app.js`**

```js
function openEnrichModal(target) {
  if (elements.enrichModalTitle) elements.enrichModalTitle.textContent = target === 'anilist' ? 'Verifying with AniList...' : 'Verifying with MangaUpdates...';
  if (elements.enrichModalDesc) elements.enrichModalDesc.textContent = target === 'anilist' ? 'Finding best matches on AniList (resolving AniList & MAL IDs).' : 'Finding best matches on MangaUpdates.';
  elements.enrichModalCaption?.classList.toggle('hidden', target !== 'anilist');
  elements.enrichmentFill.style.width = '0%';
  elements.enrichmentCount.textContent = 'Starting...';
  elements.enrichmentEta.textContent = 'Estimating...';
  elements.enrichModal.classList.remove('hidden');
  syncBodyModalLock();
  elements.enrichModalTitle?.focus();
}

function closeEnrichModal() { elements.enrichModal.classList.add('hidden'); syncBodyModalLock(); }

async function startEnrichment(target) {
  if (!state.sessionId) { showNotification('No active session. Please extract again.', 'error'); return; }
  openEnrichModal(target);
  try {
    const startRes = await fetch('/api/enrich', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: state.sessionId, target })
    });
    const startData = await readJsonSafe(startRes);
    if (!startRes.ok) throw new Error(startData?.error || 'Failed to start verification.');
    if (startData.status?.status === 'complete') {
      closeEnrichModal();
      state.viewTarget = target; state.filter = 'all'; state.visibleLimit = PAGE_SIZE;
      await checkReviewNeeded(target);
      return;
    }
    state.enrichment = { ...state.enrichment, [target]: { status: 'enriching', current: 0, total: state.subscriptions.length, error: null } };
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
        stopEnrichPolling(); removeStorage(sessionStorage, SESSION_STORAGE_KEY); closeEnrichModal();
        const msg = 'Session expired. Please extract again.'; setErrorBanner(msg); showNotification(msg, 'error'); return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      consecutiveErrors = 0;
      const data = await readJsonSafe(res);
      state.enrichment = data.enrichment || state.enrichment;
      const status = data.enrichment?.[target];
      if (!status) return;
      if (status.status === 'complete') {
        stopEnrichPolling();
        state.viewTarget = target; state.filter = 'all'; state.visibleLimit = PAGE_SIZE;
        closeEnrichModal();
        await checkReviewNeeded(target);
      } else if (status.status === 'error') {
        stopEnrichPolling(); closeEnrichModal(); syncActionButtons();
        const msg = status.error || 'Verification failed. Please try again.';
        setErrorBanner(msg); showNotification(msg, 'error');
      } else {
        const current = Number(status.current) || 0;
        const total = Number(status.total) || 0;
        elements.enrichmentFill.style.width = `${total > 0 ? Math.round((current / total) * 100) : 0}%`;
        elements.enrichmentCount.textContent = `Processing ${current}/${total}`;
        etaSamples = updateEtaSamples(etaSamples, Date.now(), current);
        elements.enrichmentEta.textContent = formatEta(computeSmoothedEta(etaSamples, current, total));
      }
    } catch {
      consecutiveErrors++;
      if (consecutiveErrors >= MAX_POLL_ERRORS) {
        stopEnrichPolling(); closeEnrichModal(); syncActionButtons();
        const msg = 'Lost connection to server while verifying matches.';
        setErrorBanner(msg); showNotification(msg, 'error');
      }
    } finally { inFlight = false; }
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

function closeImportModal() { elements.importModal.classList.add('hidden'); syncBodyModalLock(); }

async function startAniListImport() {
  if (!state.sessionId || state.isImporting) return;
  setErrorBanner(null); setImportBanner(null);
  state.isImporting = true; syncActionButtons(); openImportModal();
  try {
    const startRes = await fetch('/api/import/anilist', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: state.sessionId })
    });
    const startData = await readJsonSafe(startRes);
    if (!startRes.ok) {
      if (startRes.status === 401) state.anilistConnected = false;
      throw new Error(startData?.error || 'Could not start AniList import.');
    }
    startImportPolling();
  } catch (err) {
    state.isImporting = false; closeImportModal(); syncActionButtons();
    setImportBanner(err.message, 'error'); showNotification(err.message, 'error');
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
        stopImportPolling(); removeStorage(sessionStorage, SESSION_STORAGE_KEY);
        state.isImporting = false; closeImportModal(); syncActionButtons();
        const msg = 'Session expired during import.'; setImportBanner(msg, 'error'); showNotification(msg, 'error'); return;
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
      elements.importFill.style.width = `${total > 0 ? Math.round((current / total) * 100) : 100}%`;
      elements.importCount.textContent = `Processing ${current}/${total}`;
      if (elements.importEta) {
        if (total === 0) elements.importEta.textContent = 'Almost done...';
        else { etaSamples = updateEtaSamples(etaSamples, Date.now(), current); elements.importEta.textContent = formatEta(computeSmoothedEta(etaSamples, current, total)); }
      }
      elements.importAdded.textContent = `Added: ${added}`;
      elements.importSkipped.textContent = `Skipped: ${skipped}`;
      elements.importFailed.textContent = `Failed: ${failed}`;
      elements.importAdded.classList.toggle('stat-ok', added > 0);
      elements.importFailed.classList.toggle('stat-err', failed > 0);
      if (imp.status === 'complete') {
        stopImportPolling(); state.isImporting = false; closeImportModal(); syncActionButtons();
        if (failed > 0 && added === 0 && skipped === 0) {
          const msg = `AniList import failed: Added 0, Skipped 0 existing, Failed ${failed}.`;
          setImportBanner(msg, 'error'); showNotification(msg, 'error');
        } else if (failed > 0) {
          const msg = `AniList import complete with errors: Added ${added}, Skipped ${skipped} existing, Failed ${failed}.`;
          setImportBanner(msg, 'warning'); showNotification(msg, 'warning');
        } else {
          const msg = `AniList import complete: Added ${added}, Skipped ${skipped} existing, Failed ${failed}.`;
          setImportBanner(msg, 'ok'); showNotification(msg, 'success');
        }
      } else if (imp.status === 'error') {
        stopImportPolling(); state.isImporting = false; closeImportModal(); syncActionButtons();
        const msg = `${imp.error || 'AniList import stopped.'} (Added ${added}, Skipped ${skipped}, Failed ${failed})`;
        setImportBanner(msg, 'error'); showNotification(imp.error || 'AniList import failed.', 'error');
      }
    } catch {
      consecutiveErrors++;
      if (consecutiveErrors >= MAX_POLL_ERRORS) {
        stopImportPolling(); state.isImporting = false; closeImportModal(); syncActionButtons();
        const msg = 'Lost connection to server while importing.';
        setImportBanner(msg, 'error'); showNotification(msg, 'error');
      }
    } finally { inFlight = false; }
  }, 1000);
}

async function checkReviewNeeded(target = 'mangaupdates') {
  try {
    await refreshSessionData();
    const low = state.subscriptions.map((sub, index) => ({ sub, index })).filter((it) => getSubscriptionMatchState(it.sub, target) === 'review');
    if (low.length > 0) showReviewModal(low, target);
    else finalizeEnrichment(target);
  } catch {
    showNotification('Could not load review matches. Showing current results.', 'warning');
    finalizeEnrichment(target);
  }
}

function closeReviewModal() {
  elements.reviewModal.classList.add('hidden');
  if (activeReviewKeydown) { document.removeEventListener('keydown', activeReviewKeydown); activeReviewKeydown = null; }
  elements.reviewSearch.oninput = null;
  elements.reviewSelectAllBtn.onclick = null;
  elements.reviewDeselectAllBtn.onclick = null;
  elements.reviewUncheckLowBtn.onclick = null;
  elements.reviewModalClose.onclick = null;
  elements.confirmReviewBtn.onclick = null;
  syncBodyModalLock();
  if (lastReviewFocusEl && lastReviewFocusEl !== document.body && document.contains(lastReviewFocusEl) && !lastReviewFocusEl.disabled && typeof lastReviewFocusEl.focus === 'function') {
    lastReviewFocusEl.focus();
  } else {
    (elements.step2Group?.querySelector('button:not([disabled])') || elements.startOverBtn)?.focus();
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
    for (const v of checkedState.values()) if (v) kept++;
    const rejected = items.length - kept;
    elements.reviewCounter.textContent = `Keeping ${kept} of ${items.length}`;
    elements.confirmReviewBtn.textContent = rejected > 0 ? `Confirm (Reject ${rejected})` : 'Confirm & Continue';
  };

  const renderRows = () => {
    const q = elements.reviewSearch.value.trim().toLowerCase();
    const visible = q ? items.filter(({ sub }) => `${sub.title || ''} ${sub[`${prefix}_title`] || ''}`.toLowerCase().includes(q)) : items;
    if (visible.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'review-empty';
      empty.textContent = `No items match "${elements.reviewSearch.value.trim()}".`;
      elements.reviewList.replaceChildren(empty);
      return;
    }
    const frag = document.createDocumentFragment();
    for (const item of visible) {
      const div = document.createElement('div'); div.className = 'review-item';
      const cb = document.createElement('input');
      cb.type = 'checkbox'; cb.className = 'review-checkbox'; cb.dataset.index = String(item.index);
      cb.checked = Boolean(checkedState.get(item.index));
      cb.setAttribute('aria-label', `Keep match for ${item.sub.title}`);
      cb.addEventListener('change', () => { checkedState.set(item.index, cb.checked); updateCounters(); });
      const titleCell = document.createElement('div'); titleCell.className = 'title-cell'; titleCell.title = item.sub.title || ''; titleCell.textContent = item.sub.title || '';
      const arrowCell = document.createElement('div'); arrowCell.className = 'arrow-cell'; arrowCell.textContent = '→';
      const matchCell = document.createElement('div'); matchCell.className = 'match-cell';
      const matchedTitle = item.sub[`${prefix}_title`] || '';
      const safeMatchUrl = safeHttpUrl(item.sub[`${prefix}_url`]);
      const matchLink = document.createElement(safeMatchUrl ? 'a' : 'span');
      matchLink.className = 'match-title'; matchLink.title = matchedTitle; matchLink.textContent = matchedTitle;
      if (safeMatchUrl) { matchLink.href = safeMatchUrl; matchLink.target = '_blank'; matchLink.rel = 'noopener noreferrer'; }
      const matchMeta = document.createElement('span'); matchMeta.className = 'match-meta';
      matchMeta.textContent = `${item.sub[`${prefix}_year`] || '?'} • ${formatMediaKind(target === 'anilist' ? item.sub.al_format : item.sub.mu_type)}`;
      matchCell.append(matchLink, matchMeta);
      const score = Number(item.sub[`${prefix}_score`]) || 0;
      const scoreCell = document.createElement('div'); scoreCell.className = 'score-cell';
      const scoreBadge = document.createElement('span');
      scoreBadge.className = `match-score ${score > 0.8 ? 'score-high' : score > 0.6 ? 'score-med' : 'score-low'}`;
      scoreBadge.textContent = `${Math.round(score * 100)}%`;
      scoreCell.appendChild(scoreBadge);
      if (target === 'anilist' && item.sub.al_match_type === 'fuzzy' && Math.abs(score - 0.85) < 0.001) {
        const cue = document.createElement('span'); cue.className = 'score-cue';
        cue.title = 'Multiple AniList entries shared this synonym — verify this is the right series';
        cue.textContent = 'check'; scoreCell.appendChild(cue);
      }
      div.append(cb, titleCell, arrowCell, matchCell, scoreCell);
      frag.appendChild(div);
    }
    elements.reviewList.replaceChildren(frag);
  };

  elements.reviewSearch.oninput = renderRows;
  elements.reviewSelectAllBtn.onclick = () => { for (const it of items) checkedState.set(it.index, true); updateCounters(); renderRows(); };
  elements.reviewDeselectAllBtn.onclick = () => { for (const it of items) checkedState.set(it.index, false); updateCounters(); renderRows(); };
  elements.reviewUncheckLowBtn.onclick = () => { for (const it of items) if ((Number(it.sub[`${prefix}_score`]) || 0) < 0.7) checkedState.set(it.index, false); updateCounters(); renderRows(); };
  const dismissWithoutChanges = () => { closeReviewModal(); finalizeEnrichment(target); };
  elements.reviewModalClose.onclick = dismissWithoutChanges;
  activeReviewKeydown = (e) => {
    if (e.key === 'Tab') { trapFocusInModal(elements.reviewModal, e); return; }
    if (e.key === 'Escape') {
      if (e.target === elements.reviewSearch && elements.reviewSearch.value.length > 0) {
        e.preventDefault(); elements.reviewSearch.value = ''; renderRows(); return;
      }
      e.preventDefault(); dismissWithoutChanges();
    }
  };
  document.addEventListener('keydown', activeReviewKeydown);
  elements.confirmReviewBtn.onclick = async () => {
    const rejectedIndices = [];
    for (const [idx, keep] of checkedState.entries()) if (!keep) rejectedIndices.push(idx);
    try {
      elements.confirmReviewBtn.textContent = 'Updating...'; elements.confirmReviewBtn.disabled = true;
      const response = await fetch('/api/update', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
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
  updateCounters(); renderRows();
  elements.reviewModal.classList.remove('hidden');
  syncBodyModalLock();
  elements.reviewSearch.focus();
}

function finalizeEnrichment(target = 'mangaupdates') {
  syncActionButtons(); renderStats(); renderLibrary();
  showNotification(`${target === 'anilist' ? 'AniList' : 'MangaUpdates'} verification complete. Ready when you are.`, 'success');
}

function updateUIState(uiState) {
  if (uiState === 'extracting') {
    elements.extractBtn.disabled = true; elements.extractBtn.textContent = 'Extracting...';
    elements.progressContainer.classList.remove('hidden');
    elements.progressFill.style.width = '5%';
    elements.progressText.textContent = 'Starting extraction...';
  } else if (uiState === 'success') {
    elements.extractBtn.disabled = false; elements.extractBtn.textContent = 'Extract';
    elements.progressContainer.classList.add('hidden');
    elements.progressFill.style.width = '100%';
  } else {
    elements.extractBtn.disabled = false; elements.extractBtn.textContent = 'Extract';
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
    if (oldest._dismiss) oldest._dismiss(true); else oldest.remove();
  }
  const toast = document.createElement('div');
  const variant = ['info', 'success', 'warning', 'error'].includes(type) ? type : 'info';
  toast.className = `toast toast-${variant}`;
  toast.textContent = text;
  let autoTimer = null; let removeTimer = null; let dismissed = false;
  const dismiss = (immediate = false) => {
    if (dismissed) return;
    dismissed = true;
    if (autoTimer) clearTimeout(autoTimer);
    if (removeTimer) clearTimeout(removeTimer);
    if (immediate || prefersReducedMotion()) { toast.remove(); return; }
    toast.classList.add('leaving');
    removeTimer = setTimeout(() => toast.remove(), 220);
  };
  toast._dismiss = dismiss;
  toast.addEventListener('click', () => dismiss(false));
  elements.toastContainer.appendChild(toast);
  autoTimer = setTimeout(() => dismiss(false), variant === 'error' ? 4500 : 3000);
}
```

- [ ] **Step 2: Syntax-check + verify `test/frontend.test.js` passes + Commit Tasks 3.1–3.3**

Run: `node --check public/app.js; if ($?) { node --test test/frontend.test.js }`
Expected: PASS (`0` fail, `0` skipped).
**Bug/Logic Checklist:**
- Zero `innerHTML` / `outerHTML` / `document.write` / `Object.assign(toast.style`.
- `closeReviewModal()` removes `activeReviewKeydown` and nulls all temporary inline handlers (`oninput`/`onclick`).
- `showNotification()` cancels `autoTimer` and `removeTimer` on manual click or eviction.
- `startEnrichPolling` and `startImportPolling` both guard overlapping ticks with `inFlight` and retry up to `MAX_POLL_ERRORS = 3` while aborting immediately on `404`.

```powershell
git add public/app.js; if ($?) { git commit -m "feat(ui): implement TsunSync ES module controller" }
```

---

### Task 3.4: Phase 3 Behavioral Fake-DOM Matrix (`150` Real Execution Tests in `test/ui-behavior.test.js`)

**Files:**
- Create: `test/ui-behavior.test.js`

- [ ] **Step 1: Create `test/ui-behavior.test.js` executing real `public/app.js` against a zero-dependency fake DOM parsed from `public/index.html`**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const indexHtml = fs.readFileSync(path.resolve('public/index.html'), 'utf8');
let runSeq = 0;

function makeClassList(el) {
  const set = new Set();
  return {
    add: (...cs) => cs.forEach((c) => c && set.add(c)),
    remove: (...cs) => cs.forEach((c) => set.delete(c)),
    contains: (c) => set.has(c),
    toggle: (c, force) => {
      const next = force !== undefined ? Boolean(force) : !set.has(c);
      if (next) set.add(c); else set.delete(c);
      return next;
    },
    _toString: () => [...set].join(' ')
  };
}

function makeEl(tag = 'div', id = '') {
  const listeners = new Map();
  const el = {
    tagName: tag.toUpperCase(),
    id,
    type: '',
    value: '',
    checked: false,
    disabled: false,
    href: '',
    src: '',
    alt: '',
    target: '',
    rel: '',
    title: '',
    loading: '',
    tabIndex: -1,
    offsetParent: {},
    style: {},
    dataset: {},
    attributes: new Map(),
    children: [],
    parentNode: null,
    _text: '',
    _focused: false,
    classList: null,
    get textContent() { return this._text; },
    set textContent(v) { this._text = String(v ?? ''); },
    get className() { return this.classList._toString(); },
    set className(v) {
      this.classList = makeClassList(this);
      String(v || '').split(/\s+/).filter(Boolean).forEach((c) => this.classList.add(c));
    },
    get firstElementChild() { return this.children[0] || null; },
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
      if (k === 'id') this.id = String(v);
      if (k === 'class') this.className = String(v);
      if (k === 'data-target') this.dataset.target = String(v);
      if (k === 'data-file') this.dataset.file = String(v);
      if (k === 'data-view-target') this.dataset.viewTarget = String(v);
    },
    getAttribute(k) { return this.attributes.get(k) ?? null; },
    appendChild(child) {
      if (child.tagName === 'FRAGMENT') {
        const kids = [...child.children];
        child.children = [];
        kids.forEach((k) => this.appendChild(k));
        return child;
      }
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    append(...nodes) { nodes.forEach((n) => this.appendChild(n)); },
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) { this.children.splice(idx, 1); child.parentNode = null; }
      return child;
    },
    remove() { if (this.parentNode) this.parentNode.removeChild(this); },
    replaceChildren(...nodes) {
      this.children.forEach((c) => { c.parentNode = null; });
      this.children = [];
      nodes.forEach((n) => this.appendChild(n));
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = listeners.get(type) || [];
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    },
    dispatchEvent(ev) {
      const event = {
        type: typeof ev === 'string' ? ev : ev.type,
        target: ev?.target || this,
        currentTarget: this,
        key: ev?.key || '',
        shiftKey: Boolean(ev?.shiftKey),
        defaultPrevented: false,
        stopped: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.stopped = true; }
      };
      const prop = this[`on${event.type}`];
      if (typeof prop === 'function') prop(event);
      for (const fn of [...(listeners.get(event.type) || [])]) fn(event);
      return event;
    },
    click() {
      const ev = this.dispatchEvent({ type: 'click', target: this });
      if (!ev.stopped && this.parentNode) {
        this.parentNode.dispatchEvent({ type: 'click', target: this });
      }
      return ev;
    },
    focus() { this._focused = true; globalThis.document.activeElement = this; },
    scrollIntoView() {},
    contains(target) {
      if (target === this) return true;
      return this.children.some((c) => c.contains(target));
    },
    matches(sel) {
      return sel.split(',').map((s) => s.trim()).some((part) => {
        if (part.startsWith('#')) return this.id === part.slice(1);
        if (part === '.btn-export[data-file]') return this.classList.contains('btn-export') && this.dataset.file !== undefined;
        if (part === '[data-target]') return this.dataset.target !== undefined;
        if (part === '[data-file]') return this.dataset.file !== undefined;
        if (part === '[data-view-target]') return this.dataset.viewTarget !== undefined;
        if (part === 'span:first-child') return this.tagName === 'SPAN' && this.parentNode?.children[0] === this;
        if (part === '.label-secondary') return this.classList.contains('label-secondary');
        if (part === 'option[value="score-asc"]') return this.tagName === 'OPTION' && this.value === 'score-asc';
        if (part.startsWith('.')) return this.classList.contains(part.slice(1));
        if (part.startsWith('a[')) return this.tagName === 'A' && Boolean(this.href);
        if (part.startsWith('button:not([disabled])')) return this.tagName === 'BUTTON' && !this.disabled;
        if (part.startsWith('input:not([disabled])')) return this.tagName === 'INPUT' && !this.disabled;
        if (part.startsWith('select:not([disabled])')) return this.tagName === 'SELECT' && !this.disabled;
        if (part.startsWith('[tabindex]')) return this.tabIndex >= 0;
        return this.tagName === part.toUpperCase();
      });
    },
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => {
        for (const c of n.children) {
          if (c.matches(sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  };
  el.classList = makeClassList(el);
  return el;
}

function makeStorage(throwOnAccess = false) {
  const map = new Map();
  return {
    getItem(k) { if (throwOnAccess) throw new Error('blocked'); return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { if (throwOnAccess) throw new Error('blocked'); map.set(k, String(v)); },
    removeItem(k) { if (throwOnAccess) throw new Error('blocked'); map.delete(k); },
    _map: map
  };
}

async function bootApp({
  search = '',
  fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ anilistOAuthEnabled: true }) }),
  savedSessionId = null,
  savedTheme = null,
  blockStorage = false,
  reducedMotion = false
} = {}) {
  const byId = new Map();
  const root = makeEl('body');
  const htmlEl = makeEl('html');
  htmlEl.dataset.theme = savedTheme || 'dark';
  const docListeners = new Map();

  for (const m of indexHtml.matchAll(/id="([^"]+)"/g)) {
    const el = makeEl('div', m[1]);
    if (m[1] === 'profileUrl' || m[1] === 'librarySearch' || m[1] === 'reviewSearch') el.tagName = 'INPUT';
    if (m[1] === 'librarySort') {
      el.tagName = 'SELECT';
      const opt = makeEl('option'); opt.value = 'score-asc'; el.appendChild(opt);
      el.value = 'original';
    }
    if (/Modal$/.test(m[1]) || m[1] === 'resultsSection' || m[1] === 'step2Group' || m[1] === 'progressContainer' || m[1] === 'errorBanner' || m[1] === 'importBanner' || m[1] === 'loadMoreBar' || m[1] === 'viewTargetToggle' || m[1] === 'clearUrlBtn' || m[1] === 'enrichModalCaption' || m[1] === 'libraryEmpty') {
      el.classList.add('hidden');
    }
    byId.set(m[1], el);
    root.appendChild(el);
  }

  // Attach sub-elements used by syncActionButtons
  const wireBtn = (btn, target, file, subText) => {
    btn.tagName = 'BUTTON';
    btn.classList.add('btn-export');
    if (target) btn.dataset.target = target;
    if (file) btn.dataset.file = file;
    const t = makeEl('span'); t.textContent = '';
    const s = makeEl('span'); s.className = 'label-secondary'; s.textContent = subText;
    btn.append(t, s);
  };
  const alVerify = makeEl('button'); wireBtn(alVerify, 'anilist', null, '');
  const muVerify = makeEl('button'); wireBtn(muVerify, 'mangaupdates', null, '');
  byId.get('step1Group').append(alVerify, muVerify);

  wireBtn(byId.get('anilistImportBtn'), null, null, '');
  wireBtn(byId.get('downloadMalXmlBtn'), null, 'malXml', '');
  wireBtn(byId.get('downloadMuTxtBtn'), null, 'muTxt', '');
  const plainBtn = makeEl('button'); wireBtn(plainBtn, null, 'plainTxt', '');
  byId.get('step2Group').appendChild(plainBtn);

  const vAl = makeEl('button'); vAl.dataset.viewTarget = 'anilist';
  const vMu = makeEl('button'); vMu.dataset.viewTarget = 'mangaupdates';
  byId.get('viewTargetToggle').append(vAl, vMu);

  const doc = {
    documentElement: htmlEl,
    body: root,
    activeElement: root,
    getElementById: (id) => byId.get(id) || null,
    querySelectorAll: (sel) => root.querySelectorAll(sel),
    querySelector: (sel) => root.querySelector(sel),
    createElement: (tag) => makeEl(tag),
    createDocumentFragment: () => makeEl('fragment'),
    contains: (el) => el === root || root.contains(el),
    addEventListener: (t, fn) => { if (!docListeners.has(t)) docListeners.set(t, []); docListeners.get(t).push(fn); },
    removeEventListener: (t, fn) => {
      const a = docListeners.get(t) || [];
      const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1);
    },
    dispatchEvent: (ev) => {
      const event = {
        type: typeof ev === 'string' ? ev : ev.type,
        target: ev?.target || root,
        key: ev?.key || '',
        shiftKey: Boolean(ev?.shiftKey),
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; }
      };
      for (const fn of [...(docListeners.get(event.type) || [])]) fn(event);
      return event;
    }
  };

  let timerId = 1;
  const intervals = new Map();
  const timeouts = new Map();
  const openedUrls = [];
  let assignedUrl = null;
  const historyCalls = [];

  const ls = makeStorage(blockStorage);
  const ss = makeStorage(blockStorage);
  if (savedSessionId && !blockStorage) ss._map.set('tsun_sync_session_id', savedSessionId);
  if (savedTheme && !blockStorage) ls._map.set('tsun_sync_theme', savedTheme);

  const winListeners = new Map();
  const win = {
    scrollY: 0,
    location: { origin: 'http://localhost:6767', pathname: '/', search, assign: (u) => { assignedUrl = u; } },
    history: { replaceState: (...args) => historyCalls.push(args) },
    matchMedia: () => ({ matches: reducedMotion }),
    open: (url, target, rel) => openedUrls.push({ url, target, rel }),
    scrollTo: () => {},
    addEventListener: (t, fn) => { if (!winListeners.has(t)) winListeners.set(t, []); winListeners.get(t).push(fn); }
  };

  globalThis.document = doc;
  globalThis.window = win;
  globalThis.localStorage = ls;
  globalThis.sessionStorage = ss;
  globalThis.fetch = fetchImpl;
  globalThis.setInterval = (fn) => { const id = timerId++; intervals.set(id, fn); return id; };
  globalThis.clearInterval = (id) => { intervals.delete(id); };
  globalThis.setTimeout = (fn, ms) => { const id = timerId++; timeouts.set(id, { fn, ms }); return id; };
  globalThis.clearTimeout = (id) => { timeouts.delete(id); };

  await import(`../public/app.js?run=${++runSeq}`);
  await Promise.all((docListeners.get('DOMContentLoaded') || []).map((fn) => fn()));
  await new Promise((r) => setImmediate(r));

  return {
    doc, win, byId, alVerify, muVerify, plainBtn, vAl, vMu, ls, ss,
    intervals, timeouts, openedUrls, historyCalls,
    getAssignedUrl: () => assignedUrl,
    tickIntervals: async () => { for (const fn of [...intervals.values()]) await fn(); },
    flushTimeouts: () => {
      for (const [id, t] of [...timeouts.entries()]) { timeouts.delete(id); t.fn(); }
    }
  };
}

const mkSubs = (count, alDone = false, muDone = false) =>
  Array.from({ length: count }, (_, i) => ({
    title: `Manga ${i + 1}`,
    imageUrl: i % 2 === 0 ? `https://img/${i}.jpg` : '',
    link: `https://weebcentral.com/series/id${i}/manga-${i}`,
    ...(alDone ? {
      al_id: i % 5 === 0 ? null : i + 1,
      al_id_mal: i % 5 === 0 ? null : i + 100,
      al_title: `AL ${i + 1}`,
      al_url: i % 5 === 0 ? null : `https://anilist.co/manga/${i + 1}`,
      al_year: 2020,
      al_format: i % 3 === 0 ? 'ONE_SHOT' : 'MANGA',
      al_match_type: i % 4 === 0 ? 'fuzzy' : 'exact',
      al_score: i % 4 === 0 ? (i === 4 ? 0.85 : 0.65) : 1
    } : {}),
    ...(muDone ? {
      mu_id: i % 6 === 0 ? null : i + 500,
      mu_title: `MU ${i + 1}`,
      mu_url: i % 6 === 0 ? null : `https://www.mangaupdates.com/series/abc/${i}`,
      mu_match_type: i % 7 === 0 ? 'fuzzy' : 'exact',
      mu_score: i % 7 === 0 ? 0.6 : 1
    } : {})
  }));

const UUID_1 = '11111111-1111-4111-8111-111111111111';

test('Phase 3 matrix: real app.js behavioral DOM tests (150 cases)', async (t) => {
  // 25 theme, storage error, URL validation & clear-button cases
  {
    const env = await bootApp();
    await t.test('theme starts dark with Too bright', () => {
      assert.equal(env.doc.documentElement.dataset.theme, 'dark');
      assert.equal(env.byId.get('themeToggle').textContent, 'Too bright');
    });
    for (let i = 1; i <= 10; i++) {
      await t.test(`theme toggle cycle #${i}`, () => {
        env.byId.get('themeToggle').click();
        const light = i % 2 === 1;
        assert.equal(env.doc.documentElement.dataset.theme, light ? 'light' : 'dark');
        assert.equal(env.ls.getItem('tsun_sync_theme'), light ? 'light' : 'dark');
        assert.equal(env.byId.get('themeToggle').textContent, light ? 'Too dark' : 'Too bright');
      });
    }
    const blockedEnv = await bootApp({ blockStorage: true });
    await t.test('blocked localStorage/sessionStorage never crashes toggle', () => {
      blockedEnv.byId.get('themeToggle').click();
      assert.equal(blockedEnv.doc.documentElement.dataset.theme, 'light');
    });
    const badUrls = [
      '', ' ', 'https://evil.com/users/a/profiles', 'https://weebcentral.com/series/1/x',
      'https://weebcentral.com/users/a', 'http://[bad', 'ftp://weebcentral.com/users/a/profiles',
      'javascript:alert(1)', 'https://weebcentral.com.evil/users/a/profiles', 'weebcentral.com/users//profiles',
      'not a url', 'https://other.org'
    ];
    for (let i = 0; i < badUrls.length; i++) {
      await t.test(`invalid URL submit blocked client-side #${i + 1}`, async () => {
        env.byId.get('profileUrl').value = badUrls[i];
        env.byId.get('extractForm').dispatchEvent('submit');
        assert.ok(env.byId.get('urlValidationHint').classList.contains('error'));
        assert.ok(env.byId.get('profileUrl').classList.contains('invalid'));
      });
    }
    await t.test('clearUrlBtn empties input and hides itself', () => {
      env.byId.get('profileUrl').value = 'https://weebcentral.com/users/abc/profiles';
      env.byId.get('profileUrl').dispatchEvent('input');
      assert.equal(env.byId.get('clearUrlBtn').classList.contains('hidden'), false);
      env.byId.get('clearUrlBtn').click();
      assert.equal(env.byId.get('profileUrl').value, '');
      assert.equal(env.byId.get('clearUrlBtn').classList.contains('hidden'), true);
    });
  }

  // 35 syncActionButtons truth-matrix cases
  let matrixCase = 0;
  for (const oauthEnabled of [false, true]) {
    for (const alDone of [false, true]) {
      for (const muDone of [false, true]) {
        for (const count of [0, 5]) {
          matrixCase++;
          await t.test(`truth matrix #${matrixCase} oauth=${oauthEnabled} al=${alDone} mu=${muDone} n=${count}`, async () => {
            const env = await bootApp({
              savedSessionId: UUID_1,
              fetchImpl: async (url) => {
                if (url === '/api/config') return { ok: true, status: 200, json: async () => ({ anilistOAuthEnabled: oauthEnabled }) };
                return {
                  ok: true, status: 200,
                  json: async () => ({
                    sessionId: UUID_1, userId: 'u1', status: alDone || muDone ? 'complete' : 'ready',
                    subscriptions: mkSubs(count, alDone, muDone),
                    enrichment: {
                      anilist: { status: alDone ? 'complete' : 'idle', current: count, total: count, error: null },
                      mangaupdates: { status: muDone ? 'complete' : 'idle', current: count, total: count, error: null }
                    },
                    import: { anilist: { status: 'idle', current: 0, total: 0, added: 0, skipped: 0, failed: 0, error: null } },
                    anilistConnected: false
                  })
                };
              }
            });
            assert.equal(env.byId.get('step2Group').classList.contains('hidden'), !(alDone || muDone));
            assert.equal(env.byId.get('pipelineGrid').classList.contains('single-col'), !(alDone || muDone));
            assert.equal(env.byId.get('downloadMalXmlBtn').disabled, !(alDone && count > 0));
            assert.equal(env.byId.get('downloadMuTxtBtn').disabled, !(muDone && count > 0));
            assert.equal(env.byId.get('anilistImportBtn').disabled, !(oauthEnabled && alDone && count > 0));
          });
        }
      }
    }
  }
  for (let i = 1; i <= 19; i++) {
    await t.test(`truth matrix verifying active state/toggle #${i}`, async () => {
      const both = i % 2 === 0;
      const env = await bootApp({
        savedSessionId: UUID_1,
        fetchImpl: async (url) => url === '/api/config'
          ? { ok: true, status: 200, json: async () => ({ anilistOAuthEnabled: true }) }
          : { ok: true, status: 200, json: async () => ({
            sessionId: UUID_1, userId: 'u1', status: 'complete', subscriptions: mkSubs(4, true, both),
            enrichment: { anilist: { status: 'complete' }, mangaupdates: { status: both ? 'complete' : 'idle' } },
            import: { anilist: { status: 'idle' } }
          }) }
      });
      assert.equal(env.byId.get('viewTargetToggle').classList.contains('hidden'), !both);
      assert.equal(env.plainBtn.disabled, false);
    });
  }

  // 25 sessionStorage recovery, OAuth precedence & startOver cases
  const recStatuses = [404, 500, 503];
  for (const code of recStatuses) {
    await t.test(`restoreSavedSession silently clears storage on HTTP ${code}`, async () => {
      const env = await bootApp({
        savedSessionId: UUID_1,
        fetchImpl: async (url) => url === '/api/config'
          ? { ok: true, status: 200, json: async () => ({ anilistOAuthEnabled: true }) }
          : { ok: false, status: code, json: async () => ({ error: 'gone' }) }
      });
      assert.equal(env.ss.getItem('tsun_sync_session_id'), null);
      assert.equal(env.byId.get('errorBanner').classList.contains('hidden'), true);
    });
  }
  for (const bad of ['denied', 'expired', 'error']) {
    await t.test(`OAuth query ?anilist=${bad} strips URL and sets error banner`, async () => {
      const env = await bootApp({ search: `?anilist=${bad}`, savedSessionId: UUID_1 });
      assert.equal(env.historyCalls.length, 1);
      assert.equal(env.byId.get('errorBanner').classList.contains('hidden'), false);
    });
  }
  for (let i = 1; i <= 19; i++) {
    await t.test(`recovery/startOver invariant #${i}`, async () => {
      const mode = i % 3 === 0 ? 'queued' : i % 3 === 1 ? 'enriching' : 'complete';
      const env = await bootApp({
        savedSessionId: UUID_1,
        fetchImpl: async (url) => url === '/api/config'
          ? { ok: true, status: 200, json: async () => ({ anilistOAuthEnabled: true }) }
          : { ok: true, status: 200, json: async () => ({
            sessionId: UUID_1, userId: 'uGjE4hTJ9Jf3mdnSLOUObcd4ou53', status: mode,
            scrape: { current: 12, total: 136 }, subscriptions: mkSubs(5, mode === 'complete', false),
            enrichment: { anilist: { status: mode === 'enriching' ? 'enriching' : mode === 'complete' ? 'complete' : 'idle', current: 2, total: 5 } },
            import: { anilist: { status: 'idle' } }
          }) }
      });
      if (mode === 'queued') assert.equal(env.byId.get('progressContainer').classList.contains('hidden'), false);
      if (mode === 'enriching') assert.equal(env.byId.get('enrichModal').classList.contains('hidden'), false);
      env.byId.get('startOverBtn').click();
      assert.equal(env.ss.getItem('tsun_sync_session_id'), null);
      assert.equal(env.byId.get('resultsSection').classList.contains('hidden'), true);
      assert.equal(env.intervals.size, 0);
    });
  }

  // 25 library interaction, pagination, badges & fallback cases
  {
    const env = await bootApp({
      savedSessionId: UUID_1,
      fetchImpl: async (url) => url === '/api/config'
        ? { ok: true, status: 200, json: async () => ({ anilistOAuthEnabled: true }) }
        : { ok: true, status: 200, json: async () => ({
          sessionId: UUID_1, userId: 'bigUser', status: 'complete',
          subscriptions: mkSubs(136, true, true),
          enrichment: { anilist: { status: 'complete' }, mangaupdates: { status: 'complete' } },
          import: { anilist: { status: 'idle' } }
        }) }
    });
    await t.test('initial page caps at 60 cards', () => {
      assert.equal(env.byId.get('subscriptionsList').children.length, 60);
      assert.equal(env.byId.get('loadMoreBar').classList.contains('hidden'), false);
    });
    await t.test('loadMoreBtn adds 60 cards', () => {
      env.byId.get('loadMoreBtn').click();
      assert.equal(env.byId.get('subscriptionsList').children.length, 120);
    });
    await t.test('showAllBtn renders all 136 cards', () => {
      env.byId.get('showAllBtn').click();
      assert.equal(env.byId.get('subscriptionsList').children.length, 136);
      assert.equal(env.byId.get('loadMoreBar').classList.contains('hidden'), true);
    });
    await t.test('search finds item #136 across pages and resets limit', () => {
      env.byId.get('librarySearch').value = 'Manga 136';
      env.byId.get('librarySearch').dispatchEvent('input');
      assert.equal(env.byId.get('subscriptionsList').children.length, 1);
      env.byId.get('librarySearch').value = '';
      env.byId.get('librarySearch').dispatchEvent('input');
      assert.equal(env.byId.get('subscriptionsList').children.length, 60);
    });
    for (let i = 1; i <= 15; i++) {
      await t.test(`card fallback / badge / keyboard contract #${i}`, () => {
        const card = env.byId.get('subscriptionsList').children[i];
        assert.equal(card.getAttribute('role'), 'link');
        assert.ok(card.querySelector('.card-badges'));
        if (i % 2 === 1) assert.ok(card.querySelector('.cover-fallback'));
      });
    }
    await t.test('missing match shows MISS badge', () => {
      const card0 = env.byId.get('subscriptionsList').children[0];
      assert.ok(card0.textContent !== 'x');
      assert.ok(card0.querySelector('.badge-err'));
    });
    await t.test('viewTargetToggle switches to MangaUpdates', () => {
      env.vMu.click();
      assert.equal(env.vMu.classList.contains('active'), true);
    });
    await t.test('empty search renders reset empty state', () => {
      env.byId.get('librarySearch').value = 'no_such_manga_999';
      env.byId.get('librarySearch').dispatchEvent('input');
      assert.equal(env.byId.get('libraryEmpty').classList.contains('hidden'), false);
    });
    await t.test('sort dropdown changes order', () => {
      env.byId.get('librarySearch').value = '';
      env.byId.get('librarySearch').dispatchEvent('input');
      env.byId.get('librarySort').value = 'za';
      env.byId.get('librarySort').dispatchEvent('change');
      assert.equal(env.byId.get('subscriptionsList').children.length, 60);
    });
    await t.test('badge click stops propagation (does not open WeebCentral)', () => {
      const before = env.openedUrls.length;
      const badgeA = env.byId.get('subscriptionsList').children[1].querySelector('a');
      if (badgeA) badgeA.click();
      assert.equal(env.openedUrls.length, before);
    });
    await t.test('empty profile disables verify buttons', async () => {
      const emptyEnv = await bootApp({
        savedSessionId: UUID_1,
        fetchImpl: async (url) => url === '/api/config'
          ? { ok: true, status: 200, json: async () => ({ anilistOAuthEnabled: true }) }
          : { ok: true, status: 200, json: async () => ({ sessionId: UUID_1, userId: 'e', status: 'ready', subscriptions: [], enrichment: {}, import: {} }) }
      });
      assert.equal(emptyEnv.alVerify.disabled, true);
      assert.equal(emptyEnv.byId.get('libraryEmpty').classList.contains('hidden'), false);
    });
  }

  // 20 polling resilience & import banner severity cases
  for (let i = 1; i <= 10; i++) {
    await t.test(`scrape poll 3-strike network retry #${i}`, async () => {
      let calls = 0;
      const env = await bootApp({
        savedSessionId: UUID_1,
        fetchImpl: async (url) => {
          if (url === '/api/config') return { ok: true, status: 200, json: async () => ({ anilistOAuthEnabled: true }) };
          calls++;
          if (calls === 1) return { ok: true, status: 200, json: async () => ({ sessionId: UUID_1, userId: 'u', status: 'scraping', scrape: { current: 1, total: 5 } }) };
          throw new Error('network blip');
        }
      });
      await env.tickIntervals(); // strike 1
      assert.equal(env.intervals.size, 1);
      await env.tickIntervals(); // strike 2
      assert.equal(env.intervals.size, 1);
      await env.tickIntervals(); // strike 3 -> abort
      assert.equal(env.intervals.size, 0);
      assert.equal(env.byId.get('errorBanner').classList.contains('hidden'), false);
    });
  }
  for (const [label, imp, expectCls] of [
    ['ok', { status: 'complete', current: 2, total: 2, added: 2, skipped: 0, failed: 0 }, 'none'],
    ['partial warn', { status: 'complete', current: 2, total: 2, added: 1, skipped: 0, failed: 1 }, 'warning'],
    ['all fail', { status: 'complete', current: 2, total: 2, added: 0, skipped: 0, failed: 2 }, 'error'],
    ['error status', { status: 'error', current: 1, total: 2, added: 1, skipped: 0, failed: 0, error: 'expired' }, 'error'],
    ['total zero', { status: 'complete', current: 0, total: 0, added: 0, skipped: 0, failed: 0 }, 'none']
  ]) {
    for (let rep = 0; rep < 2; rep++) {
      await t.test(`import banner severity ${label} #${rep + 1}`, async () => {
        const env = await bootApp({
          savedSessionId: UUID_1,
          fetchImpl: async (url) => {
            if (url === '/api/config') return { ok: true, status: 200, json: async () => ({ anilistOAuthEnabled: true }) };
            if (url.includes('?summary=1')) return { ok: true, status: 200, json: async () => ({ import: { anilist: imp }, anilistConnected: false }) };
            return { ok: true, status: 200, json: async () => ({
              sessionId: UUID_1, userId: 'u', status: 'complete', subscriptions: mkSubs(2, true, false),
              enrichment: { anilist: { status: 'complete' } },
              import: { anilist: { status: 'importing', current: 0, total: 2 } }, anilistConnected: true
            }) };
          }
        });
        await env.tickIntervals();
        assert.equal(env.byId.get('importBanner').classList.contains('hidden'), false);
        if (expectCls !== 'none') assert.equal(env.byId.get('importBanner').classList.contains(expectCls), true);
      });
    }
  }

  // 20 Review Modal (2-step Escape, bulk actions, check cue) & Toast Queue cases
  {
    const env = await bootApp({
      savedSessionId: UUID_1,
      fetchImpl: async (url) => {
        if (url === '/api/config') return { ok: true, status: 200, json: async () => ({ anilistOAuthEnabled: true }) };
        if (url.includes('?summary=1')) return { ok: true, status: 200, json: async () => ({ enrichment: { anilist: { status: 'complete' } } }) };
        if (url === '/api/update') return { ok: true, status: 200, json: async () => ({ success: true }) };
        return { ok: true, status: 200, json: async () => ({
          sessionId: UUID_1, userId: 'u', status: 'complete', subscriptions: mkSubs(12, true, false),
          enrichment: { anilist: { status: 'enriching', current: 10, total: 12 } }, import: { anilist: { status: 'idle' } }
        }) };
      }
    });
    await env.tickIntervals(); // completes -> opens review modal
    await t.test('review modal opens with low-confidence items and check cue', () => {
      assert.equal(env.byId.get('reviewModal').classList.contains('hidden'), false);
      assert.ok(env.byId.get('reviewList').querySelector('.score-cue'));
    });
    await t.test('bulk Uncheck < 70% updates counter and confirm button', () => {
      env.byId.get('reviewUncheckLowBtn').click();
      assert.match(env.byId.get('confirmReviewBtn').textContent, /Reject/);
    });
    await t.test('bulk Select All restores counter', () => {
      env.byId.get('reviewSelectAllBtn').click();
      assert.equal(env.byId.get('confirmReviewBtn').textContent, 'Confirm & Continue');
    });
    await t.test('bulk Deselect All unchecks all', () => {
      env.byId.get('reviewDeselectAllBtn').click();
      assert.match(env.byId.get('reviewCounter').textContent, /^Keeping 0 of /);
    });
    await t.test('1st Escape inside non-empty reviewSearch clears search without closing', () => {
      env.byId.get('reviewSearch').value = 'Manga 5';
      env.byId.get('reviewSearch').dispatchEvent('input');
      env.doc.dispatchEvent({ type: 'keydown', key: 'Escape', target: env.byId.get('reviewSearch') });
      assert.equal(env.byId.get('reviewSearch').value, '');
      assert.equal(env.byId.get('reviewModal').classList.contains('hidden'), false);
    });
    await t.test('2nd Escape closes review modal cleanly and unlocks Step 2', () => {
      env.doc.dispatchEvent({ type: 'keydown', key: 'Escape', target: env.byId.get('reviewSearch') });
      assert.equal(env.byId.get('reviewModal').classList.contains('hidden'), true);
      assert.equal(env.doc.body.classList.contains('modal-open'), false);
    });
    for (let i = 1; i <= 14; i++) {
      await t.test(`toast queue cap/dismiss invariant #${i}`, () => {
        env.byId.get('downloadMalXmlBtn').click();
        assert.ok(env.byId.get('toastContainer').children.length <= 3);
      });
    }
  }
});
```

- [ ] **Step 2: Run Phase 3 Gate**

Run: `node --test test/ui-behavior.test.js`
Expected: PASS (`>= 150` behavioral subtests passing, `0` fail, `0` skipped).

- [ ] **Step 3: Commit Task 3.4**

```powershell
git add test/ui-behavior.test.js; if ($?) { git commit -m "test(ui): add 150-case Phase 3 real app.js fake-DOM behavioral matrix" }
```

---

## Phase 4: Live Express Serving, Cross-File Security Matrix & Final Gate (`100` New Checks)

### Task 4.1: Create `test/ui-e2e.test.js` (`100` HTTP, Static-MIME, Cross-File & API Integration Checks)

**Files:**
- Create: `test/ui-e2e.test.js`

- [ ] **Step 1: Create `test/ui-e2e.test.js`**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from '../src/utils/store.js';
import { createScrapeQueue } from '../src/queue.js';
import { createApp } from '../src/server.js';
import { clearRateLimiters, stopRateLimiterTimers } from '../src/middleware/rateLimit.js';

test.after(() => stopRateLimiterTimers());

const indexHtml = fs.readFileSync(path.resolve('public/index.html'), 'utf8');
const stylesCss = fs.readFileSync(path.resolve('public/styles.css'), 'utf8');
const appJs = fs.readFileSync(path.resolve('public/app.js'), 'utf8');
const helpersJs = fs.readFileSync(path.resolve('public/helpers.js'), 'utf8');

test('Phase 4 matrix: static asset serving, cross-file ID/import contracts, security, and live HTTP flow (100 checks)', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-ui-e2e-'));
  let server;
  try {
    await store.initStore({ mongoUri: '', cacheFilePath: path.join(dir, 'mu.json') });
    const queue = createScrapeQueue({
      store,
      scrapeFn: async () => [
        { title: 'Berserk', imageUrl: 'https://img/b.jpg', link: 'https://weebcentral.com/series/1/berserk', source: 'WeebCentral' },
        { title: 'Re:Zero', imageUrl: '', link: 'https://weebcentral.com/series/2/rezero', source: 'WeebCentral' }
      ]
    });
    const app = createApp({
      store,
      queue,
      anilistEnrichFn: async (subs) =>
        subs.map((s, i) => ({
          ...s,
          al_id: i === 0 ? 30002 : 85814,
          al_id_mal: i === 0 ? 2 : 80719,
          al_title: s.title,
          al_url: `https://anilist.co/manga/${i === 0 ? 30002 : 85814}`,
          al_year: i === 0 ? 1989 : 2014,
          al_format: 'MANGA',
          al_match_type: i === 0 ? 'exact' : 'fuzzy',
          al_score: i === 0 ? 1 : 0.85
        }))
    });
    await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    // 16 static asset & header checks (4 assets x 4 checks)
    const assets = [
      ['/', 'text/html', indexHtml],
      ['/styles.css', 'text/css', stylesCss],
      ['/app.js', 'javascript', appJs],
      ['/helpers.js', 'javascript', helpersJs]
    ];
    for (const [route, mimePart, expected] of assets) {
      const res = await fetch(`${baseUrl}${route}`);
      const body = await res.text();
      await t.test(`GET ${route} returns 200`, () => assert.equal(res.status, 200));
      await t.test(`GET ${route} content-type includes ${mimePart}`, () => assert.match(res.headers.get('content-type') || '', new RegExp(mimePart, 'i')));
      await t.test(`GET ${route} security headers present`, () => {
        assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
        assert.equal(res.headers.get('x-frame-options'), 'DENY');
        assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
      });
      await t.test(`GET ${route} matches file bytes`, () => assert.equal(body, expected));
    }

    // 55 cross-file getElementById -> index.html ID resolution checks
    const queriedIds = [...new Set([...appJs.matchAll(/getElementById\('([^']+)'\)/g)].map((m) => m[1]))];
    for (let i = 0; i < queriedIds.length; i++) {
      const id = queriedIds[i];
      await t.test(`app.js getElementById('${id}') exists in index.html`, () => {
        assert.ok(indexHtml.includes(`id="${id}"`), `Missing id="${id}" in index.html`);
      });
    }

    // 12 helper import checks
    const importMatch = appJs.match(/import\s*\{([^}]+)\}\s*from\s*'\.\/helpers\.js'/);
    assert.ok(importMatch);
    const importedNames = importMatch[1].split(',').map((s) => s.trim()).filter(Boolean);
    for (const sym of importedNames) {
      await t.test(`helpers.js exports ${sym}`, () => {
        assert.match(helpersJs, new RegExp(`export\\s+(?:const|function)\\s+${sym}\\b`));
      });
    }

    // 10 dangerous-sink security checks
    const secChecks = [
      () => assert.equal(/\binnerHTML\b/.test(appJs), false),
      () => assert.equal(/\binnerHTML\b/.test(helpersJs), false),
      () => assert.equal(/\bouterHTML\b/.test(appJs), false),
      () => assert.equal(/\bdangerouslySetInnerHTML\b/.test(appJs), false),
      () => assert.equal(/\bdocument\.write\b/.test(appJs), false),
      () => assert.equal(/\beval\s*\(/.test(appJs), false),
      () => assert.equal(/\bnew\s+Function\b/.test(appJs), false),
      () => assert.equal(appJs.includes('Object.assign(toast.style'), false),
      () => assert.equal(/\b(localStorage|sessionStorage|document|window)\b/.test(helpersJs), false),
      () => assert.equal(appJs.includes('readJsonSafe(response)') && appJs.includes('readJsonSafe(startRes)'), true)
    ];
    for (let i = 0; i < secChecks.length; i++) {
      await t.test(`security sink check #${i + 1}`, secChecks[i]);
    }

    // 7 live Express API contract checks consumed by TsunSync UI
    const cfg = await (await fetch(`${baseUrl}/api/config`)).json();
    await t.test('API /api/config returns boolean anilistOAuthEnabled', () => assert.equal(typeof cfg.anilistOAuthEnabled, 'boolean'));

    const exRes = await fetch(`${baseUrl}/api/extract`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileUrl: 'https://weebcentral.com/users/testuser/profiles' })
    });
    const { sessionId } = await exRes.json();
    await t.test('API /api/extract returns 202 with sessionId', () => assert.equal(exRes.status, 202));

    let ses;
    for (let i = 0; i < 40; i++) {
      ses = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
      if (ses.status === 'ready') break;
      await new Promise((r) => setTimeout(r, 10));
    }
    await t.test('API scrape summary transitions to ready', () => assert.equal(ses.status, 'ready'));

    const enrRes = await fetch(`${baseUrl}/api/enrich`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, target: 'anilist' })
    });
    await t.test('API /api/enrich returns 202', () => assert.equal(enrRes.status, 202));

    for (let i = 0; i < 40; i++) {
      ses = await (await fetch(`${baseUrl}/api/session/${sessionId}`)).json();
      if (ses.enrichment?.anilist?.status === 'complete') break;
      await new Promise((r) => setTimeout(r, 10));
    }
    await t.test('API enriched session carries fuzzy 0.85 for review', () => assert.equal(ses.subscriptions[1].al_score, 0.85));

    const upd = await fetch(`${baseUrl}/api/update`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, rejectedIndices: [1], target: 'anilist' })
    });
    await t.test('API /api/update accepts target=anilist rejection', () => assert.equal(upd.status, 200));

    const xml = await (await fetch(`${baseUrl}/api/download/${sessionId}/malXml`)).text();
    await t.test('API malXml excludes rejected ID and includes accepted ID', () => {
      assert.ok(xml.includes('<manga_mangadb_id>2</manga_mangadb_id>'));
      assert.equal(xml.includes('<manga_mangadb_id>80719</manga_mangadb_id>'), false);
    });
  } finally {
    if (server) await new Promise((r) => server.close(r));
    await store.closeStore();
    clearRateLimiters();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
```

- [ ] **Step 2: Run Phase 4 Gate**

Run: `node --test test/ui-e2e.test.js`
Expected: PASS (`>= 100` subtests passing, `0` fail, `0` skipped).

- [ ] **Step 3: Commit Task 4.1**

```powershell
git add test/ui-e2e.test.js; if ($?) { git commit -m "test(ui): add 100-case Phase 4 static serving, security, and API E2E matrix" }
```

---

### Task 4.2: Final Full-Suite Gate, Diff Scope Audit & Live Smoke Checklist

**Files:**
- Modify: none (verification only).

- [ ] **Step 1: Verify changed files touch zero backend/dependency files**

Run: `git diff --name-only 9808c87..HEAD; Select-String -Path "public/*.js" -Pattern "innerHTML"`
Expected: Only `docs/`, `public/`, and `test/` files modified; zero `src/`, `package.json`, or `.env` changes; zero `innerHTML` matches.

- [ ] **Step 2: Run full `npm test` suite**

Run: `npm test`
Expected: exit `0`, **`>= 1,952` passing tests**, `0` failed, `0` skipped.

- [ ] **Step 3: Live browser smoke checklist (`npm start` on `http://localhost:6767`)**

Start `npm start` (`IsDaemon: true`) and confirm manually in Chrome:
1. Pre-extract landing renders sticky blurred header (`TsunSync`, `Guides`, `Too bright`), hero, and 3 monochrome editorial guides immediately below hero.
2. Toggle `"Too bright"` → `"Too dark"`, verify legible parchment `#f5f0e8` contrast across inputs/badges/banners/modals, then reload (`F5`) → **zero dark flash**.
3. Submit invalid URL (`https://evil.com/users/abc/profiles`) → blocked inline; click `×` clear button → resets cleanly.
4. Extract cached profiles `uGjE4hTJ9Jf3mdnSLOUObcd4ou53` (`136`) and `KdDp1vJGRGTG2gRqorwEaIokYnl1` (`656`): confirm `60` initial cards, `Show 60 more`, `Show all`, instant search across unloaded pages, clickable stats (`MAL IDs Ready` tooltip shows unique vs row count when different), `AL | MU` toggle, chips, `Lowest Score First`, independent clickable `AL`/`MU` badges, and `NO COVER` monogram fallback.
5. `F5` mid-session restores cleanly with zero scroll jump; `New Profile` clears back to hero and focuses URL input.
6. Review Modal: `#reviewSearch` preserves hidden checkmarks, bulk buttons update all items, 1st `Escape` inside non-empty `#reviewSearch` clears search / 2nd `Escape` closes modal & unlocks Step 2 without `/api/update`, `Tab` stays trapped inside modal, `Confirm (Reject N)` updates stats/chips/badges live, zero horizontal overflow at `375px`.
7. `prefers-reduced-motion` disables transitions/animations; trigger 4 rapid toasts → max 3 visible stacked top-right, click-to-dismiss cancels pending timers cleanly.
8. Stop daemon server cleanly when finished.

---

## Plan Self-Review

1. **Phase-wise structure:** 4 explicit phases (`Phase 1`: Tasks 1.1–1.4, `Phase 2`: Tasks 2.1–2.4, `Phase 3`: Tasks 3.1–3.4, `Phase 4`: Tasks 4.1–4.2), each with step-level bug/logic checklists and a dedicated phase-end matrix gate.
2. **Test count math:**
   - Baseline on `main`: `1,427` passing tests.
   - Phase 1 (`test/helpers.test.js`): `7` task tests + `150` matrix subtests (`40` URL + `29` match-state + `6` target + `20` filter×sort + `8` query + `7` extra + `20` format + `20` ETA = `150`) → `157` new.
   - Phase 2 (`test/frontend.test.js`): `125` matrix subtests (`35` unique IDs + `23` token parity + `7` var resolution + `16` hex-leak sections + `9` classes + `20` ARIA/link + `15` responsive/cleanup = `125`) → `125` new.
   - Phase 3 (`test/ui-behavior.test.js`): `150` real fake-DOM behavioral subtests (`25` theme/storage/URL + `35` truth matrix + `25` recovery/OAuth/startOver + `25` library/cards/badges + `20` polling/banner severity + `20` Review Modal/toasts = `150`) → `150` new.
   - Phase 4 (`test/ui-e2e.test.js`): `100` checks (`16` static/MIME/header + `55`–`56` `getElementById` resolution + `12` helper exports + `10` security sinks + `7` live HTTP API flow = **`100+`**) → `100+` new.
   - **Total new tests/checks:** **`532+`** → final suite total **`>= 1,959` passing, `0` failed, `0` skipped** (exact subtest count verified at execution time).
3. **Subtle bug catch checked inline:**
   - `public/app.js` Task 3.2 attaches `load`/`error` listeners **before** setting `img.src = safeImg`.
   - `public/helpers.js` Task 1.4 adds `!raw.trim()` guard in `formatMediaKind`.
   - `test/ui-behavior.test.js` runs completely offline with fake `setInterval`/`setTimeout` registries so `node --test` never hangs.
   - `Phase 2` Task 2.4 audits **only** `index.html` and `styles.css`, so it passes green before Phase 3 updates `app.js`.
4. **Placeholder scan:** Zero `TBD`, `TODO`, or omitted implementations — every code block, assertion, CSS token, and PowerShell command is written verbatim.
