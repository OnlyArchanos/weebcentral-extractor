# Design Spec: Direct-HTTP Scraper, Unified Store, and Render Production Upgrade

**Date:** 2026-12-16  
**Project:** `weebcentral-extractor`  
**Status:** Approved for Spec Review

---

## 1. Goal & Scope

Upgrade `weebcentral-extractor` so it works seamlessly both **locally** (via `start.bat` with zero external setup) and as a **public hosted website on Render** (Node Web Service + MongoDB Atlas), without requiring end users to install Node.js, browser extensions, or paste cookies.

### Core Outcomes
1. **Replace Puppeteer with direct HTTP `fetch` + `cheerio`**: Eliminate Chromium (~300 MB build artifact, 400+ MB runtime RAM) while cutting scrape duration from minutes to seconds.
2. **Adopt resilient HTMX & rate-limit patterns**: Follow server-provided `hx-get` URLs, inspect preflight HTML for private profiles and total subscription counts, fail fast on `401`/`403`/Cloudflare blocks, and enforce shared `Retry-After` cooldowns.
3. **Unify persistence (`MongoDB` + local fallback)**: Store both the MangaUpdates match cache (`mu_cache`) and active extraction/enrichment `sessions` in MongoDB (1-hour TTL) when `MONGODB_URI` is set, with clean in-memory + debounced JSON fallback locally.
4. **Harden for public multi-user traffic**: UUID session IDs, XSS-safe DOM rendering, proxy-aware per-IP rate limiting, bounded scrape queue concurrency, real progress tracking, and automated `node --test` coverage.

### Non-Goals
* Authenticated / private WeebCentral scraping via user cookies or Selenium (public profiles only).
* Multi-instance distributed queueing via Redis/BullMQ (single-instance bounded in-process queue + MongoDB store is sufficient and keeps local `start.bat` zero-config).

---

## 2. Architecture & Component Boundaries

```text
Browser SPA (public/)
   │
   ▼  HTTP JSON + /health + per-IP rate limiter (trust proxy = 1)
Express Server (src/server.js)
   ├──► Unified Store (src/utils/store.js)
   │       ├── MongoDB mode (MONGODB_URI): `mu_cache` + `sessions` (1h TTL index)
   │       └── Local mode (no URI): in-memory `sessions` Map + debounced `cache_mangaupdates.json`
   ├──► Bounded Scrape Queue (src/queue.js: concurrency = 2, maxPending = 20)
   │       └──► Scraper (src/utils/scraper.js + cheerio) ──► http.js ──► weebcentral.com
   ├──► Enricher (src/utils/enricher.js) ───────────────────► http.js ──► api.mangaupdates.com
   └──► Exporters (src/exporters/mangaupdates.js)
```

### 2.1 `src/utils/http.js` — Upstream HTTP Client & Cooldown Gate
Centralizes all outbound requests for two named upstreams (`"weebcentral"` and `"mangaupdates"`):
* **Cooldown state**: Tracks `{ weebcentral: 0, mangaupdates: 0 }` (`retryAtMs`).
  * `parseRetryAfter(headerValue, fallbackMs = 60_000)`: Parses integer seconds (e.g. `"30"`) or RFC HTTP-dates (`Date.parse`), clamping to `>= Date.now()`. Falls back to `Date.now() + fallbackMs`.
  * `tripCooldown(upstream, retryAtMs)`: Advances monotonically (`Math.max(current, retryAtMs)`).
  * `getCooldownRemainingMs(upstream)`: Returns `Math.max(0, retryAtMs - Date.now())`.
* **Block & Challenge Detection (`detectUpstreamBlock(res, bodyText)`)**:
  * On `401` or `403`, throws `UpstreamError("blocked", ...)` immediately without retrying.
  * Scans `<title>` / body snippet (case-insensitive) for Cloudflare interstitial markers (`"just a moment"`, `"attention required"`, `"access denied"`, `"cf-challenge"`) and throws `UpstreamError("blocked", ...)` immediately without retrying.
* **`fetchWithRetry(url, options)`**:
  * Accepts `{ upstream, method, headers, body, timeoutMs = 15_000, maxRetries = 3, baseDelayMs = 1_000, fetchImpl = globalThis.fetch, sleepImpl = defaultDelay }`.
  * Checks `getCooldownRemainingMs(upstream)` before the first attempt; if `> 0`, throws `RateLimitError(upstream, retryAfterSeconds)` immediately.
  * Applies `AbortSignal.timeout(timeoutMs)` per attempt.
  * Retries up to `maxRetries` only on network/timeout errors, `5xx` (`500`, `502`, `503`, `504`), or short `429`s (`retryAfterMs <= 10_000`).
  * On a `429` with `retryAfterMs > 10_000` or exhausted retries, calls `tripCooldown(upstream, retryAtMs)` and throws `RateLimitError(upstream, retryAfterSeconds)`.
  * Backoff per attempt: `Math.min(15_000, baseDelayMs * (2 ** attempt)) + Math.random() * 500`.

### 2.2 `src/utils/scraper.js` — Preflight & HTMX Paginator (`cheerio`)
* **`normalizeProfileUrl(rawInput)`**:
  * Trims whitespace and prepends `https://` if scheme is omitted.
  * Validates via `new URL(...)` that hostname is `weebcentral.com` or `www.weebcentral.com` and pathname matches `^/users/([A-Za-z0-9_-]+)/profiles(/.*)?$`.
  * Returns `{ userId, profileUrl: "https://weebcentral.com/users/${userId}/profiles" }` or throws `ValidationError`.
* **`scrapeSubscriptions(userId, { onProgress, delayMs, maxPages, fetchImpl, sleepImpl })`**:
  * Defaults: `delayMs = Number(process.env.SCRAPE_DELAY_MS) || 500`, `maxPages = 500` (supports up to 6,000 items at 12 per page).
  * **Stage A — Preflight (`GET https://weebcentral.com/users/${userId}/profiles`)**:
    * Sends standard browser `Accept: text/html,application/xhtml+xml` and Windows Chrome `User-Agent`.
    * Checks `res.status === 404` (`ProfileNotFoundError`) and verifies `new URL(res.url).pathname` starts with `/users/${userId}/profiles` (catches silent redirects to `/` or `/login`).
    * Runs `detectUpstreamBlock(res, html)`.
    * Loads HTML with `cheerio`:
      * Looks for `button[hx-get*="/profiles/subscriptions"]`.
      * If missing and the page contains `"This section is private"` or `[x-show="private_tab"]` privacy text, throws `PrivateProfileError`.
      * Parses `Subscriptions (N)` for `expectedTotal` (integer or `null`). If `expectedTotal === 0`, returns `[]` immediately without hitting `/profiles/subscriptions`.
      * Extracts initial `nextUrl` from the button's `hx-get` resolved against `https://weebcentral.com` (fallback: `https://weebcentral.com/users/${userId}/profiles/subscriptions?limit=12&offset=0`).
  * **Stage B — Sequential HTMX Pagination (`page = 1..maxPages`)**:
    * Fetches `nextUrl` with HTMX headers (`HX-Request: true`, `HX-Target: profile-content`, `Referer`, `HX-Current-URL`, `Sec-Fetch-Dest: empty`, `Sec-Fetch-Mode: cors`, `Sec-Fetch-Site: same-origin`) via `fetchWithRetry`.
    * Checks response fragment for `"This section is private"` (`PrivateProfileError`).
    * Parses `a[href*="/series/"]` cards:
      * `link`: `new URL(a.attr("href"), ORIGIN).href`.
      * `img`: `a.find("img").first()`; reads `alt`, skips empty/`Logo`/`avatar` or missing `cover`, strips `/\s+cover$/i` to derive `title`.
      * `imageUrl`: `img.attr("src") || img.attr("data-src") || a.find("source").first().attr("srcset") || null`.
      * Deduplicates by `link || title.toLowerCase()` while preserving DOM order.
    * Invokes `onProgress(subscriptions.length, expectedTotal)`.
    * Finds the `"View More"` `<button>` with `[hx-get]`:
      * Absent → pagination complete (`break`).
      * Resolves `foundNext = new URL(btn.attr("hx-get"), ORIGIN).href` (`cheerio` automatically unescapes `&amp;` → `&`).
      * `foundNext === nextUrl` → stop (`break`, infinite-loop guard).
    * Sleeps `delayMs + Math.random() * (delayMs * 0.4)` before the next page.

### 2.3 `src/utils/store.js` — Unified MongoDB / Local Persistence
Replaces `src/utils/cache.js` and the in-memory `sessions` `Map` in `src/server.js`:
* **MongoDB Mode (`MONGODB_URI` set and connected)**:
  * Opens a single shared `MongoClient` at startup (`initStore()`).
  * Uses two collections in the URI's database:
    * `mu_cache`: `{ _id: normalizedTitle, value, updatedAt }`.
    * `sessions`: `{ _id: uuid, ... }` with TTL index `{ expiresAt: 1 }, { expireAfterSeconds: 0 }`.
* **Local Fallback Mode (`MONGODB_URI` unset or connection fails)**:
  * `sessions`: in-memory `Map` swept every 10 minutes (with `.unref()`) for `expiresAt <= Date.now()`.
  * `mu_cache`: loads `cache_mangaupdates.json` (or configurable `cacheFilePath` for tests) into a `Map`; debounces writes with `fs.promises.writeFile` (2-second delay, atomic temp-file write + rename) and performs a final flush in `closeStore()` on `SIGINT`/`SIGTERM`.
* **Public API**:
  * `initStore({ mongoUri, cacheFilePath })`, `closeStore()`, `getStoreMode()`, `pingStore()`.
  * `getCachedMatch(title)`, `setCachedMatch(title, match)`.
  * `createSession({ userId })`, `getSession(sessionId, { summary })`, `updateSession(sessionId, patch)`, `rejectSessionMatches(sessionId, indices)`.
  * Every read/update on an active session refreshes `expiresAt = new Date(Date.now() + 3_600_000)` (sliding 1-hour lifetime).

### 2.4 `src/queue.js` — Bounded In-Process Scrape Queue
* Configurable `SCRAPE_CONCURRENCY` (default `2`) and `MAX_QUEUE_DEPTH` (default `20`).
* Holds lightweight `{ sessionId, userId }` tasks in a FIFO array alongside an `activeCount` counter—never duplicating subscription arrays in a separate `jobs` `Map`.
* `enqueue({ sessionId, userId })`: Returns `false` when `pending.length >= maxPending` (mapped to HTTP `503`). Otherwise appends and calls `_drain()`.
* `_drain()`: Launches tasks up to `concurrency`, updates session status (`"scraping"` → `"ready"` or `"error"`), throttles `scrape` progress updates to at most once every `1_000` ms, and always flushes the terminal state in `try/finally` before draining the next item.

### 2.5 `src/utils/enricher.js` & `src/exporters/mangaupdates.js`
* **`enricher.js`**:
  * Preserves the existing Jaccard + Levenshtein similarity calculation and `Doujinshi`/`Anthology`/`Novel` `-0.5` type penalty.
  * Fixes the non-ASCII exact-match bug: `if (normalizedSearch && (normalizedResult === normalizedSearch || normalizedHit === normalizedSearch))` so non-Latin titles (which normalize to `""`) never falsely match empty strings.
  * Routes MangaUpdates `POST https://api.mangaupdates.com/v1/series/search` calls through `http.js` (bounded retries + `Retry-After` cooldown), keeping `CONCURRENCY = 2` and the `500` ms synchronous slot reservation.
  * Throttles `onProgress(current, total)` writes to `store.js` to at most once every `1_000` ms while flushing `"complete"` or `"error"` immediately.
* **`exporters/mangaupdates.js`**: Kept intact (`exportToMUTxt`, `exportToPlainTxt`).

---

## 3. Data Flow, API Contracts & Error Handling

### 3.1 Unified Session Document Schema
```json
{
  "_id": "550e8400-e29b-41d4-a716-446655440000",
  "userId": "KdDp1vJGRGTG2gRqorwEaIokYnl1",
  "status": "queued | scraping | ready | enriching | complete | error",
  "scrape": {
    "current": 0,
    "total": null
  },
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
  "createdAt": "2026-12-16T02:00:00.000Z",
  "expiresAt": "2026-12-16T03:00:00.000Z"
}
```

### 3.2 HTTP Endpoints

| Endpoint | Request | Behavior & Responses |
|---|---|---|
| `POST /api/extract` | `{ "profileUrl": "..." }` | 1. Per-IP limiter → `429` + `Retry-After`<br>2. WeebCentral cooldown active → `429` + `Retry-After`<br>3. `normalizeProfileUrl()` → `400` if invalid<br>4. Queue full (`>= 20` pending) → `503`<br>5. Creates UUID session (`status: "queued"`), enqueues, returns `202 { success: true, sessionId }`. |
| `GET /api/session/:sessionId` | `?summary=1` (optional) | Invalid UUID → `400`; missing/expired → `404`.<br>With `?summary=1`: returns `{ status, userId, scrape, enrichment, error, count }` without `subscriptions`.<br>Without `summary=1`: returns full session including `subscriptions`. |
| `POST /api/enrich` | `{ "sessionId": "...", "target": "mangaupdates" }` | Invalid UUID → `400`; missing session → `404`; `target !== "mangaupdates"` → `400`; scrape not ready (`queued`/`scraping`/`error`) → `409`.<br>If enrichment is `"enriching"` or `"complete"`, returns `200 { success: true, status }`.<br>If `"idle"` **or `"error"`**, checks MangaUpdates cooldown (`429` if active), starts background enrichment, returns `202 { success: true, status: "started" }`. |
| `POST /api/update` | `{ "sessionId": "...", "rejectedIndices": number[] }` | Invalid UUID or non-integer/out-of-bounds indices → `400`; missing session → `404`. Calls `store.rejectSessionMatches()` to reset `mu_id: null`, `mu_title: sub.title`, `mu_url: null`, `mu_year: null`, `mu_score: 0`, `mu_match_type: "none"`. Returns `200 { success: true }`. |
| `GET /api/download/:sessionId/:format` | `format`: `muTxt` \| `plainTxt` | Invalid UUID → `400`; missing session → `404`; invalid format → `400`. Sanitizes `userId` in `Content-Disposition`, sets `X-Content-Type-Options: nosniff`, returns `text/plain`. |
| `GET /health` | — | Runs `pingStore()`; returns `200 { ok: true, store: "mongo" | "memory" }` (or `503` if MongoDB ping fails). |

### 3.3 Failure & Edge-Case Matrix

| Condition | Backend Behavior | Frontend UI Behavior |
|---|---|---|
| **Private WeebCentral profile** | Preflight throws `PrivateProfileError`; session `status: "error"`. | Displays clear prompt to set WeebCentral profile to Public and retry. |
| **0 subscriptions** | Preflight detects `Subscriptions (0)` and sets `status: "ready"`, `subscriptions: []`. | Shows `0` found cleanly without pagination requests. |
| **Non-existent user (`404` / redirect)** | Preflight throws `ProfileNotFoundError`; session `status: "error"`. | Displays profile-not-found error asking user to check URL. |
| **Mid-pagination failure** | Marks session `status: "error"` (never returns a truncated list as complete). | Displays exact progress reached and error message so user can retry. |
| **Cloudflare `403` / challenge page** | `http.js` fails fast (`UpstreamError`), no retry storm. | Tells user WeebCentral temporarily blocked the request. |
| **`429` Rate Limit (`WeebCentral` or `MangaUpdates`)** | `http.js` parses `Retry-After` and trips shared upstream cooldown. | Returns `retryAfterSeconds`; UI displays wait countdown instead of hammering. |
| **Session expired (`404` during poll)** | `GET /api/session/:id` returns `404`. | Polling stops immediately (`clearInterval`) and prompts user to re-extract. |
| **Enrichment failure** | Sets `enrichment.mangaupdates.status = "error"` while keeping `subscriptions` intact. | Allows retrying **Verify with MangaUpdates** or exporting `plainTxt`. |

---

## 4. Security, Render Deployment & Testing

### 4.1 Security Hardening
* **XSS & Safe URLs (`public/app.js`, `public/index.html`)**:
  * Rewrite `showReviewModal()` using `document.createElement` + `.textContent` instead of `innerHTML` string interpolation.
  * Validate external URLs (`sub.link`, `sub.mu_url`) with `safeHttpUrl()` (`http:` / `https:` only) and add `rel="noopener noreferrer"` on all `target="_blank"` anchors.
* **Request Bounds & Headers (`src/server.js`)**:
  * `express.json({ limit: '64kb' })` and `express.urlencoded({ extended: false, limit: '64kb' })`.
  * Validate UUID v4 format on all `sessionId` parameters before hitting the store.
  * Set `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and `Referrer-Policy: no-referrer`.
* **Proxy-Aware Per-IP Rate Limiting**:
  * `app.set('trust proxy', 1)` so `req.ip` uses Render's `X-Forwarded-For` header.
  * Windowed IP limiter (with `.unref()` cleanup timer):
    * `POST /api/extract`: `10` req / `10` min per IP.
    * `POST /api/enrich`: `15` req / `10` min per IP.
    * `GET /api/session/:id` & `/api/download/...`: `120` req / `1` min per IP.

### 4.2 Render Deployment & Local Compatibility
* **`package.json`**: Remove `puppeteer`, add `cheerio`, set `"engines": { "node": ">=18" }`, and add `"test": "node --test"`.
* **Render Web Service**:
  * **Environment**: Native Node (no `Dockerfile`).
  * **Build**: `npm install` | **Start**: `npm start` | **Health Check**: `/health`.
  * **Env Vars**: `MONGODB_URI` (MongoDB Atlas with network access allowing Render dynamic outbound IPs), optional `SCRAPE_DELAY_MS` (`500`), `SCRAPE_CONCURRENCY` (`2`), `MAX_QUEUE_DEPTH` (`20`), `DEBUG` (`false`).
* **Graceful Shutdown**: On `SIGINT` / `SIGTERM`, stop accepting new HTTP requests (`server.close()`), flush dirty local JSON cache (in local mode), and close MongoDB via `closeStore()`.
* **Local (`start.bat`)**: Continues working unchanged on Windows without MongoDB installed.

### 4.3 Automated Verification (`node --test`)
Using Node's built-in `node:test` and `node:assert/strict` with injected `{ fetchImpl, sleepImpl }` hooks for deterministic, offline, sub-second execution:
1. **`test/http.test.js`**: `parseRetryAfter` (seconds, HTTP-dates, fallback), `detectUpstreamBlock` (`401`/`403`, Cloudflare titles), `fetchWithRetry` (backoff on `503`, short `429` retry, long `429` tripping cooldown, fail-fast `403`, timeout).
2. **`test/scraper.test.js`**: `normalizeProfileUrl` variants/rejections, multi-page HTMX `hx-get` pagination (`&amp;` decoding, relative resolution, deduplication, `onProgress`), `PrivateProfileError`, `Subscriptions (0)` fast path, `404`/redirect handling, mid-pagination rejection, and `nextUrl === currentUrl` loop guard.
3. **`test/enricher.test.js`**: Exact vs fuzzy Jaccard/Levenshtein vs `-0.5` type penalty vs `< 0.4` cutoff, non-ASCII empty-string exact-match guard, bounded `429` retry cap, and throttled `onProgress`.
4. **`test/store.test.js`**: Memory-mode sessions, `?summary=1`, `rejectSessionMatches`, TTL expiry sweep, and debounced JSON cache writes in a temp directory.
5. **`test/server.test.js`**: End-to-end Express app routes on ephemeral port `0` (`POST /api/extract` → `GET /api/session/:id?summary=1` → full `GET /api/session/:id` → `POST /api/enrich` → `POST /api/update` → `GET /api/download/:id/muTxt` & `plainTxt`, plus `400`/`404`/`409`/`429` and `/health`).
