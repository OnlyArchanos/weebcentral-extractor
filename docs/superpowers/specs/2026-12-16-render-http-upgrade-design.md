# Design Spec: Direct-HTTP Scraper, Unified Store, and Render Production Upgrade

**Date:** 2026-12-16  
**Project:** `weebcentral-extractor`  
**Status:** Ready for Spec Review

---

## 1. Goal & Scope

Upgrade `weebcentral-extractor` so the same Node.js ESM codebase runs reliably both **locally on Windows** (via `start.bat` with zero external setup) and as a **public hosted website on Render** (native Node Web Service + MongoDB Atlas), requiring zero technical setup from end users.

### Core Outcomes
1. **Replace Puppeteer with direct HTTP `fetch` + `cheerio`**: Eliminate `puppeteer` (~300 MB Chromium binary, 400+ MB runtime RAM) and scrape WeebCentral's HTMX HTML endpoints directly in seconds.
2. **Adopt resilient HTMX & anti-block mechanics**: Run a preflight check on the profile page (private-profile detection, `Subscriptions (N)` count, redirect check), follow server-provided `hx-get` URLs, apply bounded exponential backoff + jitter, fail fast on `401`/`403`/Cloudflare interstitials, and enforce shared `Retry-After` cooldowns.
3. **Unify persistence (`MongoDB` + local fallback)**: Store both `mu_cache` and active `sessions` (1-hour sliding TTL) in MongoDB when `MONGODB_URI` is set, with in-memory `sessions` + debounced atomic `cache_mangaupdates.json` writes locally.
4. **Harden for public multi-user traffic**: UUID v4 session IDs, XSS-safe DOM rendering, proxy-aware per-IP rate limiting (`trust proxy = 1`), bounded scrape queue concurrency, real progress reporting, and automated `node --test` coverage.

### Non-Goals
* Authenticated/private scraping using user cookies or Selenium (public profiles only).
* Multi-instance distributed queueing via Redis/BullMQ (single-instance bounded queue + MongoDB store meets Render needs while keeping `start.bat` zero-config).

---

## 2. Complete File Inventory

| File | Action | Responsibility |
|---|---|---|
| `package.json` | Modify | Remove `puppeteer`; add `cheerio`; add `engines.node: ">=18"` and `"test": "node --test"` |
| `src/utils/errors.js` | Create | Typed operational `AppError` hierarchy for clean HTTP & session error mapping |
| `src/utils/http.js` | Create | `fetchWithRetry`, `parseRetryAfter`, `detectUpstreamBlock`, and shared upstream cooldown state |
| `src/utils/store.js` | Create | Unified MongoDB + local fallback store for `mu_cache` and `sessions` (replaces `cache.js`) |
| `src/utils/cache.js` | Delete | Superseded by `src/utils/store.js` |
| `src/utils/scraper.js` | Rewrite | Pure `fetch` + `cheerio` preflight and HTMX pagination scraper |
| `src/utils/enricher.js` | Modify | Wire to `http.js` + `store.js`, fix non-ASCII exact match edge case, throttle progress writes |
| `src/utils/logger.js` | Modify | Keep all existing log methods; add `log.http(msg)` gated by `DEBUG=true` |
| `src/exporters/mangaupdates.js` | Preserve | Unchanged (`toBase36`, `toSlug`, `exportToMUTxt`, `exportToPlainTxt`) |
| `src/queue.js` | Rewrite | Bounded FIFO scrape queue (`createScrapeQueue`) + `createProgressThrottler` |
| `src/middleware/rateLimit.js` | Create | Proxy-aware sliding/fixed-window per-IP rate limiter middleware |
| `src/server.js` | Rewrite | Remove Puppeteer; export `createApp(deps)` + `startServer()`, security headers, routes, `/health`, `SIGINT`/`SIGTERM` |
| `public/index.html` | Modify | Add `rel="noopener noreferrer"` to guide links; clean progress/error display hooks |
| `public/app.js` | Rewrite | Unified `/api/session/:id` polling, real scrape progress, XSS-safe review modal, error handling |
| `public/styles.css` | Modify | Preserve dark theme; add styling for status/error feedback and retry state if needed |
| `start.bat` | Preserve | Compatible as-is (`npm install` + `node src/server.js`) |
| `README.md` | Modify | Document new env vars (`SCRAPE_DELAY_MS`, `SCRAPE_CONCURRENCY`, `MAX_QUEUE_DEPTH`) & Render setup |
| `test/*.test.js` | Create | 5 `node --test` suites (`http`, `scraper`, `enricher`, `store`, `server`) |

---

## 3. Detailed Module & Function Specifications

### 3.1 `src/utils/errors.js`
Base class and typed subclasses used across `http.js`, `scraper.js`, `enricher.js`, `queue.js`, and `server.js`:

* **`class AppError extends Error`**:
  * `constructor(message, { code, httpStatus = 500, retryAfterSeconds = null } = {})`
  * Sets `this.name = this.constructor.name`, `this.code`, `this.httpStatus`, `this.retryAfterSeconds`.
* **`ValidationError(message)`**: `code = 'validation_error'`, `httpStatus = 400`.
* **`ProfileNotFoundError(message = 'WeebCentral profile not found. Check the URL and try again.')`**: `code = 'profile_not_found'`, `httpStatus = 404`.
* **`PrivateProfileError(message = 'This WeebCentral profile or its subscriptions are Private. Set your profile to Public and try again.')`**: `code = 'private_profile'`, `httpStatus = 403`.
* **`UpstreamBlockedError(upstream, status, message)`**: `code = 'upstream_blocked'`, `httpStatus = 502`, stores `this.upstream`, `this.status`.
* **`RateLimitError(upstream, retryAfterSeconds, message)`**: `code = 'rate_limited'`, `httpStatus = 429`, stores `this.upstream`, `this.retryAfterSeconds`.
* **`UpstreamHttpError(upstream, status, message)`**: `code = 'upstream_http_error'`, `httpStatus = 502`, stores `this.upstream`, `this.status`.

---

### 3.2 `src/utils/logger.js`
Preserves all existing exports and terminal formatting:
* Exports named `banner(title, subtitle = '')`, `divider(label = '')`, and default `log` object:
  * User-facing (always printed): `log.step`, `log.ok`, `log.warn`, `log.error`.
  * Debug-only (`process.env.DEBUG === 'true'`): `log.debug`, `log.cache`, `log.match`, `log.scrape`, `log.queue`, `log.server`, plus **`log.http(msg)`** (`     [http] ${msg}`).

---

### 3.3 `src/utils/http.js`
Centralized HTTP client with upstream-scoped cooldowns, Cloudflare block detection, and bounded retries.

* **Module State**: `const cooldowns = { weebcentral: 0, mangaupdates: 0 };`
* **`defaultDelay(ms)`**: Returns `new Promise(resolve => setTimeout(resolve, ms))`.
* **`parseRetryAfter(headerValue, fallbackMs = 60_000)`**:
  * If `!headerValue`: returns `Date.now() + fallbackMs`.
  * Trims string; if `/^\d+$/.test(trimmed)`: returns `Date.now() + Number(trimmed) * 1000`.
  * Else computes `const parsed = Date.parse(trimmed)`; if `!Number.isNaN(parsed)`, returns `Math.max(Date.now(), parsed)`.
  * Else returns `Date.now() + fallbackMs`.
* **`getCooldownRemainingMs(upstream)`**: Returns `Math.max(0, (cooldowns[upstream] || 0) - Date.now())`.
* **`tripCooldown(upstream, retryAtMs)`**: Sets `cooldowns[upstream] = Math.max(cooldowns[upstream] || 0, retryAtMs)`.
* **`resetCooldowns()`**: Resets `cooldowns.weebcentral = 0` and `cooldowns.mangaupdates = 0` (for tests).
* **`extractHtmlTitle(html)`**: Scans first `4096` chars for `/<title[^>]*>([\s\S]*?)<\/title>/i`; returns trimmed lowercase title or `""`.
* **`detectUpstreamBlock(upstream, status, bodyText = '')`**:
  * If `status === 401 || status === 403`: throws `new UpstreamBlockedError(upstream, status, `${upstream} returned HTTP ${status} (access blocked or anti-bot challenge).`)`.
  * Checks `extractHtmlTitle(bodyText)` and `bodyText.slice(0, 4096).toLowerCase()` against markers `['just a moment', 'attention required', 'access denied', 'cf-challenge', 'verify you are human']`. If any match, throws `new UpstreamBlockedError(upstream, status, `${upstream} returned an anti-bot challenge page.`)`.
* **`fetchWithRetry(url, options = {})`**:
  * Params: `{ upstream, method = 'GET', headers = {}, body, timeoutMs = 15_000, maxRetries = 3, baseDelayMs = 1_000, fetchImpl = globalThis.fetch, sleepImpl = defaultDelay }`.
  * Pre-flight check: `const remaining = getCooldownRemainingMs(upstream);` — if `remaining > 0`, throws `new RateLimitError(upstream, Math.max(1, Math.ceil(remaining / 1000)), ...)`.
  * Loop `for (let attempt = 0; attempt <= maxRetries; attempt++)`:
    1. Creates `controller = new AbortController()` and `timer = setTimeout(() => controller.abort(), timeoutMs)` (cleared in `finally`).
    2. Calls `const res = await fetchImpl(url, { method, headers, body, signal: controller.signal })` and `const text = await res.text()`.
    3. Calls `detectUpstreamBlock(upstream, res.status, text)` (never retried).
    4. If `res.status === 429`:
       * `retryAtMs = parseRetryAfter(res.headers?.get?.('retry-after'), 60_000)`.
       * `waitMs = Math.max(0, retryAtMs - Date.now())`.
       * If `waitMs <= 10_000 && attempt < maxRetries`: sleeps `waitMs + Math.random() * 250`, continues.
       * Else calls `tripCooldown(upstream, retryAtMs)` and throws `new RateLimitError(upstream, Math.max(1, Math.ceil(waitMs / 1000)), ...)`.
    5. If `res.status >= 500 && res.status <= 504`:
       * If `attempt < maxRetries`: sleeps `Math.min(15_000, baseDelayMs * (2 ** attempt)) + Math.random() * 500`, continues.
       * Else throws `new UpstreamHttpError(upstream, res.status, `${upstream} returned HTTP ${res.status}.`)`.
    6. Returns `{ status: res.status, ok: res.ok, url: res.url || url, headers: res.headers, text }`.
  * Catch block (network `TypeError` / timeout `AbortError`):
    * Re-throws `AppError` subclasses immediately.
    * If `attempt < maxRetries`: sleeps exponential backoff + jitter and retries.
    * Else throws `new UpstreamHttpError(upstream, 0, `${upstream} network error: ${err.message}`)`.

---

### 3.4 `src/utils/scraper.js`
Pure HTTP + `cheerio` scraper replacing Puppeteer.

* **Constants**:
  * `ORIGIN = 'https://weebcentral.com'`
  * `BROWSER_HEADERS`: Chrome 120 Windows `User-Agent`, `Accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8`, `Accept-Language: en-US,en;q=0.9`.
  * `HTMX_HEADERS`: Same `User-Agent`, `Accept: */*`, `Accept-Language: en-US,en;q=0.9`, `HX-Request: true`, `Sec-Fetch-Dest: empty`, `Sec-Fetch-Mode: cors`, `Sec-Fetch-Site: same-origin`.
* **`normalizeProfileUrl(rawInput)`**:
  * Validates `typeof rawInput === 'string' && rawInput.trim().length > 0`, else throws `ValidationError`.
  * Prepends `'https://'` if `!/^https?:\/\//i.test(trimmed)`.
  * Parses `new URL(candidate)` (catches `TypeError` → `ValidationError`).
  * Verifies `hostname === 'weebcentral.com' || hostname === 'www.weebcentral.com'`.
  * Matches `url.pathname` against `/^\/users\/([A-Za-z0-9_-]+)\/profiles(?:\/.*)?$/`.
  * Returns `{ userId: match[1], profileUrl: `${ORIGIN}/users/${match[1]}/profiles` }`.
* **`extractUserId(url)`**: Helper returning `normalizeProfileUrl(url).userId` (or `null` on invalid input).
* **`firstSrcsetUrl(srcset)`**: Returns `(srcset || '').split(',')[0].trim().split(/\s+/)[0] || null`.
* **`parsePreflight(html, userId)`**:
  * Loads `html` via `cheerio.load(html)`.
  * Finds subscription tab buttons: `$('button[hx-get*="/profiles/subscriptions"]')`.
  * Checks privacy text: `$('[x-show="private_tab"]').text().includes('This section is private')` or `html.includes('This section is private')`.
  * If no subscriptions button is found:
    * If privacy text is present (or a valid profile shell exists without a subscriptions button), throws `PrivateProfileError`.
    * Otherwise throws `UpstreamHttpError('weebcentral', 200, 'Unexpected profile page markup: Subscriptions tab not found.')`.
  * Iterates matched subscription buttons to find `/Subscriptions\s*\((\d+)\)/i`; sets `expectedTotal = Number(match[1])` or `null`.
  * Resolves `rawHxGet = subBtn.first().attr('hx-get')`; sets `nextUrl = rawHxGet ? new URL(rawHxGet, ORIGIN).href : `${ORIGIN}/users/${userId}/profiles/subscriptions?limit=12&offset=0``.
  * Returns `{ expectedTotal, nextUrl }`.
* **`parseSubscriptionsFragment(html, seenKeys)`**:
  * Loads `html` via `cheerio.load(html)`.
  * Iterates `$('a[href*="/series/"]')`:
    * Reads `href = el.attr('href')`; skips if missing; resolves `link = new URL(href, ORIGIN).href`.
    * Finds `img = el.find('img').first()`; reads `alt = (img.attr('alt') || '').trim()`.
    * Skips if `!alt || alt.includes('Logo') || alt.includes('avatar') || !alt.toLowerCase().includes('cover')`.
    * `title = alt.replace(/\s+cover$/i, '').trim()`; skips if empty.
    * `imageUrl = img.attr('src') || img.attr('data-src') || firstSrcsetUrl(el.find('source').first().attr('srcset')) || null`.
    * `uniqueKey = link || title.toLowerCase()`; if `seenKeys.has(uniqueKey)` skips, else adds to `seenKeys` and pushes `{ title, imageUrl, link, source: 'WeebCentral' }`.
  * Finds next button: `$('button[hx-get]').filter((_, b) => $(b).text().trim().toLowerCase().includes('view more')).first()`.
  * `nextUrl = viewMoreBtn.length ? new URL(viewMoreBtn.attr('hx-get'), ORIGIN).href : null`.
  * Returns `{ items, nextUrl }`.
* **`scrapeSubscriptions(userId, options = {})`**:
  * Params: `{ onProgress, delayMs = Number(process.env.SCRAPE_DELAY_MS) || 500, maxPages = 500, fetchImpl, sleepImpl = defaultDelay }`.
  * Stage A (Preflight): `GET ${ORIGIN}/users/${userId}/profiles` via `fetchWithRetry` (`BROWSER_HEADERS`). Validates `res.status !== 404`, final URL pathname starts with `/users/${userId}/profiles`, `res.ok`. Calls `parsePreflight(res.text, userId)`. If `expectedTotal === 0`, calls `onProgress?.(0, 0)` and returns `[]`.
  * Stage B (Pagination loop `page = 1..maxPages`):
    * Calls `fetchWithRetry(currentUrl, { upstream: 'weebcentral', headers: { ...HTMX_HEADERS, Referer: profileUrl, 'HX-Current-URL': profileUrl, ...(page === 1 ? { 'HX-Target': 'profile-content' } : {}) }, fetchImpl, sleepImpl })`.
    * Checks `!res.ok` → `UpstreamHttpError`.
    * Checks `res.text.includes('This section is private')` → `PrivateProfileError`.
    * Appends `items` from `parseSubscriptionsFragment(res.text, seenKeys)` into `subscriptions`.
    * Calls `onProgress?.(subscriptions.length, expectedTotal)`.
    * Breaks if `!nextUrl || nextUrl === currentUrl`.
    * Sets `currentUrl = nextUrl` and awaits `sleepImpl(delayMs + Math.random() * (delayMs * 0.4))`.
  * Returns `subscriptions`.

---

### 3.5 `src/utils/store.js`
Unified persistence layer replacing `src/utils/cache.js` and the `sessions` `Map` in `src/server.js`.

* **Constants & Internal State**:
  * `SESSION_TTL_MS = 3_600_000` (1 hour sliding), `MEMORY_SWEEP_MS = 600_000` (10 min), `CACHE_DEBOUNCE_MS = 2_000`.
  * `mode`: `'mongo' | 'memory'`, `dbClient`, `db`, `cacheCol`, `sessionsCol`.
  * Local state: `localCache = new Map()`, `memorySessions = new Map()`, `cacheDirty = false`, `flushTimer = null`, `sweepTimer = null`, `writeChain = Promise.resolve()`, `resolvedCachePath`.
* **`normalizeCacheKey(key)`**: `String(key).toLowerCase().trim()`.
* **`initStore({ mongoUri = process.env.MONGODB_URI, cacheFilePath = DEFAULT_CACHE_FILE } = {})`**:
  * Stores `resolvedCachePath = cacheFilePath`.
  * If `mongoUri` is truthy: connects `MongoClient(mongoUri)`, obtains `db = dbClient.db()`, gets `mu_cache` and `sessions` collections, runs `await sessionsCol.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 })`, sets `mode = 'mongo'`, returns. On failure, logs warning and falls back to `'memory'`.
  * In `'memory'` mode: loads `cacheFilePath` JSON into `localCache` (`Map`) if file exists; starts `sweepTimer = setInterval(sweepExpiredMemorySessions, MEMORY_SWEEP_MS)` with `.unref()`.
* **`sweepExpiredMemorySessions()`**: Deletes entries from `memorySessions` where `doc.expiresAt.getTime() <= Date.now()`.
* **`scheduleCacheFlush()` & `flushCacheToDisk()` & `flushCacheSync()`**:
  * `scheduleCacheFlush()` sets `cacheDirty = true` and schedules a `.unref()` timeout (`2_000` ms) to run `flushCacheToDisk()`.
  * `flushCacheToDisk()` serializes via `writeChain = writeChain.then(async () => { ... })`: writes `JSON.stringify(Object.fromEntries(localCache), null, 2)` to `${resolvedCachePath}.${process.pid}.tmp` via `fs.promises.writeFile`, then `fs.promises.rename(tmp, resolvedCachePath)`, clearing `cacheDirty = false`.
  * `flushCacheSync()` writes synchronously to temp + rename during `closeStore()` if `cacheDirty` is true.
* **`closeStore()`**: Clears `flushTimer` & `sweepTimer`; awaits `writeChain`; calls `flushCacheSync()` if in `'memory'` mode; closes `dbClient` if in `'mongo'` mode; resets handles cleanly.
* **`getStoreMode()`**: Returns `'mongo'` or `'memory'`.
* **`pingStore()`**: Returns `true` in `'memory'` mode; in `'mongo'` mode executes `await db.command({ ping: 1 })` and returns `true` (or `false` on error).
* **`getCachedMatch(key)` / `setCachedMatch(key, value)`**:
  * Mongo: `findOne({ _id: normalizeCacheKey(key) })` / `updateOne({ _id }, { $set: { value, updatedAt: new Date() } }, { upsert: true })`.
  * Memory: `localCache.get(k) || null` / `localCache.set(k, value); scheduleCacheFlush();`.
* **`createSession({ userId })`**:
  * Generates `id = crypto.randomUUID()`, `now = new Date()`, `expiresAt = new Date(now.getTime() + SESSION_TTL_MS)`.
  * Document shape:
    `{ _id: id, userId, status: 'queued', scrape: { current: 0, total: null }, enrichment: { mangaupdates: { status: 'idle', current: 0, total: 0, error: null } }, subscriptions: [], error: null, errorCode: null, retryAfterSeconds: null, createdAt: now, expiresAt }`.
  * Inserts into Mongo `sessions` or `memorySessions` and returns the document.
* **`getSession(sessionId, { summary = false } = {})`**:
  * Slides `expiresAt = new Date(Date.now() + SESSION_TTL_MS)` on active sessions.
  * In `'mongo'` mode uses `findOneAndUpdate({ _id: sessionId, expiresAt: { $gt: new Date() } }, { $set: { expiresAt } }, { returnDocument: 'after' })`.
  * In `'memory'` mode checks expiration first (deletes & returns `null` if expired), updates `expiresAt`, and returns a shallow/summary projection:
    * When `summary === true`: `{ sessionId: doc._id, userId: doc.userId, status: doc.status, scrape: doc.scrape, enrichment: doc.enrichment, error: doc.error, errorCode: doc.errorCode, retryAfterSeconds: doc.retryAfterSeconds, count: doc.subscriptions.length }`.
    * When `summary === false`: returns `{ ...summaryFields, subscriptions: doc.subscriptions }`.
* **`updateSession(sessionId, patch)`**:
  * Applies flat or dot-path updates (e.g., `'enrichment.mangaupdates'`, `'scrape'`, `'status'`, `'subscriptions'`, `'error'`, `'errorCode'`, `'retryAfterSeconds'`) plus refreshed `expiresAt`.
  * Supports dot-notation in both Mongo (`$set`) and Memory mode via a small `applyPatch(target, patch)` helper so callers use one uniform syntax!
* **`rejectSessionMatches(sessionId, indices)`**:
  * Fetches session (`null` → returns `false`).
  * Validates every index in `indices` is an integer `0 <= idx < doc.subscriptions.length` (throws `ValidationError` otherwise).
  * Deduplicates indices via `new Set(indices)`.
  * Resets each rejected item's `mu_id: null`, `mu_title: sub.title`, `mu_url: null`, `mu_year: null`, `mu_score: 0`, `mu_match_type: 'none'` (using positional `$set` in MongoDB so concurrent top-level updates don't overwrite the array). Refreshes `expiresAt` and returns `true`.

---

### 3.6 `src/queue.js`
Bounded in-process FIFO scrape queue.

* **`createProgressThrottler(callback, intervalMs = 1_000)`**:
  * Returns `{ update(current, total), flush() }`.
  * Tracks `lastEmit = 0` and `latestArgs = null`.
  * `update(current, total)` invokes `callback` immediately if `Date.now() - lastEmit >= intervalMs`, otherwise stores `latestArgs` and schedules a `.unref()` timer for the remaining window.
  * `flush()` clears any pending timer and invokes `callback` immediately if `latestArgs` is buffered.
* **`createScrapeQueue({ store, scrapeFn = scrapeSubscriptions, concurrency, maxPending })`**:
  * Defaults: `concurrency = clamp(Number(process.env.SCRAPE_CONCURRENCY) || 2, 1, 5)`, `maxPending = Number(process.env.MAX_QUEUE_DEPTH) || 20`.
  * Internal state: `pending = []`, `activeCount = 0`.
  * `enqueue({ sessionId, userId })`: If `pending.length >= maxPending`, returns `false`; otherwise pushes `{ sessionId, userId }`, triggers `_drain()`, returns `true`.
  * `getStats()`: Returns `{ activeCount, pendingCount: pending.length, concurrency, maxPending }`.
  * `_drain()`:
    * While `activeCount < concurrency && pending.length > 0`:
      * `const task = pending.shift(); activeCount++;`
      * Runs async IIFE:
        1. `await store.updateSession(task.sessionId, { status: 'scraping' })`.
        2. Creates `throttler = createProgressThrottler((current, total) => store.updateSession(task.sessionId, { scrape: { current, total } }), 1_000)`.
        3. Calls `const subscriptions = await scrapeFn(task.userId, { onProgress: throttler.update })`.
        4. `await throttler.flush()`.
        5. `await store.updateSession(task.sessionId, { status: 'ready', subscriptions, scrape: { current: subscriptions.length, total: subscriptions.length }, 'enrichment.mangaupdates.total': subscriptions.length, error: null, errorCode: null, retryAfterSeconds: null })`.
        6. On error: maps `err` (`code = err.code || 'scrape_failed'`, `retryAfterSeconds = err.retryAfterSeconds ?? null`) and updates session `{ status: 'error', error: err.message, errorCode, retryAfterSeconds }`.
        7. `finally`: `activeCount--; _drain();`.

---

### 3.7 `src/utils/enricher.js`
* **`calculateSimilarity(a, b)`**: Unchanged algorithm (`normalize`, exact `1.0`, token Jaccard, Levenshtein when `Math.abs(s1.length - s2.length) < 5`, returns `levScore` when either string `< 5` chars, else `Math.max(jaccardScore, levScore)`).
* **`formatResult(record, score = 0, matchType = 'fuzzy')`**: Unchanged return shape `{ id, title, url, year, type, image, mu_score, mu_match_type }`.
* **`reserveRateLimitSlot(sleepImpl)`**: Synchronous slot reservation using `currentDelay` (starts `500` ms) and `lastRequestTime`; awaits remaining delay via `sleepImpl`. Removes unused `minDelay` and unused `queue` variables from the original file.
* **`fetchBestMangaUpdatesMatch(title, { store, fetchImpl, sleepImpl } = {})`**:
  1. Checks `await store.getCachedMatch(title)`; returns immediately on cache hit.
  2. Calls `await reserveRateLimitSlot(sleepImpl)`.
  3. Calls `fetchWithRetry('https://api.mangaupdates.com/v1/series/search', { upstream: 'mangaupdates', method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ search: title, per_page: 10 }), maxRetries: 3, fetchImpl, sleepImpl })`.
  4. If `!res.ok`: returns `null`.
  5. Parses `data = JSON.parse(res.text)`; if `!data.results?.length`, returns `null`.
  6. Exact check guarded against empty non-ASCII normalization:
     `const normalizedSearch = title.toLowerCase().replace(/[^a-z0-9]/g, '');`
     `if (normalizedSearch && (normalizedResult === normalizedSearch || normalizedHit === normalizedSearch))` → caches and returns `formatResult(result.record, 1.0, 'exact')`.
  7. Fuzzy loop with `-0.5` penalty for unexpected `Doujinshi`, `Anthology`, `Novel`; threshold `highestScore < 0.4` returns `null`; otherwise caches and returns `formatResult(bestMatch, highestScore, 'fuzzy')`.
  8. Lets `RateLimitError` and `UpstreamBlockedError` propagate up so enrichment stops cleanly instead of silently marking remaining 500 items as `'none'`! Only per-item JSON/network errors on non-critical items log and return `null`.
* **`enrichWithMangaUpdates(subscriptions, onProgress, { store, fetchImpl, sleepImpl } = {})`**:
  * Pool of `CONCURRENCY = 2`, skipping items where `sub.mu_id !== undefined`.
  * Calls `onProgress?.(processed, subscriptions.length)` after each item (caller throttles store writes).

---

### 3.8 `src/exporters/mangaupdates.js`
Preserved verbatim:
* `toBase36(id)` → `id.toString(36)`
* `toSlug(title)` → `title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)+/g, '')`
* `exportToMUTxt(subscriptions)` → filters `sub.mu_id`, formats `https://www.mangaupdates.com/series/${base36Id}/${slug}`
* `exportToPlainTxt(subscriptions)` → maps `sub.mu_title || sub.title`

---

### 3.9 `src/middleware/rateLimit.js`
Proxy-aware per-IP rate limiter (zero external dependencies):
* **`createRateLimiter({ name, windowMs, maxRequests })`**:
  * Maintains internal `buckets = new Map()` (`key = `${name}:${req.ip}`` → `{ count, resetAt }`).
  * Registers a `.unref()` sweep interval every `Math.max(60_000, Math.min(windowMs, 300_000))` ms deleting expired entries (`now >= entry.resetAt`).
  * Middleware checks `entry`:
    * If missing or `now >= entry.resetAt`: sets `{ count: 1, resetAt: now + windowMs }`, calls `next()`.
    * Else if `entry.count < maxRequests`: increments `entry.count`, calls `next()`.
    * Else: computes `retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000))`, sets `res.setHeader('Retry-After', String(retryAfterSeconds))`, returns `429 { error: 'Too many requests. Please wait before trying again.', retryAfterSeconds }`.
  * Exports `clearRateLimiters()` / `stopRateLimiterTimers()` for clean test teardown.

---

### 3.10 `src/server.js`
Structured for both production boot and isolated integration tests (`createApp` + `startServer`):

* **Helpers**:
  * `UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i`
  * `isValidUuid(id)` → `typeof id === 'string' && UUID_V4_RE.test(id)`
  * `securityHeaders(req, res, next)` → sets `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`.
* **`createApp(deps = {})`**:
  * `deps`: `{ store, queue, enrichFn = enrichWithMangaUpdates, normalizeUrlFn = normalizeProfileUrl, getCooldownMsFn = getCooldownRemainingMs, rateLimiters }`.
  * `app.set('trust proxy', 1)`.
  * Mounts `securityHeaders`, `express.json({ limit: '64kb' })`, `express.urlencoded({ extended: false, limit: '64kb' })`, `express.static(join(__dirname, '../public'))`.
  * Routes:
    * **`GET /health`**: `ok = await store.pingStore()`; returns `200 { ok: true, store: store.getStoreMode() }` or `503 { ok: false, store: store.getStoreMode() }`.
    * **`POST /api/extract`**:
      1. Rate limiter (`10` req / `10` min per IP).
      2. Checks `remainingMs = getCooldownMsFn('weebcentral')`: if `> 0`, sets `Retry-After` and returns `429 { error: 'WeebCentral is temporarily rate-limiting requests. Please try again shortly.', retryAfterSeconds }`.
      3. `const { userId } = normalizeUrlFn(req.body?.profileUrl)` (throws `ValidationError` → `400`).
      4. `const session = await store.createSession({ userId })`.
      5. `const accepted = queue.enqueue({ sessionId: session._id, userId })`. If `!accepted`, updates session to `'error'` and returns `503 { error: 'Server is busy. Please try again in a moment.' }`.
      6. Returns `202 { success: true, sessionId: session._id }`.
    * **`GET /api/session/:sessionId`**:
      1. Rate limiter (`120` req / `1` min per IP).
      2. Validates `isValidUuid(sessionId)` (`400` if invalid).
      3. `const summary = req.query.summary === '1' || req.query.summary === 'true'`.
      4. `const doc = await store.getSession(sessionId, { summary })`; `404` if null; `200` JSON otherwise.
    * **`POST /api/enrich`**:
      1. Rate limiter (`15` req / `10` min per IP).
      2. Validates `isValidUuid(sessionId)` (`400`) and `target === 'mangaupdates'` (`400`).
      3. Fetches `session = await store.getSession(sessionId)` (`404` if null).
      4. Rejects `409` if `['queued', 'scraping', 'error'].includes(session.status)`.
      5. If `session.enrichment.mangaupdates.status` is `'enriching'` or `'complete'`, returns `200 { success: true, status: session.enrichment.mangaupdates }`.
      6. Checks `remainingMs = getCooldownMsFn('mangaupdates')`: if `> 0`, sets `Retry-After` and returns `429`.
      7. Updates session: `{ status: 'enriching', 'enrichment.mangaupdates': { status: 'enriching', current: 0, total: session.subscriptions.length, error: null } }`.
      8. Launches background enrichment with throttled `onProgress` (`1_000` ms), flushing `status: 'complete'` + enriched `subscriptions` on success, or `'enrichment.mangaupdates': { status: 'error', error: err.message }` (leaving `session.status = 'ready'` so retry + `plainTxt` export remain available!) on failure.
      9. Returns `202 { success: true, status: 'started' }`.
    * **`POST /api/update`**:
      1. Validates `isValidUuid(sessionId)` (`400`) and `Array.isArray(rejectedIndices)` (`400`).
      2. Calls `const ok = await store.rejectSessionMatches(sessionId, rejectedIndices)` (`404` if `!ok`, `400` on `ValidationError`).
      3. Returns `200 { success: true }`.
    * **`GET /api/download/:sessionId/:format`**:
      1. Rate limiter (`120` req / `1` min per IP).
      2. Validates `isValidUuid(sessionId)` (`400`) and `format` in `['muTxt', 'plainTxt']` (`400`).
      3. Loads `session = await store.getSession(sessionId)` (`404` if null).
      4. Sanitizes `safeUserId = (session.userId || 'user').replace(/[^A-Za-z0-9_-]/g, '')`.
      5. Generates file via `exportToMUTxt` / `exportToPlainTxt`, sets `Content-Disposition` + `Content-Type: text/plain; charset=utf-8`, sends `200`.
    * **`GET /`**: Serves `public/index.html`.
    * **Express Error Handler**: Maps `AppError` subclasses using `err.httpStatus` (plus `Retry-After` header if `err.retryAfterSeconds`) and JSON `{ error: err.message, code: err.code, retryAfterSeconds }`; maps body-parser `entity.too.large` to `413`.
* **`startServer()`**:
  * Calls `await initStore()`.
  * Creates `queue = createScrapeQueue({ store })` and `app = createApp({ store, queue })`.
  * Starts `server = app.listen(PORT)` and prints `banner(...)`.
  * Registers `shutdown` handler on `SIGINT` and `SIGTERM`: closes HTTP server, clears rate-limiter timers, calls `await closeStore()`, exits `0`.
  * Entry-point guard (`import.meta.url` matches `process.argv[1]`): only invokes `startServer()` when run directly, never when imported in tests.

---

### 3.11 Frontend (`public/app.js`, `public/index.html`, `public/styles.css`)
* **State**: `{ sessionId: null, subscriptions: [], isExtracting: false, scrapePollTimer: null, enrichPollTimer: null }`.
* **`safeHttpUrl(raw)`**: Parses `new URL(raw)`; returns `url.href` only if `url.protocol === 'http:' || url.protocol === 'https:'`, otherwise `null`.
* **`handleExtract(e)`**:
  * Validates non-empty URL (delegates full normalization to backend or checks matching permissive regex `/^(https?:\/\/)?(www\.)?weebcentral\.com\/users\/[A-Za-z0-9_-]+\/profiles/i`), disables button, posts `POST /api/extract`.
  * On `429` / `400` / `503`: shows backend `data.error` (including retry seconds if `retryAfterSeconds` present) and restores UI.
  * On `202`: saves `state.sessionId = data.sessionId` and starts `startScrapePolling(data.sessionId)`.
* **`startScrapePolling(sessionId)` / `stopScrapePolling()`**:
  * Polls `GET /api/session/${sessionId}?summary=1` every `1000` ms.
  * On `!res.ok` (e.g. `404` session lost/expired): clears timer, resets UI, shows `"Session expired or not found. Please extract again."`.
  * Updates progress bar via `setExtractProgress(data)`:
    * `queued`: `5%`, `"Waiting in queue..."`.
    * `scraping`: if `data.scrape.total > 0`, `Math.min(95, Math.round((data.scrape.current / data.scrape.total) * 100))%` + `"Extracting ${data.scrape.current} / ${data.scrape.total} subscriptions..."`; else `40%` + `"Extracting ${data.scrape.current} subscriptions..."`.
    * `ready`: clears timer, calls `loadCompletedSession(sessionId)` (single full `GET /api/session/${sessionId}` fetch).
    * `error`: clears timer, resets UI, displays `data.error` (e.g. private profile or rate-limit message).
* **`createSubscriptionCard(subscription)`**: Uses `safeHttpUrl(subscription.imageUrl)` and `safeHttpUrl(subscription.link)` with `window.open(safeLink, '_blank', 'noopener,noreferrer')`.
* **`startEnrichment(target)` / `startEnrichPolling()` / `stopEnrichPolling()`**:
  * Posts `POST /api/enrich`; handles `429` / `409` / `!res.ok` cleanly without opening a stuck modal.
  * Polls `GET /api/session/${state.sessionId}?summary=1` every `1000` ms; stops immediately on `!res.ok` or `status === 'error'` (displaying `enrichment.mangaupdates.error` and allowing retry).
  * On `'complete'`: fetches full `GET /api/session/${state.sessionId}`, updates `state.subscriptions`, runs `checkReviewNeeded()`.
* **`showReviewModal(items)`**:
  * Rewritten completely without `innerHTML`—creates `.review-item`, checkbox, `.title-cell` (`textContent`), `.arrow-cell` (SVG via DOM or static safe icon), `.match-cell` (`<a>` with `safeHttpUrl(sub.mu_url)`, `rel="noopener noreferrer"`, `.textContent`, `.match-meta`), and `.score-cell` via `document.createElement`.
* **`public/index.html`**: Adds `rel="noopener noreferrer"` to external links (`comix.to`, `myanimelist.net`, `mangafire.to`).

---

## 4. Render Deployment & Local Execution

### 4.1 `package.json` Changes
* `dependencies`: `"cheerio": "^1.0.0"`, `"dotenv": "^17.3.1"`, `"express": "^4.22.1"`, `"mongodb": "^6.21.0"` (`puppeteer` removed).
* `engines`: `{ "node": ">=18.0.0" }`.
* `scripts`: `"start": "node src/server.js"`, `"dev": "node --watch src/server.js"`, `"test": "node --test"`.

### 4.2 Render Web Service Settings
* **Runtime**: Native Node (no `Dockerfile`).
* **Build Command**: `npm install` | **Start Command**: `npm start` | **Health Check Path**: `/health`.
* **Environment Variables**:
  * `MONGODB_URI`: MongoDB Atlas M0 connection string (network access allowing `0.0.0.0/0` for Render dynamic outbound IPs).
  * `SCRAPE_DELAY_MS` (`500`), `SCRAPE_CONCURRENCY` (`2`), `MAX_QUEUE_DEPTH` (`20`), `DEBUG` (`false`), `PORT` (Render-injected, `6767` locally).

---

## 5. Automated Verification Plan (`node --test`)

All tests run offline via `npm test` (`node --test`) using `node:assert/strict` and injected `{ fetchImpl, sleepImpl }` mocks:

1. **`test/http.test.js`**:
   * `parseRetryAfter`: integer seconds, valid future/past HTTP-date, missing/invalid fallback.
   * `detectUpstreamBlock`: `401`, `403`, Cloudflare `"Just a moment..."` and `"Attention Required"` titles.
   * `fetchWithRetry`: retries `503` up to `maxRetries` then succeeds; retries short `429` (`<= 10s`); trips cooldown and throws `RateLimitError` immediately on long `429` (`> 10s`); fails fast on `403`; respects `timeoutMs`.
2. **`test/scraper.test.js`**:
   * `normalizeProfileUrl`: valid URLs, missing scheme, `www.`, `/profiles/subscriptions`, query strings; throws `ValidationError` on invalid domains/paths.
   * `scrapeSubscriptions` (using fixture HTML matching the saved WeebCentral snapshot):
     * Multi-page HTMX pagination following `hx-get` (`&amp;` decoding, relative URL resolution, deduplication, `onProgress(current, total)`).
     * `PrivateProfileError` on `[x-show="private_tab"]` / `"This section is private"`.
     * `Subscriptions (0)` fast path (1 HTTP request, returns `[]`).
     * `ProfileNotFoundError` on `404` or redirect to `/`.
     * Mid-pagination `500`/`429` throws rather than returning truncated lists.
     * Loop guard breaks cleanly if `hx-get === currentUrl`.
3. **`test/enricher.test.js`**:
   * Exact match vs Jaccard/Levenshtein fuzzy scoring vs `-0.5` penalty (`Doujinshi`/`Anthology`/`Novel`) vs `< 0.4` cutoff.
   * Non-ASCII title (`"東京喰種"`) does not falsely exact-match `""`.
   * Bounded `429` retry cap (via `http.js`) and `RateLimitError` propagation.
4. **`test/store.test.js`**:
   * Memory-mode session creation, sliding TTL refresh, `?summary=1` projection, `rejectSessionMatches` validation + field reset, `sweepExpiredMemorySessions`, and debounced atomic temp-file JSON cache flush in an `os.tmpdir()` directory.
5. **`test/server.test.js`**:
   * Ephemeral port (`0`) Express integration tests with mocked store/queue/enricher:
     * Happy path: `POST /api/extract` (`202` + UUID) → `GET /api/session/:id?summary=1` → full `GET /api/session/:id` → `POST /api/enrich` → `POST /api/update` → `GET /api/download/:id/muTxt` & `plainTxt` (headers `Content-Disposition` + `nosniff`).
     * Error paths: invalid URL (`400`), malformed UUID (`400`), missing/expired session (`404`), enrich before ready (`409`), retry enrich after `'error'` (`202`), out-of-bounds `rejectedIndices` (`400`), per-IP rate limit (`429` + `Retry-After`), queue full (`503`), and `GET /health` (`200`).
