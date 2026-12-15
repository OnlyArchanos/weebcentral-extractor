# Design Spec: Direct-HTTP Scraper, Unified Store, and Render Production Upgrade

**Date:** 2026-12-16  
**Project:** `weebcentral-extractor`  
**Status:** Ready for Spec Review

---

## 1. Goal & Scope

Upgrade `weebcentral-extractor` so the exact same codebase runs reliably both **locally on Windows** (via `start.bat` with zero external services) and as a **public hosted website on Render** (native Node Web Service + MongoDB Atlas), with zero installation steps required for end users.

### Core Outcomes
1. **Replace Puppeteer with direct HTTP `fetch` + `cheerio`**: Drop `puppeteer` (~300 MB Chromium binary, 400+ MB runtime RAM) and scrape WeebCentral's HTMX HTML endpoints directly in seconds.
2. **Adopt resilient HTMX & anti-block mechanics**: Preflight profile validation (private profile detection, `Subscriptions (N)` count, redirect checks), `hx-get` URL following, bounded exponential backoff, fail-fast on `401`/`403`/Cloudflare interstitials, and shared `Retry-After` cooldowns.
3. **Unify persistence (`MongoDB` + local fallback)**: Store both `mu_cache` and active `sessions` (1-hour sliding TTL) in MongoDB when `MONGODB_URI` is set, with clean in-memory `sessions` + debounced atomic `cache_mangaupdates.json` writes locally.
4. **Harden for public multi-user traffic**: UUID v4 session IDs, XSS-safe DOM rendering, proxy-aware per-IP rate limiting (`trust proxy = 1`), bounded scrape queue concurrency, real progress reporting, and automated `node --test` coverage.

### Non-Goals
* Authenticated/private scraping using user cookies or Selenium (public profiles only).
* Multi-instance distributed queueing via Redis/BullMQ (single-instance bounded queue + MongoDB store meets Render needs while keeping `start.bat` zero-config).

---

## 2. Error Taxonomy (`src/utils/errors.js`)

All operational errors inherit from a shared `AppError` base class so `src/server.js` and `src/queue.js` map failures consistently to HTTP status codes and user-facing messages:

| Class | `code` | `httpStatus` | Extra Fields | Trigger |
|---|---|---|---|---|
| `ValidationError` | `validation_error` | `400` | — | Malformed URL, UUID, format, or review indices |
| `ProfileNotFoundError` | `profile_not_found` | `404` | — | WeebCentral returns `404` or redirects away from `/users/{id}/profiles` |
| `PrivateProfileError` | `private_profile` | `403` | — | `[x-show="private_tab"]` / `"This section is private"` or missing subscriptions tab |
| `UpstreamBlockedError` | `upstream_blocked` | `502` | `upstream`, `status` | Upstream `401`/`403` or Cloudflare challenge interstitial |
| `RateLimitError` | `rate_limited` | `429` | `upstream`, `retryAfterSeconds` | Upstream `429` cooldown active or retries exhausted |
| `UpstreamHttpError` | `upstream_http_error` | `502` | `upstream`, `status` | Exhausted `5xx` or network/timeout errors |

---

## 3. Architecture & Module Contracts

```text
Browser SPA (public/)
   │
   ▼  HTTP JSON + /health + security headers + per-IP rate limiter (trust proxy = 1)
Express Server (src/server.js)
   ├──► Unified Store (src/utils/store.js)
   │       ├── MongoDB mode (MONGODB_URI): `mu_cache` + `sessions` (1h sliding TTL index)
   │       └── Local mode (no URI): in-memory `sessions` Map + debounced atomic `cache_mangaupdates.json`
   ├──► Bounded Scrape Queue (src/queue.js: concurrency = 2, maxPending = 20)
   │       └──► Scraper (src/utils/scraper.js + cheerio) ──► http.js ──► weebcentral.com
   ├──► Enricher (src/utils/enricher.js) ───────────────────► http.js ──► api.mangaupdates.com
   └──► Exporters (src/exporters/mangaupdates.js)
```

### 3.1 `src/utils/http.js` — Upstream HTTP Client & Cooldown Gate
Centralizes outbound calls for two named upstreams: `"weebcentral"` and `"mangaupdates"`.

* **Cooldown State**:
  * Internal map `cooldowns = { weebcentral: 0, mangaupdates: 0 }` storing epoch ms `retryAtMs`.
  * `parseRetryAfter(headerValue, fallbackMs = 60_000)`:
    * Trims string; if `/^\d+$/`, returns `Date.now() + Number(val) * 1000`.
    * Otherwise tries `Date.parse(val)`; if finite, returns `Math.max(Date.now(), parsedMs)`.
    * Otherwise returns `Date.now() + fallbackMs`.
  * `tripCooldown(upstream, retryAtMs)`: Updates monotonically via `Math.max(cooldowns[upstream], retryAtMs)`.
  * `getCooldownRemainingMs(upstream)`: Returns `Math.max(0, cooldowns[upstream] - Date.now())`.
  * `resetCooldowns()`: Resets both to `0` (used in tests).
* **Block & Challenge Detection (`detectUpstreamBlock(upstream, status, bodyText)`)**:
  * If `status === 401 || status === 403`: throws `UpstreamBlockedError(upstream, status, ...)` immediately (never retried).
  * Inspects the `<title>` element or first 4 KB of `bodyText` (lowercased) for `"just a moment"`, `"attention required"`, `"access denied"`, `"cf-challenge"`, or `"verify you are human"`; throws `UpstreamBlockedError` immediately.
* **`fetchWithRetry(url, options)`**:
  * Signature: `fetchWithRetry(url, { upstream, method = 'GET', headers = {}, body, timeoutMs = 15_000, maxRetries = 3, baseDelayMs = 1_000, fetchImpl = globalThis.fetch, sleepImpl = defaultDelay })`.
  * Pre-flight check: if `getCooldownRemainingMs(upstream) > 0`, throws `RateLimitError(upstream, Math.ceil(remaining / 1000))` immediately without making a network call.
  * Per-attempt timeout: uses `AbortController` + `setTimeout(..., timeoutMs)` cleared in `finally` (compatible with all Node `>=18` runtimes without requiring `AbortSignal.any`).
  * Reads `const text = await res.text()` inside the `try` block so truncated body streams are also covered by retry logic.
  * Runs `detectUpstreamBlock(upstream, res.status, text)`.
  * **`429` Handling**:
    * `retryAtMs = parseRetryAfter(res.headers.get('retry-after'), 60_000)`
    * `waitMs = Math.max(0, retryAtMs - Date.now())`
    * If `waitMs <= 10_000 && attempt < maxRetries`: sleeps `waitMs + Math.random() * 250` and retries.
    * Otherwise calls `tripCooldown(upstream, retryAtMs)` and throws `RateLimitError(upstream, Math.max(1, Math.ceil(waitMs / 1000)))`.
  * **`5xx` (`500`–`504`) & Network/Timeout Handling**:
    * If `attempt < maxRetries`: sleeps `Math.min(15_000, baseDelayMs * (2 ** attempt)) + Math.random() * 500` and retries.
    * Otherwise throws `UpstreamHttpError(upstream, status)`.
  * Returns `{ status: res.status, ok: res.ok, url: res.url, headers: res.headers, text }`.

### 3.2 `src/utils/scraper.js` — Preflight & HTMX Paginator (`cheerio`)
* **Constants**:
  * `ORIGIN = 'https://weebcentral.com'`
  * `BROWSER_HEADERS`: Chrome 120 Windows `User-Agent`, `Accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8`, `Accept-Language: en-US,en;q=0.9`.
  * `HTMX_HEADERS`: Same `User-Agent` + `Accept: */*`, `HX-Request: true`, `Sec-Fetch-Dest: empty`, `Sec-Fetch-Mode: cors`, `Sec-Fetch-Site: same-origin`.
* **`normalizeProfileUrl(rawInput)`**:
  * Rejects non-string or blank input (`ValidationError`).
  * Trims whitespace and prepends `https://` if `!/^https?:\/\//i.test(input)`.
  * Parses with `new URL(candidate)`: verifies `hostname === 'weebcentral.com' || hostname === 'www.weebcentral.com'`.
  * Matches `url.pathname` against `/^\/users\/([A-Za-z0-9_-]+)\/profiles(?:\/.*)?$/` (supports users pasting `/profiles/subscriptions` or query params while preserving case-sensitive `userId`).
  * Returns `{ userId, profileUrl: "${ORIGIN}/users/${userId}/profiles" }`.
* **`scrapeSubscriptions(userId, options = {})`**:
  * Options: `{ onProgress, delayMs = Number(process.env.SCRAPE_DELAY_MS) || 500, maxPages = 500, fetchImpl, sleepImpl }`.
  * **Stage A — Preflight (`GET ${ORIGIN}/users/${userId}/profiles`)**:
    1. Calls `fetchWithRetry(profileUrl, { upstream: 'weebcentral', headers: BROWSER_HEADERS, fetchImpl, sleepImpl })`.
    2. If `res.status === 404` or `!new URL(res.url).pathname.startsWith('/users/' + userId + '/profiles')`, throws `ProfileNotFoundError`.
    3. If `!res.ok`, throws `UpstreamHttpError('weebcentral', res.status)`.
    4. Loads HTML in `cheerio`:
       * Finds `button[hx-get*="/profiles/subscriptions"]`.
       * Checks `[x-show="private_tab"]` text or page body for `"This section is private"`. If no subscriptions button exists and private text is found (or if no subscriptions tab exists on a non-error profile page), throws `PrivateProfileError`.
       * Searches subscription tab button text for `/Subscriptions\s*\((\d+)\)/i` to extract `expectedTotal` (`number | null`). If `expectedTotal === 0`, calls `onProgress?.(0, 0)` and returns `[]` immediately.
       * Resolves initial `nextUrl = new URL(subBtn.attr('hx-get'), ORIGIN).href` (fallback: `${ORIGIN}/users/${userId}/profiles/subscriptions?limit=12&offset=0`).
  * **Stage B — Sequential HTMX Pagination (`page = 1..maxPages`, max 6,000 items at 12/page)**:
    1. Requests `nextUrl` via `fetchWithRetry` with `{ ...HTMX_HEADERS, Referer: profileUrl, 'HX-Current-URL': profileUrl, ...(page === 1 ? { 'HX-Target': 'profile-content' } : {}) }`.
    2. If `!res.ok`, throws `UpstreamHttpError('weebcentral', res.status)`.
    3. Checks if `res.text.includes('This section is private')` → throws `PrivateProfileError`.
    4. Calls `parseSubscriptionsFragment(res.text, seenKeys)`:
       * Iterates `$('a[href*="/series/"]')`.
       * Computes `link = new URL(el.attr('href'), ORIGIN).href`.
       * Finds first `img` inside `<a>`; reads `alt = img.attr('alt') || ''`. Skips if `!alt`, `alt.includes('Logo')`, `alt.includes('avatar')`, or `!alt.toLowerCase().includes('cover')`.
       * `title = alt.replace(/\s+cover$/i, '').trim()`; skips if empty.
       * `imageUrl`: `img.attr('src') || img.attr('data-src') || firstSrcsetUrl(el.find('source').first().attr('srcset')) || null`.
       * Deduplicates via `uniqueKey = link || title.toLowerCase()` in `seenKeys` (`Set`), preserving DOM order.
    5. Invokes `onProgress?.(subscriptions.length, expectedTotal)`.
    6. Finds `"View More"` `<button>` (`$('button[hx-get]').filter((_, b) => $(b).text().trim().toLowerCase().includes('view more')).first()`):
       * If none found → `break` (reached end).
       * Resolves `foundNext = new URL(btn.attr('hx-get'), ORIGIN).href` (`cheerio` decodes `&amp;` → `&` automatically).
       * If `foundNext === nextUrl` → `break` (infinite-loop guard).
       * Sets `nextUrl = foundNext` and sleeps `delayMs + Math.random() * (delayMs * 0.4)`.

### 3.3 `src/utils/store.js` — Unified Persistence (MongoDB + Local Fallback)
Replaces both `src/utils/cache.js` and the `sessions` `Map` in `src/server.js`.

* **Initialization (`initStore({ mongoUri = process.env.MONGODB_URI, cacheFilePath = DEFAULT_CACHE_FILE } = {})`)**:
  * **MongoDB Mode** (when `mongoUri` connects):
    * Uses `dbClient.db()` with two collections:
      * `mu_cache`: `{ _id: normalizedKey, value, updatedAt }`.
      * `sessions`: `{ _id: uuid, ... }`, ensuring TTL index `createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 })`.
  * **Local Fallback Mode** (when `mongoUri` is unset or connection fails):
    * `sessions`: in-memory `Map` with an `.unref()` cleanup interval every `600_000` ms deleting entries where `expiresAt <= Date.now()`.
    * `mu_cache`: reads `cacheFilePath` into `localCache` (`Map`). Writes are debounced (`2_000` ms timer) and serialized through a promise chain (`writeFile(tmpPath)` → `rename(tmpPath, cacheFilePath)`), preventing concurrent write corruption and main-thread stalls.
* **Shutdown (`closeStore()`)**:
  * Clears timers; in local mode performs a final synchronous flush of dirty `localCache`; in MongoDB mode closes `dbClient`.
* **Session & Cache Operations**:
  * `getStoreMode()` → `'mongo' | 'memory'`.
  * `pingStore()` → returns `true` in memory mode, or runs `db.command({ ping: 1 })` in MongoDB mode.
  * `getCachedMatch(title)` / `setCachedMatch(title, value)` → normalizes key via `title.toLowerCase().trim()`.
  * `createSession({ userId })` → generates `crypto.randomUUID()`, initializes `{ _id, userId, status: 'queued', scrape: { current: 0, total: null }, enrichment: { mangaupdates: { status: 'idle', current: 0, total: 0, error: null } }, subscriptions: [], error: null, errorCode: null, retryAfterSeconds: null, createdAt, expiresAt }`.
  * `getSession(id, { summary = false } = {})` → refreshes `expiresAt = new Date(Date.now() + 3_600_000)`. When `summary` is `true`, projects/omits `subscriptions` and returns `count: subscriptions.length` instead.
  * `updateSession(id, patch)` → updates specified fields + refreshes `expiresAt`.
  * `rejectSessionMatches(id, indices)` → validates indices are integers in `0 <= i < subs.length`, resets `mu_id: null`, `mu_title: sub.title`, `mu_url: null`, `mu_year: null`, `mu_score: 0`, `mu_match_type: 'none'` (using positional `$set` in MongoDB so concurrent field writes cannot race), and refreshes `expiresAt`.

### 3.4 `src/queue.js` — Bounded In-Process Scrape Queue
* Configuration: `SCRAPE_CONCURRENCY` (default `2`, clamped `1..5`), `MAX_QUEUE_DEPTH` (default `20`).
* Maintains `pending = []` (`{ sessionId, userId }`) and `activeCount = 0`.
* `enqueue({ sessionId, userId })`: Returns `false` if `pending.length >= maxPending`; otherwise pushes and calls `_drain()`.
* `_drain()`:
  * Pops tasks while `activeCount < concurrency && pending.length > 0`.
  * Marks session `status: 'scraping'`.
  * Wraps `onProgress` in a throttler (`intervalMs = 1_000`) so `store.updateSession(sessionId, { scrape: { current, total } })` fires at most once per second during fast pagination.
  * On completion: updates `status: 'ready'`, `subscriptions`, `scrape: { current: subs.length, total: subs.length }`, `enrichment.mangaupdates.total = subs.length`.
  * On error: maps typed errors (`AppError` subclasses) to `status: 'error'`, `error: err.message`, `errorCode: err.code`, `retryAfterSeconds: err.retryAfterSeconds ?? null`.
  * Decrements `activeCount` and triggers `_drain()` in `finally`.

### 3.5 `src/utils/enricher.js` & `src/exporters/mangaupdates.js`
* **`enricher.js`**:
  * Keeps existing `calculateSimilarity()` (token Jaccard + Levenshtein) and `-0.5` type penalty (`Doujinshi`, `Anthology`, `Novel`).
  * Fixes non-ASCII exact-match bug: `if (normalizedSearch && (normalizedResult === normalizedSearch || normalizedHit === normalizedSearch))`.
  * Routes `POST https://api.mangaupdates.com/v1/series/search` (`{ search: title, per_page: 10 }`) through `fetchWithRetry(..., { upstream: 'mangaupdates', maxRetries: 3 })` while preserving `CONCURRENCY = 2` and `500` ms synchronous slot reservation (`lastRequestTime`).
  * Throttles progress updates to `store.js` to at most once every `1_000` ms; flushes terminal `"complete"` or `"error"` state immediately.
  * On `RateLimitError` / `UpstreamBlockedError`, sets `enrichment.mangaupdates.status = 'error'` with descriptive `error` message while preserving already-scraped `subscriptions`.
* **`exporters/mangaupdates.js`**: Unchanged (`exportToMUTxt`, `exportToPlainTxt`).

---

## 4. Data Flow, API Contracts & Frontend Behavior

### 4.1 Unified Session Document Schema
```json
{
  "_id": "550e8400-e29b-41d4-a716-446655440000",
  "userId": "KdDp1vJGRGTG2gRqorwEaIokYnl1",
  "status": "queued | scraping | ready | enriching | complete | error",
  "scrape": { "current": 0, "total": null },
  "enrichment": {
    "mangaupdates": {
      "status": "idle | enriching | complete | error",
      "current": 0,
      "total": 0,
      "error": null
    }
  },
  "subscriptions": [],
  "error": null,
  "errorCode": null,
  "retryAfterSeconds": null,
  "createdAt": "2026-12-16T02:00:00.000Z",
  "expiresAt": "2026-12-16T03:00:00.000Z"
}
```

### 4.2 API Endpoints (`src/server.js`)

| Route | Request | Responses & Validation |
|---|---|---|
| `POST /api/extract` | `{ "profileUrl": "..." }` | 1. Per-IP limiter → `429` + `Retry-After`<br>2. `getCooldownRemainingMs('weebcentral') > 0` → `429` + `Retry-After`<br>3. `normalizeProfileUrl(profileUrl)` → `400` on invalid URL<br>4. Create session + `queue.enqueue()` → `503` if queue full (deletes/marks error cleanly), else `202 { success: true, sessionId }` |
| `GET /api/session/:sessionId` | `?summary=1` (optional) | Validates UUID v4 (`400`); missing/expired (`404`).<br>`?summary=1`: returns `{ sessionId, userId, status, scrape, enrichment, error, errorCode, retryAfterSeconds, count }`.<br>Full: adds `subscriptions`. |
| `POST /api/enrich` | `{ "sessionId": "...", "target": "mangaupdates" }` | Validates UUID v4 (`400`), `target === 'mangaupdates'` (`400`), session exists (`404`), `status` is `'ready'`, `'enriching'`, or `'complete'` (`409` if `'queued'`/`'scraping'`/`'error'`).<br>If `enrichment.mangaupdates.status` is `'enriching'` or `'complete'` → `200 { success: true, status }`.<br>If `'idle'` **or `'error'`** → checks MangaUpdates cooldown (`429` if active), starts background enrichment, returns `202 { success: true, status: 'started' }`. |
| `POST /api/update` | `{ "sessionId": "...", "rejectedIndices": number[] }` | Validates UUID v4 (`400`), `Array.isArray(rejectedIndices)` (`400`), session exists (`404`), and every index is an integer `0 <= idx < subscriptions.length` (`400`). Returns `200 { success: true }`. |
| `GET /api/download/:sessionId/:format` | `:format` = `muTxt` \| `plainTxt` | Validates UUID v4 (`400`), session exists (`404`), valid format (`400`). Sanitizes `userId` (`replace(/[^A-Za-z0-9_-]/g, '')`) in `Content-Disposition`, sends `text/plain` with `X-Content-Type-Options: nosniff`. |
| `GET /health` | — | Calls `pingStore()`: `200 { ok: true, store: 'mongo' | 'memory' }` or `503 { ok: false, store: 'mongo' }`. |

### 4.3 Frontend Updates (`public/app.js`, `public/index.html`)
* **Scrape Polling (`GET /api/session/${sessionId}?summary=1` every `1000` ms)**:
  * Removes the fake timer-driven `animateProgress()` steps.
  * `status === 'queued'`: shows `"Waiting in queue..."` at `5%`.
  * `status === 'scraping'`: if `scrape.total > 0`, sets progress bar to `Math.min(95, Math.round((scrape.current / scrape.total) * 100))%` and `"Extracting ${scrape.current} / ${scrape.total} subscriptions..."`; if `scrape.total === null`, shows `"Extracting ${scrape.current} subscriptions..."`.
  * `status === 'ready'`: clears interval, fetches full `GET /api/session/${sessionId}`, renders subscription cards.
  * `status === 'error'` or `!res.ok` (`404`/`5xx`): clears interval immediately (no infinite `404` polling) and shows the specific error toast/message.
* **Enrichment Polling (`GET /api/session/${sessionId}?summary=1` every `1000` ms)**:
  * Checks `!res.ok` and stops on `404`/`5xx` or `enrichment.mangaupdates.status === 'error'` (displaying `enrichment.mangaupdates.error` and allowing retry).
  * On `'complete'`, fetches full `GET /api/session/${sessionId}` before calling `checkReviewNeeded()`.
* **Safe DOM Rendering**:
  * Rewrites `showReviewModal()` using `document.createElement(...)` + `.textContent` instead of `innerHTML`.
  * Uses `safeHttpUrl()` (`http:` / `https:` only) and `rel="noopener noreferrer"` on all external links.

---

## 5. Security, Render Deployment & Verification

### 5.1 Security Controls
* **Proxy Awareness**: `app.set('trust proxy', 1)` in `src/server.js` so `req.ip` uses Render's `X-Forwarded-For` header.
* **Per-IP Rate Limiter (`src/middleware/rateLimit.js`)**:
  * Fixed/sliding-window Map keyed by `${bucket}:${req.ip}` with a 5-minute `.unref()` sweep timer for expired windows.
  * Limits: `POST /api/extract` (`10` req / `10` min), `POST /api/enrich` (`15` req / `10` min), `GET /api/session/:id` & `/api/download/...` (`120` req / `1` min).
  * Returns `429 { error, retryAfterSeconds }` + `Retry-After` header.
* **Payload Limits & Headers**:
  * `express.json({ limit: '64kb' })`, `express.urlencoded({ extended: false, limit: '64kb' })`.
  * Security headers middleware: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`.

### 5.2 Render & Local Configuration
* **`package.json`**:
  * Dependencies: `cheerio`, `dotenv`, `express`, `mongodb` (remove `puppeteer`).
  * `"engines": { "node": ">=18" }`.
  * `"scripts": { "start": "node src/server.js", "dev": "node --watch src/server.js", "test": "node --test" }`.
* **Render Web Service**:
  * Native Node runtime (no `Dockerfile`), Build: `npm install`, Start: `npm start`, Health Check: `/health`.
  * Env vars: `MONGODB_URI` (MongoDB Atlas with `0.0.0.0/0` network access for Render dynamic outbound IPs), optional `SCRAPE_DELAY_MS` (`500`), `SCRAPE_CONCURRENCY` (`2`), `MAX_QUEUE_DEPTH` (`20`), `DEBUG` (`false`).
* **Graceful Shutdown**: On `SIGINT`/`SIGTERM`, closes HTTP server (`server.close()`), flushes local JSON cache if dirty, and closes MongoDB (`closeStore()`).
* **Local (`start.bat`)**: Works unchanged on Windows; `npm install` finishes in seconds without downloading Chromium.

### 5.3 Automated Test Suite (`node --test`)
Uses Node's built-in `node:test` and `node:assert/strict` with injected `{ fetchImpl, sleepImpl }` hooks (no global monkey-patching, zero extra dev dependencies):

1. **`test/http.test.js`**:
   * `parseRetryAfter`: integer seconds, valid future/past HTTP-dates, invalid/missing fallback.
   * `detectUpstreamBlock`: `401`, `403`, Cloudflare `"Just a moment..."` and `"Attention Required"` HTML titles.
   * `fetchWithRetry`: retries `503` up to `maxRetries = 3` then resolves; retries short `429` (`Retry-After: 1`); trips cooldown & throws `RateLimitError` immediately on long `429` (`Retry-After: 120`); fails fast on `403`; respects `timeoutMs`.
2. **`test/scraper.test.js`**:
   * `normalizeProfileUrl`: standard URL, missing `https://`, `www.`, `/profiles/subscriptions`, query params; rejects non-WeebCentral domains and malformed user paths.
   * `scrapeSubscriptions` (fixtures modeled on the real WeebCentral HTML snapshot):
     * Multi-page HTMX `hx-get` pagination (`&amp;` unescaping, relative URL resolution, deduplication, `onProgress(current, total)`).
     * `PrivateProfileError` on `[x-show="private_tab"]` / `"This section is private"`.
     * `Subscriptions (0)` fast path returning `[]` with only 1 HTTP request.
     * `ProfileNotFoundError` on `404` or redirect to `/`.
     * Mid-pagination `500`/`429` error rejecting rather than returning truncated results.
     * Infinite-loop guard stopping when `hx-get` equals `nextUrl`.
3. **`test/enricher.test.js`**:
   * Exact match vs Jaccard/Levenshtein fuzzy scoring vs `-0.5` penalty (`Doujinshi`/`Anthology`/`Novel`) vs `< 0.4` cutoff.
   * Non-ASCII title (`"東京喰種"`) does not falsely exact-match `""`.
   * Bounded `429` retry cap and throttled `onProgress`.
4. **`test/store.test.js`**:
   * Memory-mode session creation, `?summary=1` projection, `rejectSessionMatches`, TTL expiry cleanup, and debounced atomic JSON cache writes in a temp directory (never modifying the repo's `cache_mangaupdates.json`).
5. **`test/server.test.js`**:
   * Boots Express app on ephemeral port `0` with injected mock scraper/enricher:
     * Happy path: `POST /api/extract` (`202` + UUID) → `GET /api/session/:id?summary=1` → full `GET /api/session/:id` → `POST /api/enrich` → `POST /api/update` → `GET /api/download/:id/muTxt` & `plainTxt` (verifying `Content-Disposition` and `X-Content-Type-Options: nosniff`).
     * Error paths: invalid URL (`400`), malformed UUID (`400`), expired/missing session (`404`), enrich before scrape ready (`409`), retry enrich after `'error'` (`202`), invalid `rejectedIndices` (`400`), per-IP rate limit (`429` + `Retry-After`), and `GET /health` (`200`).
