# Design Spec: AniList Matching, Direct MAL XML Export, and 1-Click OAuth Import

**Date:** 2026-12-16  
**Project:** `weebcentral-extractor`  
**Status:** Ready for Spec Review

---

## 1. Goal & Scope

Extend `weebcentral-extractor` with first-class **AniList** support so end users can migrate their extracted WeebCentral manga subscriptions with zero manual file juggling:

1. **Unauthenticated AniList Matching (`Verify with AniList`)**: Match extracted WeebCentral titles against AniList's GraphQL API v2 (`https://graphql.anilist.co`), resolving both `id` (AniList ID) and `idMal` (MyAnimeList ID), with persistent caching in `al_cache` / `cache_anilist.json` and low-confidence review in `#reviewModal`.
2. **Direct MAL XML Export (`exportToMalXml`)**: Generate ready-to-import MyAnimeList XML files directly from resolved `al_id_mal` IDs—eliminating the Comix detour for **MyAnimeList** and **Mangafire** users.
3. **1-Click OAuth Import to AniList (`Import Directly to AniList`)**: Use server-side OAuth 2.0 Authorization Code flow + full-page redirect session restore to read a user's existing AniList manga list (`MediaListCollection`), **skip titles already present on their account**, and add missing titles as `CURRENT` (`Reading`) via paced `SaveMediaListEntry` mutations.

### Non-Goals
* Overwriting existing AniList statuses, scores, or chapter progress (`Skip existing` only).
* Automated import to Comix or Mangafire (neither offers a public OAuth write API).
* Storing long-lived refresh tokens or user accounts beyond the 1-hour session TTL.

---

## 2. File Inventory

| File | Action | Responsibility |
|---|---|---|
| `src/utils/errors.js` | Modify | Add `OAuthExpiredError` (`httpStatus: 401`, `code: 'oauth_expired'`) |
| `src/utils/similarity.js` | Create | Shared `normalizeAlphanumeric` and `calculateSimilarity` extracted from `enricher.js` |
| `src/utils/http.js` | Modify | Add `'anilist'` cooldown, `X-RateLimit-Remaining`/`X-RateLimit-Reset` proactive guard, `treat401AsAuthError` |
| `src/utils/store.js` | Modify | Dual-target cache (`mu_cache`/`al_cache`), `createFileCacheBackend`, sparse `oauth.anilistState` index, atomic `consumeSessionOAuthState`, `getSessionOAuthToken`, target-aware `rejectSessionMatches` |
| `src/utils/enricher.js` | Modify | Import `similarity.js`; pass explicit `'mangaupdates'` cache target to `store.js` |
| `src/utils/anilistEnricher.js` | Create | GraphQL `Page` search, multi-title/synonym scoring, `NOVEL`/`ONE_SHOT` penalty, `idMal` tie-breaker, `al_cache` |
| `src/utils/anilistOAuth.js` | Create | Env validation, 48-char CSRF state generator, authorize URL builder, code-to-token exchange |
| `src/utils/anilistImporter.js` | Create | `Viewer` + `MediaListCollection` pre-read, skip existing `mediaId`s, paced `SaveMediaListEntry` loop |
| `src/exporters/mangaupdates.js` | Modify | Add `escapeCdata` and `exportToMalXml(subscriptions)` alongside `exportToMUTxt` / `exportToPlainTxt` |
| `src/server.js` | Modify | Add `/api/config`, dual-target `/api/enrich` + `/api/update`, `/api/download/:id/malXml`, `/api/auth/anilist/login`, `/api/auth/anilist/callback`, `/api/import/anilist`, 3 new rate limiters |
| `public/index.html` | Modify | Dual Step 1 verify buttons, Step 2 `Import Directly to AniList` + `MAL XML` buttons, `#importModal`, `#importBanner`, updated 3 import guides |
| `public/styles.css` | Modify | Styling for dual verify grid, `#importBanner`, import modal progress stats, verified badge state |
| `public/app.js` | Rewrite/Extend | Startup `/api/config` + `URLSearchParams` restore (`history.replaceState`), dual-target review/enrich flows, OAuth redirect + auto-import + polling |
| `.gitignore` | Modify | Ignore `cache_anilist.json` |
| `README.md` | Modify | Document AniList OAuth env vars and dual local/Render Developer App setup |
| `test/*.test.js` | Create/Modify | Unit, security, and HTTP integration tests across all new & modified modules |

---

## 3. Detailed Module & Schema Specifications

### 3.1 `src/utils/errors.js`
Add `OAuthExpiredError`:
```js
export class OAuthExpiredError extends AppError {
  constructor(message = 'Your AniList authorization expired or was revoked. Please reconnect and try again.') {
    super(message, { code: 'oauth_expired', httpStatus: 401 });
  }
}
```

### 3.2 `src/utils/similarity.js`
Shared title normalization and similarity calculation:
* **`normalizeAlphanumeric(str)`**: `String(str || '').toLowerCase().replace(/[^a-z0-9]/g, '')` (returns `""` for purely non-ASCII/punctuation titles).
* **`calculateSimilarity(a, b)`**:
  1. `normalize = (str) => str.toLowerCase().replace(/[^a-z0-9\s]/g, '').trim()`.
  2. `s1 = normalize(a)`, `s2 = normalize(b)`; if `!s1 || !s2`, return `0`.
  3. If `s1 === s2`, return `1.0`.
  4. Word-token Jaccard: `tokens1 = new Set(s1.split(/\s+/))`, `tokens2 = new Set(s2.split(/\s+/))`, `jaccardScore = |intersection| / |union|`.
  5. Levenshtein similarity: computed when `Math.abs(s1.length - s2.length) < 5`, as `1 - distance / Math.max(s1.length, s2.length)`.
  6. Short-string guard: if `s1.length < 5 || s2.length < 5`, return `levScore`; else return `Math.max(jaccardScore, levScore)`.

### 3.3 `src/utils/http.js`
* **`cooldowns`**: `{ weebcentral: 0, mangaupdates: 0, anilist: 0 }` (all 3 cleared by `resetCooldowns()`).
* **Proactive Rate-Limit Header Guard**:
  * On responses where `upstream === 'anilist'`, inspect `res.headers?.get?.('x-ratelimit-remaining')` and `res.headers?.get?.('x-ratelimit-reset')`:
  * If `remaining === '0'`:
    * Parse `rawReset = Number(resetHeader)`.
    * Convert seconds to ms if `< 1e12` (`rawReset * 1000`), else `rawReset`; fallback to `Date.now() + 60_000` if non-finite.
    * Clamp `Math.max(Date.now(), resetAtMs)` and call `tripCooldown('anilist', resetAtMs)`.
* **Authenticated `401` Distinction (`treat401AsAuthError = false`)**:
  * In `fetchWithRetry(url, { ..., treat401AsAuthError = false })`:
  * When `treat401AsAuthError === true` and `res.status === 401`, throw `new OAuthExpiredError()` **before** `detectUpstreamBlock` (which would otherwise treat `401` as a `502` Cloudflare block).

### 3.4 `src/utils/anilistEnricher.js`
* **Endpoint & GraphQL Query**: `POST https://graphql.anilist.co` (`Content-Type: application/json`, `Accept: application/json`) via `fetchWithRetry(..., { upstream: 'anilist', maxRetries: 2 })`:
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
* **Multi-Title Scoring & Format Penalty**:
  * Gather candidates: `[media.title?.english, media.title?.romaji, media.title?.native, ...(media.synonyms || [])].filter(Boolean)`.
  * Evaluate **every** result in `data.data.Page.media` (never short-circuiting on an exact `NOVEL` match before checking `MANGA` candidates):
    * Exact match: `normalizedSearch && candidates.some(c => normalizeAlphanumeric(c) === normalizedSearch)` → base score `1.0`, `isExactBase = true`.
    * Fuzzy match: `Math.max(0, ...candidates.map(c => calculateSimilarity(title, c)))`, `isExactBase = false`.
    * Format penalties:
      * If `media.format === 'NOVEL'` and `!lowerTitle.includes('novel')` → `score -= 0.5`.
      * If `media.format === 'ONE_SHOT'` and `!lowerTitle.includes('one shot') && !lowerTitle.includes('oneshot')` → `score -= 0.25`.
    * Tie-breaker: when `score === highestScore`, prefer `media` with non-null `media.idMal` over `null`.
  * Cutoff: if `!bestMatch || highestScore < 0.4`, return `null`.
  * Clamp stored `al_score = Math.min(1.0, Math.max(0, highestScore))`.
  * `al_match_type`: `bestWasExactBase && highestScore >= 0.99 ? 'exact' : 'fuzzy'`.
  * Display title (`al_title`): `bestMatch.title?.english || bestMatch.title?.romaji || bestMatch.title?.native || title`.
* **Pacing & Slot Reservation**:
  * `CONCURRENCY = 2` with `900` ms synchronous slot reservation (`reserveRateLimitSlot(sleepImpl)`), plus `resetAniListEnricherDelay()` for tests.
* **Cache & Subscription Shape**:
  * Cache (`'anilist'` target): `{ id, idMal, title, url, year, format, image, al_score, al_match_type }`.
  * Subscription merge (preserving all existing fields including `mu_*`):
    `al_id`, `al_id_mal`, `al_title`, `al_url`, `al_year`, `al_format`, `al_image`, `al_score`, `al_match_type`.
  * Skips items where `sub.al_id !== undefined`.
  * Re-throws `RateLimitError` and `UpstreamBlockedError`; logs other per-item failures and yields `null` (`al_match_type: 'none'`).

### 3.5 `src/utils/anilistOAuth.js`
* **Env Vars**: `ANILIST_CLIENT_ID`, `ANILIST_CLIENT_SECRET`, `ANILIST_REDIRECT_URI`.
* **`isAniListOAuthConfigured(env = process.env)`**: Returns `Boolean(env.ANILIST_CLIENT_ID && env.ANILIST_CLIENT_SECRET && env.ANILIST_REDIRECT_URI)`.
* **`generateOAuthState()`**: `crypto.randomBytes(24).toString('hex')` (48-char lowercase hex).
* **`buildAuthorizeUrl(state, env = process.env)`**:
  `https://anilist.co/api/v2/oauth/authorize?client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&state=${encodeURIComponent(state)}`.
* **`exchangeCodeForToken(code, { fetchImpl = globalThis.fetch, env = process.env } = {})`**:
  * Sends `POST https://anilist.co/api/v2/oauth/token` with `AbortController` `15_000` ms timeout, JSON body `{ grant_type: 'authorization_code', client_id, client_secret, redirect_uri, code }`.
  * Throws `UpstreamHttpError('anilist', res.status, ...)` if `!res.ok` or `!data.access_token`.
  * Returns `{ accessToken: data.access_token, expiresIn: data.expires_in ?? null }`.

### 3.6 `src/utils/anilistImporter.js`
* **Queries & Mutations (`POST https://graphql.anilist.co` with `Authorization: Bearer ${accessToken}` and `treat401AsAuthError: true`)**:
  1. `query { Viewer { id name } }` → extracts `viewerId`.
  2. `query ($userId: Int) { MediaListCollection(userId: $userId, type: MANGA) { lists { entries { mediaId } } } }` → builds `existingIds = new Set()` across every list (`CURRENT`, `COMPLETED`, `PLANNING`, `PAUSED`, `DROPPED`, `REPEATING`).
  3. Filters `mediaIds = [...new Set(uniqueValidAlIds)]` into:
     * `skipped` (`existingIds.has(id)`)
     * `toAdd` (`!existingIds.has(id)`)
  4. Initial progress callback: `{ current: skipped, total: mediaIds.length, added: 0, skipped, failed: 0 }`.
  5. Sequential loop (`CONCURRENCY = 1`, `delayMs = 1_100` ms configurable via options for tests) over `toAdd`:
     * Executes:
       ```graphql
       mutation ($mediaId: Int) {
         SaveMediaListEntry(mediaId: $mediaId, status: CURRENT) {
           id
           mediaId
           status
         }
       }
       ```
     * On success (`!data.errors?.length`): `added++`.
     * On per-item GraphQL error or non-fatal `5xx`: `failed++` and continues.
     * On `OAuthExpiredError` (`401`) or `RateLimitError` (`429` / exhausted): attaches `err.progress = { current, total, added, skipped, failed }` and re-throws so the session records partial counts before clearing the token.
     * Calls `await onProgress?.({ current: skipped + added + failed, total, added, skipped, failed })` and sleeps `delayMs` between writes.
* Returns `{ total, added, skipped, failed }`.

### 3.7 `src/exporters/mangaupdates.js`
Add `escapeCdata` and `exportToMalXml(subscriptions)`:
* **`escapeCdata(str)`**: `String(str || '').replace(/]]>/g, ']]]]><![CDATA[>')`.
* **`exportToMalXml(subscriptions)`**:
  * Filters `sub => Number.isInteger(sub.al_id_mal) && sub.al_id_mal > 0`, deduplicating by `sub.al_id_mal`.
  * Builds `<myanimelist><myinfo><user_export_type>2</user_export_type></myinfo>...</myanimelist>` with each `<manga>` entry containing `<manga_mangadb_id>`, `<manga_title><![CDATA[${escapeCdata(title)}]]></manga_title>`, `<my_read_volumes>0</my_read_volumes>`, `<my_read_chapters>0</my_read_chapters>`, `<my_status>Reading</my_status>`, `<my_score>0</my_score>`, and `<update_on_import>1</update_on_import>`.

### 3.8 `src/utils/store.js`
* **Dual-Target Cache (`'mangaupdates' | 'anilist'`)**:
  * Refactor file-cache state into reusable `createFileCacheBackend(filePath)` managing `map`, `dirty`, `version`, `flushTimer`, `writeChain`, `load()`, `scheduleFlush()`, `flushSync()`, `close()`.
  * `initStore({ mongoUri, cacheFilePath, anilistCacheFilePath, mongoClientFactory })`:
    * `alCacheFilePath` defaults to `cache_anilist.json` at repo root.
    * MongoDB collections: `mu_cache`, `al_cache`, and `sessions`.
    * MongoDB indexes on `sessions`:
      * `{ expiresAt: 1 }, { expireAfterSeconds: 0 }`
      * `{ 'oauth.anilistState': 1 }, { sparse: true }`
  * `getCachedMatch(key, target = 'mangaupdates')` and `setCachedMatch(key, value, target = 'mangaupdates')` route to `mu_cache` or `al_cache`.
* **Extended Session Document**:
  ```json
  {
    "_id": "<uuid>",
    "userId": "...",
    "status": "queued | scraping | ready | enriching | complete | error",
    "scrape": { "current": 0, "total": null },
    "enrichment": {
      "mangaupdates": { "status": "idle | enriching | complete | error", "current": 0, "total": 0, "error": null },
      "anilist":      { "status": "idle | enriching | complete | error", "current": 0, "total": 0, "error": null }
    },
    "import": {
      "anilist": { "status": "idle | importing | complete | error", "current": 0, "total": 0, "added": 0, "skipped": 0, "failed": 0, "error": null }
    },
    "oauth": {
      "anilistState": null,
      "anilistToken": null
    },
    "subscriptions": [],
    "error": null,
    "errorCode": null,
    "retryAfterSeconds": null,
    "createdAt": "...",
    "expiresAt": "..."
  }
  ```
* **OAuth & Projection Methods**:
  * `formatSessionResponse(doc, summary)`: excludes `doc.oauth` completely; exposes `enrichment`, `import`, and `anilistConnected: Boolean(doc.oauth?.anilistToken)`.
  * `consumeSessionOAuthState(state)`: atomically locates active session by `oauth.anilistState === state`, clears `oauth.anilistState = null`, slides `expiresAt`, and returns `formatSessionResponse(doc, true)` (or `null` if expired/absent).
  * `getSessionOAuthToken(sessionId)`: returns `doc.oauth?.anilistToken || null` for active sessions only (never returned over public GET endpoints).
  * `rejectSessionMatches(sessionId, indices, target = 'mangaupdates')`: validates `target` in `['mangaupdates', 'anilist']`; resets `mu_*` fields when `'mangaupdates'` or `al_id: null, al_id_mal: null, al_title: sub.title, al_url: null, al_year: null, al_score: 0, al_match_type: 'none'` when `'anilist'`.

---

## 4. API Routes, Frontend Flow & Security

### 4.1 Express Routes (`src/server.js`)
* **`GET /api/config`**: returns `200 { anilistOAuthEnabled: isAniListOAuthConfigured() }`.
* **`POST /api/enrich`**: accepts `target: 'mangaupdates' | 'anilist'`. Rejects `409` if `queued`/`scraping`/`error`, if the *other* target is `'enriching'`, or if `import.anilist.status === 'importing'`. Restores `session.status` to `'complete'` on error if the other target already completed, else `'ready'`.
* **`POST /api/update`**: accepts `target` (`'mangaupdates'` default, or `'anilist'`); rejects `409` while `queued`/`scraping`/`enriching` or `import.anilist.status === 'importing'`.
* **`GET /api/download/:sessionId/:format`**: accepts `'muTxt'`, `'plainTxt'`, `'malXml'` (`application/xml; charset=utf-8` + `_mal.xml` filename).
* **`GET /api/auth/anilist/login?sessionId=<uuid>`** (`authLimiter`: `15` / `10` min): checks OAuth configured (`503`), UUID (`400`), session exists (`404`), `enrichment.anilist.status === 'complete'` (`409`), saves 48-char `anilistState`, redirects `302` to AniList authorize URL.
* **`GET /api/auth/anilist/callback`** (`authCallbackLimiter`: `30` / `10` min): validates `state` hex format, atomically consumes via `store.consumeSessionOAuthState(state)` (`/?anilist=expired` if null), redirects `/?sessionId=...&anilist=denied` on `req.query.error`, exchanges `code` via `exchangeCodeForToken`, saves `oauth.anilistToken`, and redirects `302 /?sessionId=...&anilist=connected`.
* **`POST /api/import/anilist`** (`importLimiter`: `10` / `10` min): checks UUID (`400`), session (`404`), AniList verified (`409`), no active enrichment (`409`), idempotent if `'importing'` (`200`), `'anilist'` cooldown (`429`), internal `accessToken` (`401 oauth_required`), runs `importToAniList` with throttled `1_000` ms updates, and clears `'oauth.anilistToken': null` in `finally`.

### 4.2 Frontend (`public/index.html`, `public/styles.css`, `public/app.js`)
* Startup fetches `GET /api/config` and parses `?sessionId=&anilist=`, immediately calling `window.history.replaceState({}, '', window.location.pathname)`, restoring the session, and auto-starting `startAniListImport()` on `anilist === 'connected'` (or displaying clear `#errorBanner` guidance on `denied`/`expired`/`error`).
* Step 1 renders two target buttons (`Verify with MangaUpdates` and `Verify with AniList`) with `"✓ Verified"` states; Step 2 shows contextual download/import buttons (`Import Directly to AniList`, `MAL XML`, `MangaUpdates Links`, `Simple List`).
* `#reviewModal` handles both `mangaupdates` (`mu_*`) and `anilist` (`al_*`) low-confidence matches via XSS-safe DOM creation (`textContent` + `safeHttpUrl`).
* `#importModal` polls `?summary=1` with an `inFlight` lock and displays `#importStats` (`Added`, `Skipped existing`, `Failed`), rendering a persistent `#importBanner` on completion.
* Import guides update to: **AniList** (1-Click Direct), **MyAnimeList & Mangafire** (Direct MAL XML), **Comix** (MangaUpdates `.txt`).

### 4.3 Security & Environment Setup
* `ANILIST_CLIENT_SECRET` never leaves server; `oauth` fields stripped from all GET session responses; atomic single-use `state` prevents replay; open-redirect prevented by relative `/` redirects; CDATA `]]>` escaped in XML; zero `innerHTML`.
* `.gitignore` adds `cache_anilist.json`.
* `README.md` documents creating separate Local (`http://localhost:6767/api/auth/anilist/callback`) and Render (`https://<service>.onrender.com/api/auth/anilist/callback`) AniList OAuth apps due to AniList's single-redirect-URI constraint.

---

## 5. Automated Testing Plan (`node --test`)

All **871** existing tests continue passing alongside offline injected tests (`{ fetchImpl, sleepImpl, store, mongoClientFactory }`):
1. `test/similarity.test.js`: `normalizeAlphanumeric`, `calculateSimilarity` (exact, Jaccard, Levenshtein, short strings, CJK/punctuation).
2. `test/http.test.js`: `'anilist'` proactive `X-RateLimit-Remaining: 0` + `X-RateLimit-Reset` cooldown on `200`, `treat401AsAuthError` (`OAuthExpiredError`).
3. `test/anilistEnricher.test.js`: multi-title/synonym matching, `NOVEL`/`ONE_SHOT` penalties beating exact novel hits, `idMal` tie-breaking, non-ASCII safety, `al_cache`, `mu_*` preservation, `RateLimitError`/`UpstreamBlockedError` propagation.
4. `test/anilistOAuth.test.js`: config checks, 48-hex state uniqueness, URL encoding, token exchange success/failure.
5. `test/anilistImporter.test.js`: `Viewer` + `MediaListCollection` skip-existing logic, `al_id` deduplication, `SaveMediaListEntry` pacing, per-item failure resilience, `401`/`429` partial-progress abort.
6. `test/exporters.test.js` & `test/store.test.js`: `exportToMalXml` + CDATA escaping; isolated `mu_cache`/`al_cache`, sparse index, atomic `consumeSessionOAuthState`, `oauth` secret omission, target-scoped `rejectSessionMatches`.
7. `test/server.test.js` & `test/frontend.test.js`: `/api/config`, dual-target `/api/enrich` + `409` cross-lock, `/api/download/:id/malXml`, OAuth `/login` + `/callback` flows, `/api/import/anilist` + token wipe, frontend `#importModal`/`#anilistImportBtn`/`readJsonSafe`/`history.replaceState` checks.
