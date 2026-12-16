# Design Spec: AniList Matching, Direct MAL XML Export, and 1-Click OAuth Import

**Date:** 2026-12-16  
**Project:** `weebcentral-extractor`  
**Status:** Ready for Spec Review

---

## 1. Goal & Scope

Extend `weebcentral-extractor` with first-class **AniList** support while preserving every existing MangaUpdates/Comix capability:

1. **Unauthenticated AniList Matching (`Verify with AniList`)**: Match extracted WeebCentral titles against AniList's GraphQL API v2 (`https://graphql.anilist.co`), resolving both `id` (AniList ID) and `idMal` (MyAnimeList ID), with persistent caching in `al_cache` / `cache_anilist.json` and low-confidence user review in `#reviewModal`.
2. **Direct MAL XML Export (`exportToMalXml`)**: Generate MyAnimeList-compatible XML (`<?xml version="1.0" encoding="UTF-8" ?>`) directly from resolved `al_id_mal` IDs—eliminating the Comix detour for **MyAnimeList** and **Mangafire** users.
3. **1-Click OAuth Import to AniList (`Import Directly to AniList`)**: Use server-side OAuth 2.0 Authorization Code flow + full-page redirect session restore to read a user's existing AniList manga list (`MediaListCollection`), **skip titles already present on their account**, and add missing titles as `CURRENT` (`Reading`) via paced `SaveMediaListEntry` mutations.

### Non-Goals
* Overwriting existing AniList list statuses, scores, or chapter progress (`Skip existing` only).
* Automated import to Comix or Mangafire (neither provides a public OAuth write API).
* Storing long-lived refresh tokens or user accounts beyond the 1-hour session TTL.
* Breaking backward compatibility with existing callers/tests (including `enricher.js` exports, `store.js` single-target defaults, and `server.js` single-target tests).

---

## 2. File Inventory

| File | Action | Responsibility |
|---|---|---|
| `src/utils/errors.js` | Modify | Add `OAuthExpiredError` (`httpStatus: 401`, `code: 'oauth_expired'`). |
| `src/utils/similarity.js` | Create | Shared `normalizeAlphanumeric` and `calculateSimilarity` extracted from `enricher.js`. |
| `src/utils/enricher.js` | Modify | Import `similarity.js`, re-export `calculateSimilarity`, pass explicit `'mangaupdates'` target to `store.js`. |
| `src/utils/http.js` | Modify | Add `'anilist'` cooldown, `X-RateLimit-Remaining` / `X-RateLimit-Reset` proactive guard, `treat401AsAuthError`. |
| `src/utils/anilistEnricher.js` | Create | GraphQL `Page` search, multi-title/synonym scoring, `NOVEL`/`ONE_SHOT` penalty, `idMal` tie-breaker, `al_cache`. |
| `src/utils/anilistOAuth.js` | Create | Env validation, 48-char CSRF state generator, authorize URL builder, token exchange. |
| `src/utils/anilistImporter.js` | Create | `Viewer` + `MediaListCollection` pre-read, skip existing `mediaId`s, paced `SaveMediaListEntry` loop. |
| `src/exporters/mangaupdates.js` | Modify | Add `escapeCdata` and `exportToMalXml(subscriptions)` alongside `exportToMUTxt` / `exportToPlainTxt`. |
| `src/utils/store.js` | Modify | `createFileCacheBackend`, dual caches (`mu_cache` / `al_cache`), sparse `oauth.anilistState` index, `consumeSessionOAuthState`, `getSessionOAuthToken`, target-scoped `rejectSessionMatches`. |
| `src/server.js` | Modify | Add `/api/config`, dual-target `/api/enrich` & `/api/update`, `/api/download/:sessionId/malXml`, `/api/auth/anilist/login`, `/api/auth/anilist/callback`, `/api/import/anilist`, 3 new rate limiters. |
| `public/index.html` | Modify | Step 1 dual verify buttons, Step 2 `Import Directly to AniList` + `MAL XML` buttons, `#importModal`, `#importBanner`, updated 3 import guides (AniList, MAL & Mangafire, Comix). |
| `public/styles.css` | Modify | Styling for `.verify-grid`, `#importBanner`, `.import-stats`, `.btn-export.verified`, responsive breakpoints. |
| `public/app.js` | Modify | Startup `/api/config` + `URLSearchParams` restore + `history.replaceState`, dual-target review/enrich flows, OAuth redirect + auto-import + polling. |
| `.gitignore` | Modify | Ignore `cache_anilist.json`. |
| `README.md` | Modify | Document AniList OAuth env vars and dual local/Render Developer App setup. |
| `test/*.test.js` | Create/Modify | Exhaustive unit, integration, concurrency, error-recovery, security, and frontend contract tests across new and updated modules. |

---

## 3. Session Lifecycle & State Machine

### 3.1 Session Document Schema (`store.js`)
```json
{
  "_id": "<uuid-v4>",
  "userId": "01J...",
  "status": "queued | scraping | ready | enriching | complete | error",
  "scrape": { "current": 0, "total": null },
  "enrichment": {
    "mangaupdates": { "status": "idle | enriching | complete | error", "current": 0, "total": 0, "error": null },
    "anilist":      { "status": "idle | enriching | complete | error", "current": 0, "total": 0, "error": null }
  },
  "import": {
    "anilist": {
      "status": "idle | importing | complete | error",
      "current": 0,
      "total": 0,
      "added": 0,
      "skipped": 0,
      "failed": 0,
      "error": null
    }
  },
  "oauth": {
    "anilistState": null,
    "anilistToken": null
  },
  "subscriptions": [],
  "error": null,
  "errorCode": null,
  "retryAfterSeconds": null,
  "createdAt": "<Date>",
  "expiresAt": "<Date>"
}
```

### 3.2 Subscription Enrichment Fields
Each item inside `session.subscriptions` starts with `{ title, imageUrl, link, source }` and merges fields per target without clobbering the other target:
* **MangaUpdates target (`mu_*`)**: `mu_id`, `mu_title`, `mu_url`, `mu_year`, `mu_type`, `mu_image`, `mu_score`, `mu_match_type` (`'exact' | 'fuzzy' | 'none'`).
* **AniList target (`al_*`)**: `al_id`, `al_id_mal`, `al_title`, `al_url`, `al_year`, `al_format`, `al_image`, `al_score`, `al_match_type` (`'exact' | 'fuzzy' | 'none'`).

### 3.3 Session State & Concurrency Rules
1. **Top-level `status`**:
   * `queued` -> `scraping` -> `ready` (or `error`).
   * `POST /api/enrich` transitions `status` -> `'enriching'`.
   * When enrichment finishes successfully: `status` -> `'complete'`.
   * When enrichment fails: if the *other* target already has `status === 'complete'`, restore top-level `status` to `'complete'`; otherwise restore `'ready'`.
2. **Cross-Target Lock**: Only one enrichment (`mangaupdates` OR `anilist`) and no import (`import.anilist.status === 'importing'`) may run concurrently on the same session:
   * Calling `/api/enrich` for target B while target A has `status === 'enriching'` returns `409` (`code: 'enrichment_in_progress'`).
   * Calling `/api/enrich` while `import.anilist.status === 'importing'` returns `409` (`code: 'import_in_progress'`).
   * Calling `/api/enrich` for target A while target A is `'enriching'` or `'complete'` is idempotent (`200 { success: true, status: currentTargetState }`).
   * Retrying target A after `targetA.status === 'error'` is permitted cleanly.
3. **1-Click OAuth Full-Page Redirect Flow**:
   ```
   Browser                          Express Server                     AniList OAuth / GraphQL
     |                                    |                                     |
     |-- GET /api/auth/anilist/login ---->|                                     |
     |    ?sessionId=<uuid>               |-- Validate UUID, session, verified  |
     |                                    |-- Store oauth.anilistState (48 hex) |
     |<-- 302 authorize?client_id=... ----|                                     |
     |                                                                          |
     |--- User clicks "Authorize" --------------------------------------------->|
     |<-- 302 /api/auth/anilist/callback?code=...&state=... --------------------|
     |                                    |                                     |
     |-- GET /api/auth/anilist/callback ->|                                     |
     |                                    |-- consumeSessionOAuthState(state)   |
     |                                    |-- POST /oauth/token (code exchange)->|
     |                                    |<- { access_token, expires_in } -----|
     |                                    |-- Store oauth.anilistToken          |
     |<-- 302 /?sessionId=...&anilist=connected                                 |
     |                                                                          |
     |-- history.replaceState(pathname)   |                                     |
     |-- GET /api/session/:id             |                                     |
     |-- POST /api/import/anilist ------->|                                     |
     |                                    |-- Read Viewer + MediaListCollection |
     |                                    |-- Loop SaveMediaListEntry (skip hit)|
     |<-- Poll ?summary=1 ----------------|-- finally: oauth.anilistToken=null  |
   ```

---

## 4. Detailed Module Specifications

### 4.1 `src/utils/errors.js`
Add `OAuthExpiredError`:
```js
export class OAuthExpiredError extends AppError {
  constructor(message = 'Your AniList authorization expired or was revoked. Please reconnect and try again.') {
    super(message, { code: 'oauth_expired', httpStatus: 401 });
  }
}
```
Express error middleware already inspects `err instanceof AppError`, returning HTTP `401` and `{ error, code: 'oauth_expired', retryAfterSeconds: null }`.

### 4.2 `src/utils/similarity.js` & `src/utils/enricher.js`
Extract shared matching primitives into `src/utils/similarity.js`:
* **`normalizeAlphanumeric(str)`**: `String(str || '').toLowerCase().replace(/[^a-z0-9]/g, '')`. Returns `""` for `null`, `undefined`, whitespace, or purely non-ASCII / punctuation strings.
* **`calculateSimilarity(a, b)`**:
  1. If `!a || !b`, return `0`.
  2. `normalize = (str) => String(str).toLowerCase().replace(/[^a-z0-9\s]/g, '').trim()`.
  3. `s1 = normalize(a)`, `s2 = normalize(b)`; if `!s1 || !s2`, return `0`.
  4. If `s1 === s2`, return `1.0`.
  5. `tokens1 = new Set(s1.split(/\s+/))`, `tokens2 = new Set(s2.split(/\s+/))`; compute `jaccardScore = intersection.size / union.size`.
  6. Compute Levenshtein similarity (`1 - distance / Math.max(s1.length, s2.length)`) only when `Math.abs(s1.length - s2.length) < 5` (otherwise `levScore = 0`).
  7. Short-string guard: if `s1.length < 5 || s2.length < 5`, return `levScore`; otherwise return `Math.max(jaccardScore, levScore)`.
* **`src/utils/enricher.js`**:
  * Imports `{ calculateSimilarity, normalizeAlphanumeric } from './similarity.js'`.
  * Re-exports `export { calculateSimilarity }` so existing callers (`test/enricher.test.js`, `test/comprehensive.test.js`) stay 100% compatible.
  * Explicitly calls `store.getCachedMatch(title, 'mangaupdates')` and `store.setCachedMatch(title, result, 'mangaupdates')`.

### 4.3 `src/utils/http.js`
* **`cooldowns`**: `{ weebcentral: 0, mangaupdates: 0, anilist: 0 }`. `resetCooldowns()` iterates over all keys so `'anilist'` is always reset in tests.
* **Proactive AniList Rate-Limit Header Guard**:
  * After `fetchImpl(...)` receives a non-error response (before or after status checks), when `upstream === 'anilist'`:
  * Read `remaining = res.headers?.get?.('x-ratelimit-remaining')`.
  * If `remaining === '0'`:
    * Read `resetHeader = res.headers?.get?.('x-ratelimit-reset')`.
    * Parse `rawReset = Number(resetHeader)`.
    * Compute `resetAtMs`: if `Number.isFinite(rawReset) && rawReset > 0`, convert Unix epoch seconds (`rawReset < 1e12 ? rawReset * 1000 : rawReset`); else `Date.now() + 60_000`.
    * Call `tripCooldown('anilist', Math.max(Date.now(), resetAtMs))`.
    * **Crucial**: If `res.status === 200`, the current request STILL returns `{ status: 200, ok: true, ... }` cleanly; only *subsequent* calls observe `getCooldownRemainingMs('anilist') > 0` and fast-fail with `RateLimitError`.
* **Authenticated `401` Handling (`treat401AsAuthError = false`)**:
  * `fetchWithRetry(url, options = {})` destructures `treat401AsAuthError = false`.
  * If `treat401AsAuthError === true && res.status === 401`, throw `new OAuthExpiredError()` **before** `detectUpstreamBlock(upstream, res.status, text)`.
  * When `treat401AsAuthError === false` (default), `401` continues throwing `UpstreamBlockedError` as before.

### 4.4 `src/utils/anilistEnricher.js`
* **Exports**:
  * `fetchBestAniListMatch(title, options = {})`
  * `enrichWithAniList(subscriptions, onProgress, options = {})`
  * `resetAniListEnricherDelay()`
* **Request Contract**:
  * URL: `'https://graphql.anilist.co'`
  * Method: `'POST'`, headers: `{ 'Content-Type': 'application/json', 'Accept': 'application/json' }`
  * Uses `fetchWithRetry(..., { upstream: 'anilist', method: 'POST', maxRetries: 2, fetchImpl, sleepImpl })`.
  * GraphQL query:
    ```graphql
    query ($search: String) {
      Page(page: 1, perPage: 10) {
        media(search: $search, type: MANGA, sort: SEARCH_MATCH) {
          id
          idMal
          title { romaji english native }
          synonyms
          format
          startDate { year }
          siteUrl
          coverImage { large }
        }
      }
    }
    ```
* **Input & Cache Handling**:
  * If `!title || typeof title !== 'string' || !title.trim()`, return `null`.
  * Check cache first: `await store.getCachedMatch(title, 'anilist')`. On hit, return immediately without reserving a slot or calling `fetchImpl`.
* **Multi-Title Scoring & Penalty Logic**:
  * `normalizedSearch = normalizeAlphanumeric(title)`
  * `lowerTitle = title.toLowerCase()`
  * For every `media` in `data?.data?.Page?.media` (**do not short-circuit on exact matches** so an exact `NOVEL` does not prevent a later exact `MANGA` candidate from winning):
    1. `candidates = [media.title?.english, media.title?.romaji, media.title?.native, ...(Array.isArray(media.synonyms) ? media.synonyms : [])].filter(Boolean)`
    2. `isExactBase = Boolean(normalizedSearch) && candidates.some((c) => normalizeAlphanumeric(c) === normalizedSearch)`. (The `Boolean(normalizedSearch)` guard ensures non-ASCII queries like `"東京喰種"` never falsely exact-match empty strings.)
    3. `baseScore = isExactBase ? 1.0 : Math.max(0, ...candidates.map((c) => calculateSimilarity(title, c)))`.
    4. Format penalties:
       * If `media.format === 'NOVEL' && !lowerTitle.includes('novel')` → `score -= 0.5`.
       * If `media.format === 'ONE_SHOT' && !lowerTitle.includes('one shot') && !lowerTitle.includes('oneshot')` → `score -= 0.25`.
    5. Winner update:
       * Replace `bestMatch` when `score > highestScore`, OR when `score === highestScore && media.idMal && !bestMatch?.idMal` (prefer entries that provide a MyAnimeList ID for XML export).
  * Acceptance threshold: if `!bestMatch || highestScore < 0.4`, return `null` (do **not** cache misses so transient upstream gaps can be retried).
  * Clamp stored score: `finalScore = Math.min(1.0, Math.max(0, highestScore))`.
  * Match type: `matchType = bestWasExactBase && finalScore >= 0.99 ? 'exact' : 'fuzzy'`.
  * Display title: `bestMatch.title?.english || bestMatch.title?.romaji || bestMatch.title?.native || title`.
  * Formatted & cached object:
    ```js
    {
      id: bestMatch.id,
      idMal: bestMatch.idMal ?? null,
      title: displayTitle,
      url: bestMatch.siteUrl || `https://anilist.co/manga/${bestMatch.id}`,
      year: bestMatch.startDate?.year ?? null,
      format: bestMatch.format || 'MANGA',
      image: bestMatch.coverImage?.large || null,
      al_score: finalScore,
      al_match_type: matchType
    }
    ```
  * Store via `await store.setCachedMatch(title, result, 'anilist')`.
* **Pacing & Error Propagation**:
  * `CONCURRENCY = 2`, minimum slot interval `ANILIST_DELAY_MS = 900` ms (`reserveRateLimitSlot(sleepImpl)` updates `lastRequestTime` synchronously before awaiting so paired items stagger cleanly).
  * In `enrichWithAniList`: skips fetching where `sub.al_id !== undefined` (preserving manually rejected `al_id: null` and already enriched items) while counting toward `onProgress(processed, total)`.
  * Preserves all `mu_*` fields when spreading `{ ...sub, al_id, al_id_mal, ... }`.
  * On error inside `fetchBestAniListMatch`: if `err instanceof RateLimitError || err instanceof UpstreamBlockedError`, re-throw to fail enrichment and set session error; otherwise log error and return `null` (`al_match_type: 'none'`).

### 4.5 `src/utils/anilistOAuth.js`
* **Env Vars**: `ANILIST_CLIENT_ID`, `ANILIST_CLIENT_SECRET`, `ANILIST_REDIRECT_URI`.
* **`isAniListOAuthConfigured(env = process.env)`**: Returns `Boolean(env.ANILIST_CLIENT_ID && env.ANILIST_CLIENT_SECRET && env.ANILIST_REDIRECT_URI)`.
* **`generateOAuthState()`**: `crypto.randomBytes(24).toString('hex')` (48 lowercase hex chars).
* **`buildAuthorizeUrl(state, env = process.env)`**:
  * Throws `ValidationError` if `!isAniListOAuthConfigured(env)` or `!state`.
  * Returns `https://anilist.co/api/v2/oauth/authorize?client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&state=${encodeURIComponent(state)}`.
* **`exchangeCodeForToken(code, { fetchImpl = globalThis.fetch, env = process.env, timeoutMs = 15_000 } = {})`**:
  * Validates config and `code` (non-empty string).
  * `POST https://anilist.co/api/v2/oauth/token` with `AbortController` `timeoutMs` timer (`clearTimeout` in `finally`), headers `{ 'Content-Type': 'application/json', 'Accept': 'application/json' }`, JSON body:
    ```json
    {
      "grant_type": "authorization_code",
      "client_id": "...",
      "client_secret": "...",
      "redirect_uri": "...",
      "code": "..."
    }
    ```
  * Wraps fetch/abort errors into `new UpstreamHttpError('anilist', 0, ...)`.
  * Parses text safely with JSON try/catch; if `!res.ok` or `!data?.access_token`, throws `new UpstreamHttpError('anilist', res.status || 502, data?.error_description || data?.message || ...)`.
  * Returns `{ accessToken: data.access_token, expiresIn: data.expires_in ?? null }`.

### 4.6 `src/utils/anilistImporter.js`
* **Export**: `importToAniList(subscriptions, accessToken, onProgress, options = {})`
* **Options**: `{ fetchImpl = globalThis.fetch, sleepImpl = defaultDelay, delayMs = 1_100 }`
* **Step 1 — Filter & Deduplicate Targets**:
  * Extract unique positive integer `al_id`s from `subscriptions` in encounter order (`Number.isInteger(sub?.al_id) && sub.al_id > 0`).
  * If `!accessToken || typeof accessToken !== 'string'`, throw `new OAuthExpiredError('Missing AniList access token.')`.
  * If `mediaIds.length === 0`, emit `await onProgress?.({ current: 0, total: 0, added: 0, skipped: 0, failed: 0 })` and return `{ total: 0, added: 0, skipped: 0, failed: 0 }` with zero HTTP requests.
* **Step 2 — Authenticated Helper (`gqlRequest`)**:
  * Calls `fetchWithRetry('https://graphql.anilist.co', { upstream: 'anilist', method: 'POST', headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', Authorization: `Bearer ${accessToken}` }, body: JSON.stringify({ query, variables }), maxRetries: 2, treat401AsAuthError: true, fetchImpl, sleepImpl })`.
  * Parses JSON safely; if HTTP `!res.ok` and GraphQL returned status `401` (or `data.errors?.some(e => e.status === 401)`), throw `new OAuthExpiredError()`.
* **Step 3 — Read Viewer & Existing List**:
  1. Execute `query { Viewer { id name } }` → extract `viewerId = viewerData?.data?.Viewer?.id`. If missing, throw `new UpstreamHttpError('anilist', 502, 'Could not read AniList Viewer profile.')`.
  2. Execute `query ($userId: Int) { MediaListCollection(userId: $userId, type: MANGA) { lists { entries { mediaId } } } }`.
  3. Build `existingIds = new Set()` iterating `for (const list of lists || []) for (const entry of list?.entries || [])` checking `Number.isInteger(entry?.mediaId)`.
* **Step 4 — Partition & Paced Sequential Mutations**:
  * Partition `mediaIds`: `skipped` (`existingIds.has(id)`), `toAdd` (`!existingIds.has(id)`).
  * Emit initial progress: `await onProgress?.({ current: skipped, total: mediaIds.length, added: 0, skipped, failed: 0 })`.
  * Loop `for (let i = 0; i < toAdd.length; i++)`:
    ```graphql
    mutation ($mediaId: Int) {
      SaveMediaListEntry(mediaId: $mediaId, status: CURRENT) {
        id
        mediaId
        status
      }
    }
    ```
    * If `!res.ok` or `data?.errors?.length > 0` or `!data?.data?.SaveMediaListEntry`:
      * Check if `data?.errors?.some(e => e.status === 401)`: throw `OAuthExpiredError`.
      * Otherwise log warning and `failed++` (continue remaining items).
    * Else `added++`.
    * Emit `await onProgress?.({ current: skipped + added + failed, total: mediaIds.length, added, skipped, failed })`.
    * Sleep `delayMs` only between items (`if (i < toAdd.length - 1 && delayMs > 0) await sleepImpl(delayMs)`).
    * **On fatal abort (`OAuthExpiredError`, `RateLimitError`, `UpstreamBlockedError`)**: attach `err.progress = { current: skipped + added + failed, total: mediaIds.length, added, skipped, failed }` and re-throw.
* Returns `{ total: mediaIds.length, added, skipped, failed }`.

### 4.7 `src/exporters/mangaupdates.js`
Keep `exportToMUTxt` and `exportToPlainTxt` untouched; add:
* **`escapeCdata(str)`**: `String(str ?? '').replace(/]]>/g, ']]]]><![CDATA[>')`.
* **`exportToMalXml(subscriptions = [])`**:
  * Filters `sub => Number.isInteger(sub?.al_id_mal) && sub.al_id_mal > 0` and deduplicates by `sub.al_id_mal` preserving first occurrence.
  * Generates XML document:
    ```xml
    <?xml version="1.0" encoding="UTF-8" ?>
    <myanimelist>
      <myinfo>
        <user_export_type>2</user_export_type>
      </myinfo>
      <manga>
        <manga_mangadb_id>2</manga_mangadb_id>
        <manga_title><![CDATA[Berserk]]></manga_title>
        <my_read_volumes>0</my_read_volumes>
        <my_read_chapters>0</my_read_chapters>
        <my_status>Reading</my_status>
        <my_score>0</my_score>
        <update_on_import>1</update_on_import>
      </manga>
    </myanimelist>
    ```
  * Uses `sub.al_title || sub.title || 'Unknown Title'` inside `<manga_title><![CDATA[${escapeCdata(title)}]]></manga_title>`.
  * Valid when `0` entries qualify (outputs `<myanimelist><myinfo><user_export_type>2</user_export_type></myinfo></myanimelist>`).

### 4.8 `src/utils/store.js`
* **Reusable File Cache Helper (`createFileCacheBackend(filePath)`)**:
  * Encapsulates `map`, `dirty`, `version`, `flushTimer`, `writeChain`.
  * Methods: `loadSync()`, `get(normKey)`, `set(normKey, value)`, `scheduleFlush()`, `flushAsync()`, `flushSync()`, `close()`.
  * Preserves version guard (`if (backend.version === targetVersion) backend.dirty = false`) so concurrent writes during an async flush never lose dirty state.
  * Tolerates corrupt JSON on disk (logs error, starts with empty `Map`).
* **Target Routing & Path Isolation**:
  * `DEFAULT_MU_CACHE_FILE = path.join(__dirname, '../../cache_mangaupdates.json')`
  * `DEFAULT_AL_CACHE_FILE = path.join(__dirname, '../../cache_anilist.json')`
  * Inside `initStore({ mongoUri, cacheFilePath = DEFAULT_MU_CACHE_FILE, anilistCacheFilePath, mongoClientFactory })`:
    * If `anilistCacheFilePath` is not provided: use `DEFAULT_AL_CACHE_FILE` when `cacheFilePath === DEFAULT_MU_CACHE_FILE`, else `path.join(path.dirname(cacheFilePath), 'cache_anilist.json')` (guarantees existing test suites overriding `cacheFilePath` to a temp dir never touch the repo root!).
  * MongoDB collections: `mu_cache`, `al_cache`, `sessions`.
  * MongoDB indexes on `sessions`:
    1. First: `{ expiresAt: 1 }, { expireAfterSeconds: 0 }` (must stay index `[0]` for existing tests).
    2. Second: `{ 'oauth.anilistState': 1 }, { sparse: true }`.
  * `getCachedMatch(key, target = 'mangaupdates')` and `setCachedMatch(key, value, target = 'mangaupdates')` validate `target` (`'mangaupdates' | 'anilist'`; throws `ValidationError` if invalid).
  * `flushCacheToDisk(target)` flushes `'mangaupdates'`, `'anilist'`, or both (`!target || target === 'all'`).
* **Session Extensions & Secret Stripping**:
  * `createSession({ userId })` initializes `enrichment.mangaupdates`, `enrichment.anilist`, `import.anilist`, and `oauth: { anilistState: null, anilistToken: null }`.
  * `formatSessionResponse(doc, summary)` never exposes `doc.oauth`; computes `anilistConnected: Boolean(doc.oauth?.anilistToken)`.
  * `consumeSessionOAuthState(state)`:
    * Returns `null` if `typeof state !== 'string' || !state`.
    * Mongo mode: `sessionsCol.findOneAndUpdate({ 'oauth.anilistState': state, expiresAt: { $gt: new Date() } }, { $set: { 'oauth.anilistState': null, expiresAt: nextExpiry } }, { returnDocument: 'after' })`.
    * Memory mode: scans `memorySessions`, purges expired docs, matches `doc.oauth?.anilistState === state`, clears `doc.oauth.anilistState = null`, sets `doc.expiresAt = nextExpiry`.
    * Returns `formatSessionResponse(doc, true)` or `null`.
  * `getSessionOAuthToken(sessionId)`:
    * Fetches active non-expired session (`expiresAt > now`), slides `expiresAt`, returns `doc.oauth?.anilistToken || null` (returns `null` if missing/expired).
  * `rejectSessionMatches(sessionId, indices, target = 'mangaupdates')`:
    * Validates `target === 'mangaupdates' || target === 'anilist'` (`ValidationError` otherwise).
    * Clears `mu_*` fields for `'mangaupdates'` or `al_*` fields (`al_id: null`, `al_id_mal: null`, `al_title: sub.title`, `al_url: null`, `al_year: null`, `al_format: null`, `al_image: null`, `al_score: 0`, `al_match_type: 'none'`) for `'anilist'` without altering the other target's fields.

---

## 5. API Routes, Frontend & Security

### 5.1 Express Routes (`src/server.js`)
`createApp(deps)` injectable dependencies:
`store`, `queue`, `enrichFn`, `anilistEnrichFn`, `anilistOAuth` (`{ isConfigured, generateState, buildAuthorizeUrl, exchangeCodeForToken }`), `anilistImportFn`, `normalizeUrlFn`, `getCooldownMsFn`, `extractLimiter`, `enrichLimiter`, `readLimiter`, `authLimiter`, `authCallbackLimiter`, `importLimiter`.

Rate limiters added (all stopped on `shutdown`):
* `authLimiter`: `15` reqs / `10` min
* `authCallbackLimiter`: `30` reqs / `10` min
* `importLimiter`: `10` reqs / `10` min

Endpoints:
1. **`GET /api/config`** → `200 { anilistOAuthEnabled: Boolean(anilistOAuth.isConfigured()) }`
2. **`POST /api/enrich`** (`enrichLimiter`):
   * Accepts `{ sessionId, target }` (`target` in `['mangaupdates', 'anilist']`; otherwise `400 validation_error`).
   * Rejects `404` (`session_not_found`) if missing/expired.
   * Rejects `409` (`scrape_not_ready`) if `session.status` in `['queued', 'scraping', 'error']`.
   * Cross-lock:
     * `otherTarget = target === 'mangaupdates' ? 'anilist' : 'mangaupdates'`.
     * If `session.enrichment?.[otherTarget]?.status === 'enriching'` → `409` (`code: 'enrichment_in_progress'`).
     * If `session.import?.anilist?.status === 'importing'` → `409` (`code: 'import_in_progress'`).
   * Same-target idempotent check: if `currentTarget.status === 'enriching' || currentTarget.status === 'complete'` → `200 { success: true, status: currentTarget }`.
   * Cooldown check on `target` (`'mangaupdates'` -> `'MangaUpdates'`, `'anilist'` -> `'AniList'`) → `429`.
   * Runs `runner = target === 'anilist' ? anilistEnrichFn : enrichFn` asynchronously, returns `202 { success: true, status: 'started' }`.
   * On error: re-checks fresh session/status so if the *other* target is already `'complete'`, sets top-level `status: 'complete'`, else `'ready'`, while setting `enrichment.${target}.status: 'error'`.
3. **`POST /api/update`**:
   * Accepts `{ sessionId, rejectedIndices, target = 'mangaupdates' }`.
   * Validates `target` (`'mangaupdates' | 'anilist'`).
   * Rejects `409` (`operation_in_progress`) if `session.status` in `['queued', 'scraping', 'enriching']` or `session.import?.anilist?.status === 'importing'`.
   * Calls `await store.rejectSessionMatches(sessionId, rejectedIndices, target)` → `200 { success: true }`.
4. **`GET /api/download/:sessionId/:format`** (`readLimiter`):
   * `format` in `['muTxt', 'plainTxt', 'malXml']` (`400 validation_error` otherwise).
   * `'malXml'`: generates `exportToMalXml(session.subscriptions)`, `filename = ${baseFilename}_mal.xml`, `Content-Type: application/xml; charset=utf-8`, `Content-Disposition: attachment; filename="${filename}"`.
5. **`GET /api/auth/anilist/login`** (`authLimiter`):
   * Checks `anilistOAuth.isConfigured()` (`503 oauth_not_configured`).
   * Validates `req.query.sessionId` UUID v4 (`400`).
   * Loads summary session (`404 session_not_found`).
   * Requires `session.enrichment?.anilist?.status === 'complete'` (`409 anilist_not_verified`).
   * Rejects `409 import_in_progress` if `session.import?.anilist?.status === 'importing'`.
   * Generates `state = anilistOAuth.generateState()`, persists `'oauth.anilistState': state`, redirects `302` to `anilistOAuth.buildAuthorizeUrl(state)`.
6. **`GET /api/auth/anilist/callback`** (`authCallbackLimiter`):
   * Checks `anilistOAuth.isConfigured()` (`302 /?anilist=error` so browser never stalls on raw JSON).
   * Validates `typeof req.query.state === 'string' && /^[0-9a-f]{48}$/i.test(req.query.state)` and calls `session = await store.consumeSessionOAuthState(req.query.state)`.
   * If `!session` → `302 /?anilist=expired`.
   * Relative target helper: `const backTo = (status) => /?sessionId=${encodeURIComponent(session.sessionId)}&anilist=${status}`.
   * If `req.query.error` present → `302 backTo(req.query.error === 'access_denied' ? 'denied' : 'error')`.
   * If `!req.query.code || typeof req.query.code !== 'string'` → `302 backTo('error')`.
   * Exchanges code via `anilistOAuth.exchangeCodeForToken(req.query.code)`:
     * On failure: log error and `302 backTo('error')`.
     * On success: `await store.updateSession(session.sessionId, { 'oauth.anilistToken': accessToken })` and `302 backTo('connected')`.
7. **`POST /api/import/anilist`** (`importLimiter`):
   * Validates `sessionId` UUID (`400`).
   * Loads session (`404`).
   * Checks `session.enrichment?.anilist?.status === 'complete'` (`409 anilist_not_verified`).
   * Checks `session.status !== 'enriching'` (`409 operation_in_progress`).
   * If `session.import?.anilist?.status === 'importing'` → `200 { success: true, status: session.import.anilist }`.
   * Checks `'anilist'` cooldown (`429`).
   * Calls `accessToken = await store.getSessionOAuthToken(sessionId)`; if `!accessToken` → `401` (`code: 'oauth_required'`).
   * Counts valid deduplicated `al_id` items (`total = uniqueAlIds.length`); updates session `'import.anilist': { status: 'importing', current: 0, total, added: 0, skipped: 0, failed: 0, error: null }`.
   * Returns `202 { success: true, status: 'started' }`.
   * Background task runs `anilistImportFn(session.subscriptions, accessToken, (p) => throttler.update(p), ...)` with `1_000`ms throttler:
     * Success: flushes throttler, writes `'import.anilist': { status: 'complete', current: result.total, ...result, error: null }`.
     * Error: flushes throttler, reads `const p = err.progress || {}`, writes `'import.anilist': { status: 'error', current: p.current ?? 0, total: p.total ?? total, added: p.added ?? 0, skipped: p.skipped ?? 0, failed: p.failed ?? 0, error: err.message }`.
     * `finally`: always clears `await store.updateSession(sessionId, { 'oauth.anilistToken': null }).catch(() => {})`.

### 5.2 Frontend UX (`public/index.html`, `public/styles.css`, `public/app.js`)
* **Startup (`DOMContentLoaded`)**:
  * Calls `fetch('/api/config')` with `readJsonSafe` (`state.anilistOAuthEnabled`).
  * Reads `URLSearchParams(window.location.search)` (`sessionId`, `anilist`), then immediately calls `window.history.replaceState({}, '', window.location.pathname)`.
  * If `sessionId` matches UUID pattern (`UUID_RE`): calls `await restoreSessionAfterOAuth(sessionId, anilistParam)`:
    * Fetches `/api/session/${sessionId}`: if `404` / non-OK, displays clear `#errorBanner` ("Your session expired during AniList sign-in. Please extract your profile again.").
    * Otherwise populates `state.sessionId`, `state.subscriptions`, renders results grid & step verification badges, then branches on `anilistParam`:
      * `'connected'` → triggers `startAniListImport()`.
      * `'denied'` → sets `#errorBanner` ("AniList authorization was cancelled.").
      * `'expired'` → sets `#errorBanner` ("AniList login expired. Please try importing again.").
      * `'error'` → sets `#errorBanner` ("Could not complete AniList sign-in. Please try again.").
  * Else if `anilistParam === 'expired'` (no `sessionId` available from DB): sets `#errorBanner` ("Your login session expired or was already used. Please try again.").
* **Step 1 (`#step1Group`)**:
  * `.verify-grid` containing two buttons:
    * `[data-target="mangaupdates"]` (`Verify with MangaUpdates` / `Needed for Comix`)
    * `[data-target="anilist"]` (`Verify with AniList` / `Needed for AniList, MAL XML & Mangafire`)
  * Clicking a button checks `session.enrichment?.[target]?.status`: if `'complete'`, ensures `#step2Group` is shown and refreshes button badge (`✓ Verified`); otherwise calls `startEnrichment(target)`.
  * `#step1Group` stays accessible (or compact verified-state buttons stay visible) alongside `#step2Group` once **at least one** target finishes so the user can also run the second verification target at any time without re-extracting!
* **Step 2 (`#step2Group`)**:
  * `Import Directly to AniList` (`#anilistImportBtn`): visible & enabled when `enrichment.anilist.status === 'complete'`; if `state.anilistOAuthEnabled === false`, disabled with subtitle `"OAuth not configured on server"`. Clicking checks `session.anilistConnected`: if connected, calls `startAniListImport()`, else navigates `window.location.assign('/api/auth/anilist/login?sessionId=' + encodeURIComponent(state.sessionId))`.
  * `MAL XML` (`#downloadMalXmlBtn`, `data-file="malXml"`): enabled when `enrichment.anilist.status === 'complete'`.
  * `MangaUpdates Links` (`#downloadMuTxtBtn`, `data-file="muTxt"`): enabled when `enrichment.mangaupdates.status === 'complete'`.
  * `Simple List` (`data-file="plainTxt"`): always enabled in Step 2.
* **Modals & Banners**:
  * `#enrichModal`: `#enrichModalDesc` updates dynamically (`"Finding best matches on MangaUpdates."` vs `"Finding best matches on AniList (resolving AniList & MAL IDs)."`). Polling checks `inFlight` lock and stops on completion/error.
  * `#reviewModal`: parameterized by `target` (`'mangaupdates'` or `'anilist'`). Reads `${prefix}_id`, `${prefix}_title`, `${prefix}_url`, `${prefix}_year`, `${prefix}_type` or `${prefix}_format`, `${prefix}_score`, `${prefix}_match_type`; submits `POST /api/update` with `{ sessionId, rejectedIndices, target }`. Refreshing local `state.subscriptions` afterward ensures MAL XML / import counts stay synced.
  * `#importModal`: progress bar (`#importFill`), primary counter (`#importCount`), breakdown (`#importAdded`, `#importSkipped`, `#importFailed`).
  * `#importBanner`: persistent summary rendered beneath Step 2 on import completion/error (created using `textContent` only—zero `innerHTML`).
* **Import Guides Grid**:
  * **Card 1 — AniList (`Direct Import`)**: Step 1 `Verify with AniList` → Step 2 `Import Directly to AniList` → Authorize on AniList → Auto-imports missing titles (`Skip existing`).
  * **Card 2 — MyAnimeList & Mangafire (`Direct MAL XML`)**: Step 1 `Verify with AniList` → Download `MAL XML` → Upload directly to `myanimelist.net/import.php` or `mangafire.to/user/list/import` (no Comix step required!).
  * **Card 3 — Comix (`MangaUpdates .txt`)**: Step 1 `Verify with MangaUpdates` → Download `MangaUpdates Links (.txt)` → Import via `comix.to/user/bookmarks?tab=import` (Merge).

### 5.3 Security & Config Verification
* `ANILIST_CLIENT_SECRET` never serialized to client config, session responses, logs, or URLs.
* `session.oauth` never leaves `store.js` except via internal `getSessionOAuthToken(sessionId)`.
* CSRF `oauth.anilistState` is 192-bit CSPRNG hex and atomically consumed once.
* All OAuth redirects use fixed relative `/?...` paths—zero open redirects.
* `escapeCdata` prevents XML injection in `<manga_title>`.
* `.gitignore` adds `cache_anilist.json`.
* `README.md` documents `ANILIST_CLIENT_ID`, `ANILIST_CLIENT_SECRET`, `ANILIST_REDIRECT_URI` (noting why Local and Render require two separate AniList Developer Apps).

---

## 6. Comprehensive Automated Test Suite Plan (`node --test`)

All **871** existing tests continue passing, extended by comprehensive offline unit, integration, security, concurrency, and contract test suites across every changed and added file (using injected `{ fetchImpl, sleepImpl, store, mongoClientFactory }`, zero live network calls):

### 6.1 `test/similarity.test.js` + `test/enricher.test.js`
* `normalizeAlphanumeric`: strips spaces, punctuation, symbols, unicode; handles `null`/`undefined`/numbers/`""`; returns `""` for purely CJK/emoji strings.
* `calculateSimilarity`: exact normalized matches (`1.0`), word-token Jaccard partial matches, typo Levenshtein matches, short strings (`< 5` chars), length delta `>= 5` Levenshtein skip guard, non-ASCII/empty zero-score safety.
* `enricher.js` backward compatibility: re-exported `calculateSimilarity` parity, explicit `'mangaupdates'` cache target isolation (`setCachedMatch` does not pollute `al_cache`).

### 6.2 `test/errors.test.js` + `test/http.test.js`
* `OAuthExpiredError`: verifies `instanceof AppError`, `httpStatus === 401`, `code === 'oauth_expired'`, custom & default messages.
* `'anilist'` cooldown lifecycle: `getCooldownRemainingMs('anilist')`, `tripCooldown('anilist', ...)`, `resetCooldowns()` clears `'anilist'`.
* Proactive `X-RateLimit-Remaining: 0`:
  * HTTP `200` with `x-ratelimit-remaining: 0` + future Unix seconds `x-ratelimit-reset` returns `200` for that request AND trips `'anilist'` cooldown for subsequent calls (`RateLimitError`).
  * Unix milliseconds `x-ratelimit-reset` (`>= 1e12`) handled without multiplying by 1000.
  * Missing / invalid / `'0'` reset header falls back safely (`60_000` ms) and past timestamp clamps to `>= Date.now()`.
  * Non-zero remaining (`'1'`, `'89'`) or MangaUpdates upstream ignores header.
* `treat401AsAuthError`:
  * `true` + `401` throws `OAuthExpiredError` (`401`), not `UpstreamBlockedError` (`502`).
  * `true` + `403` still throws `UpstreamBlockedError` (`502`).
  * `false` (default) + `401` preserves `UpstreamBlockedError` (`502`).

### 6.3 `test/anilistEnricher.test.js`
* Exact match across `english`, `romaji`, `native`, and `synonyms` (alternate titles).
* Multi-candidate format prioritization: index 0 exact `NOVEL` (`1.0 - 0.5 = 0.5`) beaten by index 1 exact `MANGA` (`1.0`); `ONE_SHOT` (`-0.25`) beaten by `MANGA`; no penalty applied when query explicitly contains `'novel'` or `'one shot'`.
* `idMal` tie-breaker: equal-score candidates pick entry with non-null `idMal`.
* Score clamping (`[0, 1]`), `0.4` minimum cutoff (`< 0.4` returns `null`, does not poison cache), `al_match_type` (`'exact'` vs `'fuzzy'`).
* Empty/whitespace/purely CJK title safety (never falsely exact-matches `"" === ""`).
* Malformed GraphQL JSON / missing `Page.media` / empty `media: []` returns `null`.
* `al_cache` isolation: caches hits under `'anilist'` target, reads cache on second lookup with zero `fetchImpl` calls.
* Batch enrichment (`enrichWithAniList`): skips already-processed `al_id !== undefined` (including user-rejected `al_id: null`), preserves all `mu_*` fields untouched, enforces synchronous slot pacing (`>= 900ms` delta via mock timer/sleep tracking), propagates `RateLimitError` & `UpstreamBlockedError` while swallowing single-item transient errors cleanly.

### 6.4 `test/anilistOAuth.test.js`
* `isAniListOAuthConfigured`: returns `true` only when all 3 env vars are non-empty.
* `generateOAuthState`: 48 lowercase hex chars, distinct across 100 consecutive calls.
* `buildAuthorizeUrl`: proper query params & URL encoding of redirect URI/special chars; throws `ValidationError` when unconfigured or missing `state`.
* `exchangeCodeForToken`: valid JSON token response, HTTP `400`/`401`/`500` error handling (`UpstreamHttpError`), missing `access_token` error, malformed non-JSON body error, fetch rejection/abort timeout handling.

### 6.5 `test/anilistImporter.test.js`
* Input normalization: empty array or all-`null` `al_id` items resolves `{ total: 0, added: 0, skipped: 0, failed: 0 }` with zero `fetchImpl` calls; duplicate `al_id`s deduplicated before API queries; non-integer / `<= 0` IDs ignored; missing access token throws `OAuthExpiredError`.
* `Viewer` + `MediaListCollection`: collects `mediaId` across multiple lists (`CURRENT`, `COMPLETED`, `PLANNING`, `PAUSED`, `DROPPED`, custom lists), skips all matching items without calling `SaveMediaListEntry`.
* When 100% of items already exist on user's list: zero mutation requests sent, returns `{ total, added: 0, skipped: total, failed: 0 }`.
* Sequential mutation pacing: verifies `SaveMediaListEntry` mutations fire strictly one-by-one (`CURRENT` status), `sleepImpl(delayMs)` called between writes (`N - 1` times, not after final item), live `onProgress` snapshots match `{ current, total, added, skipped, failed }`.
* Partial failure resilience: per-item GraphQL error (`data.errors` non-401) or HTTP `404` increments `failed` and continues remaining items.
* Fatal abort & partial progress: HTTP `401` / GraphQL auth `401` throws `OAuthExpiredError` AND attaches `err.progress` with exact counts so far; `429` cooldown throws `RateLimitError` AND attaches `err.progress`; missing `Viewer.id` fails cleanly.

### 6.6 `test/exporters.test.js` & `test/store.test.js`
* **Exporters**: `exportToMalXml` includes XML header + `<myinfo><user_export_type>2</user_export_type></myinfo>`, filters missing/`0`/non-integer `al_id_mal`, deduplicates `al_id_mal`, falls back `al_title || title`, escapes `]]>` inside titles (`escapeCdata`), emits valid empty XML when 0 entries qualify.
* **Store**:
  * Cache target isolation (`mu_cache` vs `al_cache` in memory/file mode AND Mongo fake mode); custom `cacheFilePath` places `cache_anilist.json` inside same temp dir.
  * Unknown cache/reject target throws `ValidationError`.
  * MongoDB fake indexes: `indexes[0]` remains `{ expiresAt: 1 }` (`expireAfterSeconds: 0`), `indexes[1]` is `{ 'oauth.anilistState': 1 }` (`{ sparse: true }`).
  * Secret stripping: `getSession` (`summary: true` and `false`) and `updateSession` never include `.oauth` property; expose `anilistConnected` boolean accurately.
  * Atomic `consumeSessionOAuthState`: first call succeeds and clears state; second call with same state returns `null`; expired session state returns `null`; missing/invalid state returns `null` (verified in both memory and Mongo modes).
  * `getSessionOAuthToken`: returns token for active session and extends TTL; returns `null` after token wipe or expiry.
  * Target-scoped `rejectSessionMatches`: rejecting `'anilist'` resets `al_*` fields while preserving `mu_*` fields (and vice versa).

### 6.7 `test/server.test.js`, `test/frontend.test.js` & `test/comprehensive.test.js`
* **`GET /api/config`**: reflects `isConfigured()` true/false accurately.
* **`POST /api/enrich` (Dual-Target)**:
  * Invalid target rejected (`400`); `'anilist'` runs `anilistEnrichFn` and sets `enrichment.anilist.status === 'complete'`.
  * Both targets run sequentially in either order (`MU -> AL` or `AL -> MU`) without erasing earlier target fields.
  * Cross-target lock: `409 enrichment_in_progress` when starting target B during target A; `409 import_in_progress` when starting during AniList import.
  * Error recovery: failing target B after target A completed restores top-level `status: 'complete'` rather than `'ready'`.
  * `'anilist'` cooldown blocks `/api/enrich` for `'anilist'` with `429` without blocking `'mangaupdates'`.
* **`POST /api/update` & `GET /api/download/:sessionId/malXml`**:
  * Target-aware rejection (`target: 'anilist'`) updates `al_*` only; `409` while `'importing'`.
  * `malXml` returns `200`, `application/xml; charset=utf-8`, `_mal.xml` attachment filename, `nosniff` header; invalid format rejected `400`.
* **`GET /api/auth/anilist/login` & `/callback`**:
  * Login returns `503` if OAuth disabled, `400` bad UUID, `404` missing session, `409` if AniList not verified or importing active, `302` with authorize URL on success and persists 48-char hex state.
  * Callback handles replayed/expired state (`302 /?anilist=expired`), denied consent (`302 /?sessionId=...&anilist=denied`), missing code / exchange error (`302 /?sessionId=...&anilist=error`), happy path (`302 /?sessionId=...&anilist=connected` + stores token without leaking it via `/api/session/:id`).
  * Rate limiting enforced on `/login`, `/callback`, and `/api/import/anilist` (`429` + `Retry-After`).
* **`POST /api/import/anilist`**:
  * Rejects bad UUID (`400`), missing session (`404`), unverified AniList (`409`), active enrichment (`409`), missing token (`401 oauth_required`), active `'anilist'` cooldown (`429`).
  * Idempotent `200` if already importing.
  * Happy path updates `import.anilist` progress -> `'complete'`, clears `oauth.anilistToken` in `finally` (`anilistConnected: false` afterward).
  * Partial-error path records `added`/`skipped`/`failed` counts from `err.progress`, sets `'error'`, AND clears `oauth.anilistToken` in `finally`.
* **`test/frontend.test.js` & `test/comprehensive.test.js`**:
  * Verifies no `innerHTML` anywhere in `public/app.js`, presence of `readJsonSafe`, `safeHttpUrl`, `history.replaceState`, `/api/config`, `/api/import/anilist`, `/api/auth/anilist/login`, `#importModal`, `#importBanner`, `#anilistImportBtn`, `#downloadMalXmlBtn`, `#downloadMuTxtBtn`, `.verify-grid`, `rel="noopener noreferrer"` count matches `target="_blank"`, and full end-to-end mocked workflow test (`extract -> MU enrich -> AL enrich -> AL review -> MAL XML download -> OAuth login/callback -> AL import -> token wipe verification`).
