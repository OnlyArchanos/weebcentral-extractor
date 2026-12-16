# AniList Matching, Direct MAL XML Export, and 1-Click OAuth Import Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add unauthenticated AniList GraphQL matching (`Verify with AniList`), direct MyAnimeList XML export (`exportToMalXml`), and 1-click AniList OAuth 2.0 direct list import (`Skip existing`) to `weebcentral-extractor` without breaking any existing MangaUpdates/Comix flow.

**Architecture:** Extract shared string similarity primitives (`src/utils/similarity.js`), generalize upstream cooldown/401-auth handling in `src/utils/http.js` and dual-target file/Mongo persistence in `src/utils/store.js`, build focused AniList enricher/OAuth/importer modules (`anilistEnricher.js`, `anilistOAuth.js`, `anilistImporter.js`), add `exportToMalXml` to `src/exporters/mangaupdates.js`, wire dual-target routes + OAuth endpoints into `src/server.js`, and upgrade the vanilla DOM frontend (`public/`). Everything runs on Node >= 18 with zero new npm dependencies.

**Tech Stack:** Node.js >= 18 ESM, Express 4, MongoDB 6, built-in `node:test` + `node:assert/strict`, vanilla HTML/CSS/JS DOM APIs.

---

## Global Constraints

- **Node & Dependencies:** `engines.node >= 18.0.0`, zero new entries in `package.json` `dependencies`.
- **Optional OAuth Credentials:** `ANILIST_CLIENT_ID`, `ANILIST_CLIENT_SECRET`, `ANILIST_REDIRECT_URI` are optional; unauthenticated `Verify with AniList` and `MAL XML` export MUST work even when OAuth env vars are unset.
- **Zero Clobbering Across Targets:** MangaUpdates enrichment writes `mu_*` fields and `mu_cache`; AniList enrichment writes `al_*` fields and `al_cache`. Neither overwrites the other.
- **Secret Isolation:** `oauth.anilistState` and `oauth.anilistToken` MUST NEVER appear in any `GET /api/session/*` response or public config. `ANILIST_CLIENT_SECRET` stays strictly server-side.
- **OAuth Write Policy:** `Import Directly to AniList` pre-reads `Viewer` + `MediaListCollection` and ONLY adds missing manga with status `CURRENT` (`Skip existing`); it never overwrites existing AniList list entries.
- **Security Rules:** Zero `innerHTML` in `public/app.js`; validate external URLs with `safeHttpUrl`; `rel="noopener noreferrer"` on every `target="_blank"`; escape `]]>` via `escapeCdata` in MAL XML; atomic single-use OAuth `state` + relative `/?...` callbacks.
- **Test Gate:** All `871` baseline `node --test` tests remain green AND this plan adds `>= 500` new tests/checks (Phase 1: `>= 120`, Phase 2: `>= 120`, Phase 3: `>= 140`, Phase 4: `>= 120`) for a verified final suite total of **`>= 1,371` passing tests, `0` failures, `0` skipped**.
- **Shell Note:** On Windows PowerShell 5.1, chain commands with `; if ($?) { ... }` instead of `&&`.

---

## Phase 1: Core Primitives, Similarity, Error Taxonomy & HTTP Guardrails

### Task 1.1: Add `OAuthExpiredError` to Error Taxonomy

**Files:**
- Modify: `src/utils/errors.js:57-66`
- Test: `test/errors.test.js:1-70`

**Interfaces:**
- Consumes: `AppError` in `src/utils/errors.js`
- Produces: `export class OAuthExpiredError extends AppError` (`code: 'oauth_expired'`, `httpStatus: 401`, default message `'Your AniList authorization expired or was revoked. Please reconnect and try again.'`)

- [ ] **Step 1: Write the failing test**

Edit `test/errors.test.js` to import `OAuthExpiredError` and verify its prototype, status code, error code, and custom/default messages:

```js
import {
  AppError,
  ValidationError,
  ProfileNotFoundError,
  PrivateProfileError,
  UpstreamBlockedError,
  RateLimitError,
  UpstreamHttpError,
  OAuthExpiredError
} from '../src/utils/errors.js';

// Add inside existing taxonomy case table or as new test:
test('OAuthExpiredError sets 401 status, oauth_expired code, and preserves custom/default message', () => {
  const def = new OAuthExpiredError();
  assert.ok(def instanceof Error);
  assert.ok(def instanceof AppError);
  assert.ok(def instanceof OAuthExpiredError);
  assert.equal(def.name, 'OAuthExpiredError');
  assert.equal(def.code, 'oauth_expired');
  assert.equal(def.httpStatus, 401);
  assert.equal(def.retryAfterSeconds, null);
  assert.match(def.message, /expired or was revoked/i);

  const custom = new OAuthExpiredError('Token missing');
  assert.equal(custom.message, 'Token missing');
  assert.equal(custom.httpStatus, 401);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/errors.test.js`
Expected: FAIL (`SyntaxError: The requested module '../src/utils/errors.js' does not provide an export named 'OAuthExpiredError'`)

- [ ] **Step 3: Write minimal implementation**

Append to `src/utils/errors.js`:

```js
export class OAuthExpiredError extends AppError {
  constructor(
    message = 'Your AniList authorization expired or was revoked. Please reconnect and try again.'
  ) {
    super(message, { code: 'oauth_expired', httpStatus: 401 });
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/errors.test.js`
Expected: PASS

- [ ] **Step 5: Logic & Edge-Case Audit Checklist**
  - Verify `OAuthExpiredError` inherits from `AppError` so Express error middleware maps it directly to HTTP `401` + JSON `{ error, code: 'oauth_expired', retryAfterSeconds: null }`.
  - Verify passing `''` vs `undefined`: `new OAuthExpiredError(undefined)` uses default string, avoiding empty error payloads.

- [ ] **Step 6: Commit**

```bash
git add src/utils/errors.js test/errors.test.js
git commit -m "feat(errors): add OAuthExpiredError with 401 status"
```

---

### Task 1.2: Extract Shared Similarity Utilities (`src/utils/similarity.js`) & Update `enricher.js`

**Files:**
- Create: `src/utils/similarity.js`
- Modify: `src/utils/enricher.js:1-60`, `src/utils/enricher.js:111-188`
- Create: `test/similarity.test.js`

**Interfaces:**
- Consumes: none
- Produces (`src/utils/similarity.js`):
  - `export function normalizeAlphanumeric(str)` -> lowercase alphanumeric-only string (`""` if non-ASCII/empty)
  - `export function calculateSimilarity(a, b)` -> number in `[0, 1]`
- Backward Compatibility (`src/utils/enricher.js`):
  - Imports `{ calculateSimilarity, normalizeAlphanumeric } from './similarity.js'`
  - Re-exports `export { calculateSimilarity }` so existing callers (`test/enricher.test.js`, `test/comprehensive.test.js`) stay unchanged
  - Passes explicit `'mangaupdates'` target to `store.getCachedMatch(title, 'mangaupdates')` and `store.setCachedMatch(title, ..., 'mangaupdates')`

- [ ] **Step 1: Write the failing test**

Create `test/similarity.test.js`:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAlphanumeric, calculateSimilarity } from '../src/utils/similarity.js';
import { calculateSimilarity as reexportedSimilarity } from '../src/utils/enricher.js';

test('normalizeAlphanumeric strips punctuation/spaces/non-ASCII and handles nullish inputs', () => {
  assert.equal(normalizeAlphanumeric('Solo Leveling!!'), 'sololeveling');
  assert.equal(normalizeAlphanumeric('Re:ZERO -Starting Life-'), 'rezerostartinglife');
  assert.equal(normalizeAlphanumeric('  100%  '), '100');
  assert.equal(normalizeAlphanumeric('東京喰種'), '');
  assert.equal(normalizeAlphanumeric(null), '');
  assert.equal(normalizeAlphanumeric(undefined), '');
  assert.equal(normalizeAlphanumeric('   '), '');
});

test('calculateSimilarity handles exact, Jaccard, Levenshtein, short strings, and re-export parity', () => {
  assert.equal(calculateSimilarity('One Piece!', 'one piece'), 1.0);
  assert.ok(calculateSimilarity('The Seven Deadly Sins', 'Seven Deadly Sins') >= 0.75);
  assert.ok(calculateSimilarity('Berserk', 'Bersrk') > 0.7);
  assert.equal(calculateSimilarity('ab', 'ac'), 0.5);
  assert.equal(calculateSimilarity('ab', 'abcdefg'), 0);
  assert.equal(calculateSimilarity('東京喰種', '???'), 0);
  assert.equal(calculateSimilarity('', 'Berserk'), 0);
  assert.equal(calculateSimilarity, reexportedSimilarity);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/similarity.test.js`
Expected: FAIL (`ERR_MODULE_NOT_FOUND: Cannot find module '.../src/utils/similarity.js'`)

- [ ] **Step 3: Write minimal implementation**

Create `src/utils/similarity.js`:

```js
/**
 * Normalize a string to lowercase ASCII alphanumeric characters only (used for exact title checks).
 * Returns an empty string for purely non-ASCII, punctuation, or blank inputs.
 * @param {string} str
 * @returns {string}
 */
export function normalizeAlphanumeric(str) {
  return String(str || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Calculate similarity between two titles using token Jaccard index and Levenshtein distance.
 * Returns 0 if either input is empty or normalizes to an empty ASCII string.
 * @param {string} a
 * @param {string} b
 * @returns {number} Similarity score in [0, 1]
 */
export function calculateSimilarity(a, b) {
  if (!a || !b) return 0;

  const normalize = (str) => String(str).toLowerCase().replace(/[^a-z0-9\s]/g, '').trim();
  const s1 = normalize(a);
  const s2 = normalize(b);
  if (!s1 || !s2) return 0;

  if (s1 === s2) return 1.0;

  const tokens1 = new Set(s1.split(/\s+/));
  const tokens2 = new Set(s2.split(/\s+/));
  if (tokens1.size === 0 || tokens2.size === 0) return 0;

  const intersection = new Set([...tokens1].filter((x) => tokens2.has(x)));
  const union = new Set([...tokens1, ...tokens2]);
  const jaccardScore = intersection.size / union.size;

  let levScore = 0;
  if (Math.abs(s1.length - s2.length) < 5) {
    const matrix = [];
    for (let i = 0; i <= s2.length; i++) matrix[i] = [i];
    for (let j = 0; j <= s1.length; j++) matrix[0][j] = j;

    for (let i = 1; i <= s2.length; i++) {
      for (let j = 1; j <= s1.length; j++) {
        if (s2.charAt(i - 1) === s1.charAt(j - 1)) {
          matrix[i][j] = matrix[i - 1][j - 1];
        } else {
          matrix[i][j] = Math.min(
            matrix[i - 1][j - 1] + 1,
            matrix[i][j - 1] + 1,
            matrix[i - 1][j] + 1
          );
        }
      }
    }
    const distance = matrix[s2.length][s1.length];
    const maxLength = Math.max(s1.length, s2.length);
    levScore = maxLength > 0 ? 1 - distance / maxLength : 0;
  }

  if (s1.length < 5 || s2.length < 5) {
    return levScore;
  }

  return Math.max(jaccardScore, levScore);
}
```

Update `src/utils/enricher.js`:
- Replace the inline `calculateSimilarity` definition with:
  ```js
  import { calculateSimilarity, normalizeAlphanumeric } from './similarity.js';
  export { calculateSimilarity };
  ```
- Replace lines 142-150 inline lowercase regexes with `normalizeAlphanumeric(title)`, `normalizeAlphanumeric(muTitle)`, `normalizeAlphanumeric(hitTitle)`.
- Update cache calls on lines 111, 154, and 187 to pass explicit `'mangaupdates'` target:
  - `await store.getCachedMatch(title, 'mangaupdates')`
  - `await store.setCachedMatch(title, formatted, 'mangaupdates')`
  - `await store.setCachedMatch(title, finalResult, 'mangaupdates')`
- Note: Also test if `enricher.js` cache calls still pass against custom mocked `store` objects that ignore a 2nd argument — yes, JS ignores extra arguments on mock functions in `enricher.test.js`! Let's verify all of `test/enricher.test.js` after editing.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/similarity.test.js test/enricher.test.js`
Expected: PASS

- [ ] **Step 5: Logic & Edge-Case Audit Checklist**
  - Verify `normalizeAlphanumeric(0)` returns `'0'` ONLY if `String(0)` — wait: `String(str || '')` converts falsy `0` or `''` to `''`; wait: for a manga literally named `0`, `str === 0`? Using `str == null ? '' : String(str)` handles numeric titles like `0` cleanly while turning `null`/`undefined` into `''`! Check both `normalizeAlphanumeric` and `normalize` in `similarity.js` for `str == null ? '' : String(str)`.
  - Verify existing `enricher.test.js` assertions work without modification when passing `'mangaupdates'` as the 2nd arg to `getCachedMatch`/`setCachedMatch`.

- [ ] **Step 6: Commit**

```bash
git add src/utils/similarity.js src/utils/enricher.js test/similarity.test.js
git commit -m "refactor(similarity): extract shared title matching helpers and explicit mu cache target"
```

---

### Task 1.3: Add AniList Cooldown, Proactive Header Guard & `treat401AsAuthError` to `src/utils/http.js`

**Files:**
- Modify: `src/utils/http.js:1-179`
- Modify: `test/http.test.js`

**Interfaces:**
- Consumes: `OAuthExpiredError`, `UpstreamBlockedError`, `RateLimitError`, `UpstreamHttpError` from `src/utils/errors.js`
- Produces:
  - `cooldowns.anilist` tracked & cleared by `resetCooldowns()`, readable via `getCooldownRemainingMs('anilist')`
  - Proactive `x-ratelimit-remaining === '0'` + `x-ratelimit-reset` check on `'anilist'` responses (Unix seconds `< 1e12` converted `* 1000`, past/invalid fallback handled safely, current 200 OK response still returned)
  - `fetchWithRetry(url, { ..., treat401AsAuthError = false })`: throws `OAuthExpiredError` on HTTP `401` before `detectUpstreamBlock` when `true`

- [ ] **Step 1: Write the failing test**

Add to `test/http.test.js`:

```js
import { UpstreamBlockedError, RateLimitError, UpstreamHttpError, OAuthExpiredError } from '../src/utils/errors.js';

test('anilist cooldown tracks resetCooldowns, proactive X-RateLimit-Remaining: 0, and treat401AsAuthError', async () => {
  tripCooldown('anilist', Date.now() + 20_000);
  assert.ok(getCooldownRemainingMs('anilist') > 15_000);
  resetCooldowns();
  assert.equal(getCooldownRemainingMs('anilist'), 0);

  // Proactive header guard on 200 OK returns 200 first, then blocks next call
  const futureEpochSec = Math.floor((Date.now() + 30_000) / 1000);
  const res200 = await fetchWithRetry('https://graphql.anilist.co', {
    upstream: 'anilist',
    method: 'POST',
    fetchImpl: async () =>
      mockRes({
        status: 200,
        headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(futureEpochSec) },
        text: '{"data":{}}'
      })
  });
  assert.equal(res200.status, 200);
  assert.ok(getCooldownRemainingMs('anilist') > 20_000);

  await assert.rejects(
    () => fetchWithRetry('https://graphql.anilist.co', { upstream: 'anilist', fetchImpl: async () => mockRes({ status: 200 }) }),
    RateLimitError
  );

  resetCooldowns();

  // treat401AsAuthError: true throws OAuthExpiredError instead of UpstreamBlockedError
  await assert.rejects(
    () =>
      fetchWithRetry('https://graphql.anilist.co', {
        upstream: 'anilist',
        treat401AsAuthError: true,
        fetchImpl: async () => mockRes({ status: 401, text: '{"errors":[{"message":"Invalid token"}]}' })
      }),
    OAuthExpiredError
  );

  // treat401AsAuthError: true still blocks 403 as UpstreamBlockedError
  await assert.rejects(
    () =>
      fetchWithRetry('https://graphql.anilist.co', {
        upstream: 'anilist',
        treat401AsAuthError: true,
        fetchImpl: async () => mockRes({ status: 403, text: 'Forbidden' })
      }),
    UpstreamBlockedError
  );
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/http.test.js`
Expected: FAIL (cooldown `'anilist'` not set on `X-RateLimit-Remaining: 0`, and `401` throws `UpstreamBlockedError` instead of `OAuthExpiredError`)

- [ ] **Step 3: Write minimal implementation**

Update `src/utils/http.js`:
1. Import `OAuthExpiredError` from `./errors.js`.
2. Initialize `cooldowns = { weebcentral: 0, mangaupdates: 0, anilist: 0 }`.
3. Destructure `treat401AsAuthError = false` in `fetchWithRetry` options.
4. Immediately before `detectUpstreamBlock(upstream, res.status, text)`:
   ```js
   if (upstream === 'anilist' && res.headers?.get?.('x-ratelimit-remaining') === '0') {
     const rawReset = Number(res.headers?.get?.('x-ratelimit-reset'));
     const resetAtMs =
       Number.isFinite(rawReset) && rawReset > 0
         ? rawReset < 1e12
           ? rawReset * 1000
           : rawReset
         : Date.now() + 60_000;
     tripCooldown('anilist', Math.max(Date.now(), resetAtMs));
   }

   if (treat401AsAuthError && res.status === 401) {
     throw new OAuthExpiredError();
   }
   ```
   Wait: check placement! Putting the `x-ratelimit-remaining === '0'` guard BEFORE `if (res.status === 429)` AND BEFORE `detectUpstreamBlock` ensures that even if AniList sends `429` or `200` with `x-ratelimit-remaining: 0`, the cooldown window is recorded cleanly (and if `429` arrives with a `retry-after` header too, `tripCooldown` takes `Math.max` monotonically!). Even better, if `res.status === 200` with `x-ratelimit-remaining: 0`, the current call returns `200` cleanly without throwing, and subsequent calls fail fast!

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/http.test.js`
Expected: PASS

- [ ] **Step 5: Logic & Edge-Case Audit Checklist**
  - What if `x-ratelimit-reset` is in the past (e.g. `1000` epoch sec from clock skew)? `Math.max(Date.now(), resetAtMs)` equals `Date.now()`, so `getCooldownRemainingMs('anilist')` is `0` (does not lock out for 60s on a past reset timestamp; wait — what if clock skew makes `resetAtMs` 1ms past when it actually already reset? Returning `0` means next request goes through safely instead of stalling unnecessarily).
  - What if `x-ratelimit-remaining` is `'0'` with `'invalid'` or `null` reset header? `Number(null)` is `0`, `rawReset > 0` is `false` → falls back to `Date.now() + 60_000`. Wait: `Number('')` is `0` too, and `rawReset > 0` prevents treating empty string as epoch 0 (`1970`)! Good catch!
  - What if `treat401AsAuthError: true` is NOT set on unauthenticated calls (MangaUpdates / WeebCentral / public AniList search)? Existing `401 -> UpstreamBlockedError` behavior stays intact.

- [ ] **Step 6: Commit**

```bash
git add src/utils/http.js test/http.test.js
git commit -m "feat(http): add anilist cooldown header guard and OAuth 401 distinction"
```

---

### Task 1.4: Phase 1 Verification & 120+ Matrix Tests

**Files:**
- Modify: `test/similarity.test.js`
- Modify: `test/http.test.js`
- Modify: `test/errors.test.js`

**Interfaces:**
- Consumes: `similarity.js`, `errors.js`, `http.js`, `enricher.js`

- [ ] **Step 1: Add Phase 1 matrix subtests (`>= 120` subtests)**
  - In `test/similarity.test.js`: 70 parameterized subtests across exact ASCII punctuation variants, CJK/Korean/emoji zero-ASCII strings, numeric titles (`"0"`, `"86"`, `"999"`), short-string `< 5` chars, length-diff `>= 5`, token reordering, and `enricher.js` cache-isolation check.
  - In `test/http.test.js`: 45 subtests across `x-ratelimit-remaining` (`'0'`, `'1'`, `'89'`, missing) x `x-ratelimit-reset` (Unix sec, Unix ms, invalid `'abc'`, `null`, past timestamp), upstream isolation (`'anilist'` cooldown doesn't affect `'weebcentral'`/`'mangaupdates'`), and `treat401AsAuthError` x statuses (`200`, `401`, `403`, `429`, `500`).
  - In `test/errors.test.js`: 10 subtests validating `OAuthExpiredError` serialization fields (`name`, `code`, `httpStatus`, `message`, `retryAfterSeconds`) across empty/custom/default args.

- [ ] **Step 2: Run Phase 1 full regression suite**

Run: `node --test test/errors.test.js test/similarity.test.js test/http.test.js test/enricher.test.js`
Expected: PASS (`>= 125` new Phase 1 subtests passing, 0 failures).

Run: `npm test`
Expected: PASS (Baseline `871` + Phase 1 `>= 125` >= `996` passing, 0 failed, 0 skipped).

- [ ] **Step 3: Commit Phase 1 matrix**

```bash
git add test/errors.test.js test/similarity.test.js test/http.test.js
git commit -m "test(phase1): add 125 matrix tests for similarity, errors, and http guards"
```

---

## Phase 2: Store Dual-Target Support, Secret Isolation & Exporters

### Task 2.1: Upgrade `src/utils/store.js` for Dual Caches, OAuth Token/State & Target Rejection

**Files:**
- Modify: `src/utils/store.js:1-392`
- Modify: `test/store.test.js:1-90` (update `createFakeMongoFactory` for `al_cache` and `oauth.anilistState` queries + add dual-target & OAuth state/token tests)

**Interfaces:**
- Consumes: `ValidationError` from `src/utils/errors.js`
- Produces (`src/utils/store.js`):
  - `initStore({ mongoUri, cacheFilePath, anilistCacheFilePath, mongoClientFactory })`
  - `flushCacheToDisk(target)` (`target` `'mangaupdates' | 'anilist'` or omitted/`'all'`)
  - `getCachedMatch(key, target = 'mangaupdates')`
  - `setCachedMatch(key, value, target = 'mangaupdates')`
  - `consumeSessionOAuthState(state)` -> formatted summary session or `null` (atomic single-use)
  - `getSessionOAuthToken(sessionId)` -> token string or `null`
  - `rejectSessionMatches(sessionId, indices, target = 'mangaupdates')` -> boolean
  - Session schema includes `enrichment.anilist`, `import.anilist`, internal `oauth: { anilistState, anilistToken }`, and public projection `anilistConnected` (stripped of `oauth`)

- [ ] **Step 1: Write the failing test**

In `test/store.test.js`, first update `createFakeMongoFactory` so `collections` initializes `al_cache: new Map()` alongside `mu_cache` and `sessions`, and `findOneAndUpdate` supports matching by `'oauth.anilistState'` in addition to `query._id`:

```js
const collections = { mu_cache: new Map(), al_cache: new Map(), sessions: new Map() };
// inside findOneAndUpdate:
let existing = query._id !== undefined ? collections[name].get(query._id) : null;
if (!existing && query['oauth.anilistState'] !== undefined) {
  for (const doc of collections[name].values()) {
    if (doc.oauth?.anilistState === query['oauth.anilistState']) {
      existing = doc;
      break;
    }
  }
}
```

Then add failing tests to `test/store.test.js`:

```js
import {
  initStore, closeStore, getStoreMode, pingStore,
  getCachedMatch, setCachedMatch, createSession, getSession, updateSession,
  rejectSessionMatches, sweepExpiredMemorySessions, flushCacheToDisk,
  consumeSessionOAuthState, getSessionOAuthToken
} from '../src/utils/store.js';

test('dual cache targets isolate mangaupdates and anilist in memory and Mongo modes', async () => {
  const { dir, file } = makeTempCachePath();
  const alFile = path.join(dir, 'al.json');
  try {
    await initStore({ mongoUri: '', cacheFilePath: file, anilistCacheFilePath: alFile });
    await setCachedMatch('Berserk', { id: 1, title: 'Berserk MU' }, 'mangaupdates');
    await setCachedMatch('Berserk', { id: 30002, idMal: 2, title: 'Berserk AL' }, 'anilist');

    assert.equal((await getCachedMatch('berserk', 'mangaupdates')).title, 'Berserk MU');
    assert.equal((await getCachedMatch('berserk', 'anilist')).title, 'Berserk AL');
    await flushCacheToDisk('all');
    assert.equal(fs.existsSync(alFile), true);
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(alFile, 'utf8'))), ['berserk']);

    await assert.rejects(() => getCachedMatch('Berserk', 'invalid'), ValidationError);
  } finally {
    await closeStore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('oauth state is atomic, token stays server-only, and rejectSessionMatches is target-scoped', async () => {
  const { dir, file } = makeTempCachePath();
  try {
    await initStore({ mongoUri: '', cacheFilePath: file });
    const s = await createSession({ userId: 'U_AL' });
    await updateSession(s._id, {
      status: 'complete',
      'oauth.anilistState': 'a'.repeat(48),
      'oauth.anilistToken': 'secret_tok',
      subscriptions: [
        {
          title: 'Solo',
          mu_id: 10, mu_title: 'Solo MU', mu_score: 0.8, mu_match_type: 'fuzzy',
          al_id: 105398, al_id_mal: 121496, al_title: 'Solo AL', al_url: 'https://anilist.co/manga/105398', al_year: 2018, al_score: 0.75, al_match_type: 'fuzzy'
        }
      ]
    });

    const pub = await getSession(s._id);
    assert.equal(pub.oauth, undefined);
    assert.equal(pub.anilistConnected, true);
    assert.equal(await getSessionOAuthToken(s._id), 'secret_tok');

    const consumed = await consumeSessionOAuthState('a'.repeat(48));
    assert.equal(consumed.sessionId, s._id);
    assert.equal(consumed.oauth, undefined);
    assert.equal(await consumeSessionOAuthState('a'.repeat(48)), null);

    await rejectSessionMatches(s._id, [0], 'anilist');
    const after = await getSession(s._id);
    assert.equal(after.subscriptions[0].al_id, null);
    assert.equal(after.subscriptions[0].al_id_mal, null);
    assert.equal(after.subscriptions[0].al_match_type, 'none');
    assert.equal(after.subscriptions[0].mu_id, 10);
  } finally {
    await closeStore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/store.test.js`
Expected: FAIL (`SyntaxError: ... does not provide an export named 'consumeSessionOAuthState'`)

- [ ] **Step 3: Write minimal implementation**

Refactor `src/utils/store.js`:
1. Constants:
   - `DEFAULT_CACHE_FILE = path.join(__dirname, '../../cache_mangaupdates.json')`
   - `DEFAULT_AL_CACHE_FILE = path.join(__dirname, '../../cache_anilist.json')`
   - `VALID_TARGETS = new Set(['mangaupdates', 'anilist'])`
2. Helper `validateTarget(target = 'mangaupdates')`: throws `ValidationError('Invalid target.')` if not in `VALID_TARGETS`.
3. `createFileCacheBackend(filePath)`: manages `{ filePath, map, dirty, version, flushTimer, writeChain }` with `loadSync()`, `get(k)`, `set(k, v)`, `flushAsync()`, `flushSync()`, `close()`. Preserves `version` check before resetting `dirty = false` and `.unref()` on `flushTimer`.
4. `initStore({ mongoUri = process.env.MONGODB_URI, cacheFilePath = DEFAULT_CACHE_FILE, anilistCacheFilePath, mongoClientFactory })`:
   - Derive `resolvedAlCachePath = anilistCacheFilePath ?? (cacheFilePath === DEFAULT_CACHE_FILE ? DEFAULT_AL_CACHE_FILE : path.join(path.dirname(cacheFilePath), 'cache_anilist.json'))`.
   - Instantiate `muBackend = createFileCacheBackend(cacheFilePath)` and `alBackend = createFileCacheBackend(resolvedAlCachePath)`.
   - In Mongo mode: set `muCacheCol = db.collection('mu_cache')`, `alCacheCol = db.collection('al_cache')`, `sessionsCol = db.collection('sessions')`.
   - Create `sessionsCol` indexes in exact order:
     1. `{ expiresAt: 1 }, { expireAfterSeconds: 0 }`
     2. `{ 'oauth.anilistState': 1 }, { sparse: true }`
   - In Memory mode: call `muBackend.loadSync()` and `alBackend.loadSync()`.
5. Update `closeStore()` and `flushCacheToDisk(target)` to support flushing/closing both backends cleanly.
6. Update `formatSessionResponse(doc, summary)`:
   - Return `{ sessionId: doc._id, userId: doc.userId, status: doc.status, scrape: doc.scrape, enrichment: doc.enrichment, import: doc.import || { anilist: { status: 'idle', current: 0, total: 0, added: 0, skipped: 0, failed: 0, error: null } }, anilistConnected: Boolean(doc.oauth?.anilistToken), error: doc.error, errorCode: doc.errorCode, retryAfterSeconds: doc.retryAfterSeconds, count: ... }` (+ `subscriptions` when `!summary`). Notice `doc.oauth` is NEVER attached!
7. Update `createSession({ userId })`:
   - Include `enrichment: { mangaupdates: { ... }, anilist: { status: 'idle', current: 0, total: 0, error: null } }`, `import: { anilist: { status: 'idle', current: 0, total: 0, added: 0, skipped: 0, failed: 0, error: null } }`, `oauth: { anilistState: null, anilistToken: null }`.
8. Add `consumeSessionOAuthState(state)`:
   - Return `null` if `typeof state !== 'string' || !state`.
   - Mongo: `findOneAndUpdate({ 'oauth.anilistState': state, expiresAt: { $gt: new Date(nowMs) } }, { $set: { 'oauth.anilistState': null, expiresAt: nextExpiry } }, { returnDocument: 'after' })`.
   - Memory: purge expired while iterating `memorySessions`, match `doc.oauth?.anilistState === state`, clear `doc.oauth.anilistState = null`, update `doc.expiresAt = nextExpiry`.
   - Return `formatSessionResponse(doc, true)` or `null`.
9. Add `getSessionOAuthToken(sessionId)`:
   - Fetch active session (respecting `expiresAt`, sliding TTL, deleting expired memory entries), return `doc.oauth?.anilistToken || null`.
10. Update `rejectSessionMatches(sessionId, indices, target = 'mangaupdates')`:
    - Call `validateTarget(target)`.
    - For `'mangaupdates'`: reset `mu_id`, `mu_title`, `mu_url`, `mu_year`, `mu_score`, `mu_match_type` (identical to existing behavior).
    - For `'anilist'`: reset `al_id: null`, `al_id_mal: null`, `al_title: sub.title`, `al_url: null`, `al_year: null`, `al_format: null`, `al_image: null`, `al_score: 0`, `al_match_type: 'none'`.
    - Wait: check if existing code in `rejectSessionMatches` calls `const session = await getSession(sessionId)` — notice `getSession` already strips `oauth`, which is fine here because we only need `session.subscriptions`. And in memory mode, mutating `doc.subscriptions[idx]` preserves `mu_*` when resetting `al_*` and vice versa.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/store.test.js`
Expected: PASS

- [ ] **Step 5: Logic & Edge-Case Audit Checklist**
  - Verify `fake.indexes[0].opts` in `test/store.test.js` is still `{ expireAfterSeconds: 0 }`.
  - Verify `getSession` + `consumeSessionOAuthState` + `getSessionOAuthToken` all reject expired sessions consistently when `expiresAt <= Date.now()`.
  - Verify existing tests (`test/queue.test.js`, `test/enricher.test.js`, `test/server.test.js`) overriding only `cacheFilePath` still isolate cleanly without creating `cache_anilist.json` at repo root.

- [ ] **Step 6: Commit**

```bash
git add src/utils/store.js test/store.test.js
git commit -m "feat(store): add dual-target caches, OAuth state/token ops, and target rejection"
```

---

### Task 2.2: Add `escapeCdata` and `exportToMalXml` to `src/exporters/mangaupdates.js`

**Files:**
- Modify: `src/exporters/mangaupdates.js:1-47`
- Modify: `test/exporters.test.js:1-81`

**Interfaces:**
- Consumes: `subscriptions` array (`sub.al_id_mal`, `sub.al_title`, `sub.title`)
- Produces:
  - `export function escapeCdata(str)` -> string with `]]>` split as `]]]]><![CDATA[>`
  - `export function exportToMalXml(subscriptions = [])` -> valid MAL XML string

- [ ] **Step 1: Write the failing test**

Add to `test/exporters.test.js`:

```js
import { exportToMUTxt, exportToPlainTxt, exportToMalXml, escapeCdata } from '../src/exporters/mangaupdates.js';

test('escapeCdata splits nested CDATA terminators safely', () => {
  assert.equal(escapeCdata('Normal Title'), 'Normal Title');
  assert.equal(escapeCdata('Foo]]>Bar'), 'Foo]]]]><![CDATA[>Bar');
  assert.equal(escapeCdata('A]]>B]]>C'), 'A]]]]><![CDATA[>B]]]]><![CDATA[>C');
  assert.equal(escapeCdata(null), '');
});

test('exportToMalXml generates valid MAL XML, deduplicates idMal, and escapes CDATA', () => {
  const xml = exportToMalXml([
    { title: 'Berserk]]>', al_id_mal: 2, al_title: 'Berserk]]>' },
    { title: 'Berserk Dup', al_id_mal: 2, al_title: 'Berserk Duplicate' },
    { title: 'Manhwa No MAL ID', al_id: 999, al_id_mal: null },
    { title: 'Fallback Title', al_id_mal: 13 }
  ]);
  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8" ?>'));
  assert.ok(xml.includes('<user_export_type>2</user_export_type>'));
  assert.ok(xml.includes('<manga_mangadb_id>2</manga_mangadb_id>'));
  assert.ok(xml.includes('<![CDATA[Berserk]]]]><![CDATA[>]]>'));
  assert.ok(xml.includes('<manga_mangadb_id>13</manga_mangadb_id>'));
  assert.ok(xml.includes('<![CDATA[Fallback Title]]>'));
  assert.equal((xml.match(/<manga_mangadb_id>/g) || []).length, 2);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/exporters.test.js`
Expected: FAIL (`SyntaxError: ... does not provide an export named 'exportToMalXml'`)

- [ ] **Step 3: Write minimal implementation**

Update `src/exporters/mangaupdates.js`:

```js
/**
 * Escape CDATA closing sequences so arbitrary manga titles cannot break XML CDATA blocks.
 * @param {string} str
 * @returns {string}
 */
export function escapeCdata(str) {
  return String(str ?? '').replace(/]]>/g, ']]]]><![CDATA[>');
}

/**
 * Export matched AniList/MAL manga entries as MyAnimeList XML.
 * Filters for positive integer `al_id_mal` and deduplicates repeated MAL IDs.
 * @param {Array<Object>} subscriptions
 * @returns {string}
 */
export function exportToMalXml(subscriptions = []) {
  const seen = new Set();
  const entries = [];

  for (const sub of subscriptions || []) {
    const malId = sub?.al_id_mal;
    if (!Number.isInteger(malId) || malId <= 0 || seen.has(malId)) continue;
    seen.add(malId);

    const title = sub.al_title || sub.title || 'Unknown Title';
    entries.push(
      [
        '  <manga>',
        `    <manga_mangadb_id>${malId}</manga_mangadb_id>`,
        `    <manga_title><![CDATA[${escapeCdata(title)}]]></manga_title>`,
        '    <my_read_volumes>0</my_read_volumes>',
        '    <my_read_chapters>0</my_read_chapters>',
        '    <my_status>Reading</my_status>',
        '    <my_score>0</my_score>',
        '    <update_on_import>1</update_on_import>',
        '  </manga>'
      ].join('\n')
    );
  }

  return [
    '<?xml version="1.0" encoding="UTF-8" ?>',
    '<myanimelist>',
    '  <myinfo>',
    '    <user_export_type>2</user_export_type>',
    '  </myinfo>',
    ...entries,
    '</myanimelist>'
  ].join('\n');
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/exporters.test.js`
Expected: PASS

- [ ] **Step 5: Logic & Edge-Case Audit Checklist**
  - Verify `exportToMalXml([])` returns a valid XML shell (`<?xml ...><myanimelist><myinfo>...</myinfo></myanimelist>`) with zero `<manga>` tags rather than empty string or crash.
  - Verify `0`, `-1`, `1.5`, `'13'` (string instead of integer), `null`, `undefined` for `al_id_mal` are safely excluded.
  - Verify `<manga_title>` uses `sub.al_title || sub.title || 'Unknown Title'`.

- [ ] **Step 6: Commit**

```bash
git add src/exporters/mangaupdates.js test/exporters.test.js
git commit -m "feat(exporters): add CDATA escaping and exportToMalXml generator"
```

---

### Task 2.3: Phase 2 Verification & 120+ Matrix Tests

**Files:**
- Modify: `test/store.test.js`
- Modify: `test/exporters.test.js`

- [ ] **Step 1: Add Phase 2 matrix subtests (`>= 120` subtests)**
  - In `test/store.test.js`: 70 subtests covering dual-target cache isolation in memory + mocked MongoDB (`25` title key case/whitespace variants across `mu_cache` & `al_cache`), `consumeSessionOAuthState` (single-use atomic, expired TTL, wrong hex string, Mongo mode, `20` concurrent/sequential states), `getSessionOAuthToken` (active, cleared, expired, missing), secret stripping across `getSession`/`updateSession`, and `rejectSessionMatches` target scoping (`25` index & target combinations preserving opposite target fields).
  - In `test/exporters.test.js`: 55 subtests covering `exportToMalXml` across valid/invalid/duplicate `al_id_mal` combinations (`0`, `-5`, `1.2`, `NaN`, `'42'`, `null`), `40` parameterized anime/manga/XML-unsafe CDATA titles (`<tag>`, `&amp;`, `]]>`, `]]]]>`, CJK, quotes), and empty-list behavior.

- [ ] **Step 2: Run Phase 2 full regression suite**

Run: `node --test test/store.test.js test/exporters.test.js`
Expected: PASS (`>= 125` new Phase 2 subtests passing).

Run: `npm test`
Expected: PASS (cumulative total `>= 1,121` passing, `0` failed, `0` skipped).

- [ ] **Step 3: Commit Phase 2 matrix**

```bash
git add test/store.test.js test/exporters.test.js
git commit -m "test(phase2): add 125 matrix tests for dual-target store and MAL XML exporter"
```

---

## Phase 3: AniList GraphQL Enricher, OAuth Client, and Importer

### Task 3.1: Implement `src/utils/anilistEnricher.js`

**Files:**
- Create: `src/utils/anilistEnricher.js`
- Create: `test/anilistEnricher.test.js`

**Interfaces:**
- Consumes:
  - `defaultStore` (`getCachedMatch(key, 'anilist')`, `setCachedMatch(key, value, 'anilist')`)
  - `fetchWithRetry`, `defaultDelay` (`src/utils/http.js`)
  - `normalizeAlphanumeric`, `calculateSimilarity` (`src/utils/similarity.js`)
  - `RateLimitError`, `UpstreamBlockedError` (`src/utils/errors.js`)
  - `log`, `divider` (`src/utils/logger.js`)
- Produces (`src/utils/anilistEnricher.js`):
  - `export function resetAniListEnricherDelay()`
  - `export async function fetchBestAniListMatch(title, options = {})`
  - `export async function enrichWithAniList(subscriptions, onProgress, options = {})`

- [ ] **Step 1: Write the failing test**

Create `test/anilistEnricher.test.js`:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from '../src/utils/store.js';
import { resetCooldowns } from '../src/utils/http.js';
import { RateLimitError, UpstreamBlockedError } from '../src/utils/errors.js';
import {
  fetchBestAniListMatch,
  enrichWithAniList,
  resetAniListEnricherDelay
} from '../src/utils/anilistEnricher.js';

function gqlRes(media = [], status = 200) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers(),
    text: async () => JSON.stringify({ data: { Page: { media } } })
  };
}

test.beforeEach(() => {
  resetCooldowns();
  resetAniListEnricherDelay();
});

test('fetchBestAniListMatch prefers MANGA over exact NOVEL hit, matches synonyms, breaks ties via idMal, and caches in al_cache', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-al-'));
  try {
    await store.initStore({ mongoUri: '', cacheFilePath: path.join(dir, 'mu.json') });
    let fetchCalls = 0;

    const match = await fetchBestAniListMatch('Solo Leveling', {
      store,
      sleepImpl: async () => {},
      fetchImpl: async () => {
        fetchCalls++;
        return gqlRes([
          {
            id: 9001,
            idMal: 999999,
            title: { romaji: 'Solo Leveling', english: 'Solo Leveling', native: null },
            synonyms: [],
            format: 'NOVEL',
            startDate: { year: 2016 },
            siteUrl: 'https://anilist.co/manga/9001',
            coverImage: { large: 'https://img/novel.jpg' }
          },
          {
            id: 105398,
            idMal: null,
            title: { romaji: 'Na Honjaman Level Up', english: null, native: null },
            synonyms: ['Solo Leveling'],
            format: 'MANGA',
            startDate: { year: 2018 },
            siteUrl: 'https://anilist.co/manga/105398',
            coverImage: { large: 'https://img/manga1.jpg' }
          },
          {
            id: 105399,
            idMal: 121496,
            title: { romaji: 'Na Honjaman Level Up', english: 'Solo Leveling', native: null },
            synonyms: [],
            format: 'MANGA',
            startDate: { year: 2018 },
            siteUrl: 'https://anilist.co/manga/105399',
            coverImage: { large: 'https://img/manga2.jpg' }
          }
        ]);
      }
    });

    assert.equal(fetchCalls, 1);
    assert.equal(match.id, 105399);
    assert.equal(match.idMal, 121496);
    assert.equal(match.al_match_type, 'exact');
    assert.equal(match.al_score, 1);

    // Second call hits al_cache with zero HTTP calls
    const cached = await fetchBestAniListMatch('Solo Leveling', {
      store,
      fetchImpl: async () => {
        throw new Error('Should not hit network on cache hit');
      }
    });
    assert.equal(cached.id, 105399);
    assert.equal(await store.getCachedMatch('Solo Leveling', 'mangaupdates'), null);
  } finally {
    await store.closeStore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('enrichWithAniList skips al_id !== undefined, preserves mu_* fields, and propagates RateLimitError/UpstreamBlockedError', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-al-batch-'));
  try {
    await store.initStore({ mongoUri: '', cacheFilePath: path.join(dir, 'mu.json') });
    const subs = [
      { title: 'Skipped Manually', al_id: null, mu_id: 11, mu_title: 'Skipped MU' },
      { title: 'Berserk', mu_id: 2, mu_title: 'Berserk MU' }
    ];

    const out = await enrichWithAniList(subs, null, {
      store,
      sleepImpl: async () => {},
      fetchImpl: async () =>
        gqlRes([{ id: 30002, idMal: 2, title: { english: 'Berserk', romaji: 'Berserk' }, synonyms: [], format: 'MANGA', startDate: { year: 1989 } }])
    });
    assert.equal(out[0].al_id, null);
    assert.equal(out[0].mu_id, 11);
    assert.equal(out[1].al_id, 30002);
    assert.equal(out[1].al_id_mal, 2);
    assert.equal(out[1].mu_id, 2);

    await assert.rejects(
      () =>
        enrichWithAniList([{ title: 'Blocked' }], null, {
          store,
          sleepImpl: async () => {},
          fetchImpl: async () => gqlRes([], 403)
        }),
      UpstreamBlockedError
    );

    await assert.rejects(
      () =>
        enrichWithAniList([{ title: 'RateLimited' }], null, {
          store,
          sleepImpl: async () => {},
          fetchImpl: async () => ({
            status: 429,
            ok: false,
            headers: new Headers({ 'retry-after': '120' }),
            text: async () => ''
          })
        }),
      RateLimitError
    );
  } finally {
    await store.closeStore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/anilistEnricher.test.js`
Expected: FAIL (`ERR_MODULE_NOT_FOUND: Cannot find module '.../src/utils/anilistEnricher.js'`)

- [ ] **Step 3: Write minimal implementation**

Create `src/utils/anilistEnricher.js`:

```js
import * as defaultStore from './store.js';
import { fetchWithRetry, defaultDelay } from './http.js';
import { calculateSimilarity, normalizeAlphanumeric } from './similarity.js';
import { RateLimitError, UpstreamBlockedError } from './errors.js';
import log, { divider } from './logger.js';

const ANILIST_GRAPHQL_URL = 'https://graphql.anilist.co';
const ANILIST_DELAY_MS = 900;
const SEARCH_QUERY = `
query ($search: String) {
  Page(page: 1, perPage: 10) {
    media(search: $search, type: MANGA, sort: SEARCH_MATCH) {
      id
      idMal
      title {
        romaji
        english
        native
      }
      synonyms
      format
      startDate {
        year
      }
      siteUrl
      coverImage {
        large
      }
    }
  }
}`.trim();

let lastRequestTime = 0;

/** Reset internal AniList request pacing timestamp (intended for tests). */
export function resetAniListEnricherDelay() {
  lastRequestTime = 0;
}

async function reserveRateLimitSlot(sleepImpl = defaultDelay) {
  const now = Date.now();
  const elapsed = now - lastRequestTime;
  if (elapsed < ANILIST_DELAY_MS) {
    const delayNeeded = ANILIST_DELAY_MS - elapsed;
    lastRequestTime = now + delayNeeded;
    await sleepImpl(delayNeeded);
  } else {
    lastRequestTime = now;
  }
}

function formatAniListResult(media, fallbackTitle, score, matchType) {
  return {
    id: media.id,
    idMal: media.idMal ?? null,
    title: media.title?.english || media.title?.romaji || media.title?.native || fallbackTitle,
    url: media.siteUrl || `https://anilist.co/manga/${media.id}`,
    year: media.startDate?.year ?? null,
    format: media.format || 'MANGA',
    image: media.coverImage?.large || null,
    al_score: score,
    al_match_type: matchType
  };
}

/**
 * Search AniList GraphQL API for the best matching manga entry for `title`.
 * Evaluates all candidates without short-circuiting on penalized NOVEL/ONE_SHOT entries.
 * Propagates RateLimitError and UpstreamBlockedError.
 */
export async function fetchBestAniListMatch(title, options = {}) {
  if (!title || typeof title !== 'string' || !title.trim()) {
    return null;
  }

  const { store = defaultStore, fetchImpl, sleepImpl = defaultDelay } = options;

  const cached = await store.getCachedMatch(title, 'anilist');
  if (cached) {
    log.cache(`AniList hit: "${title}" -> "${cached.title}"`);
    return cached;
  }

  await reserveRateLimitSlot(sleepImpl);

  try {
    const res = await fetchWithRetry(ANILIST_GRAPHQL_URL, {
      upstream: 'anilist',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify({ query: SEARCH_QUERY, variables: { search: title } }),
      maxRetries: 2,
      fetchImpl,
      sleepImpl
    });

    if (!res.ok) return null;

    const parsed = JSON.parse(res.text);
    const mediaList = parsed?.data?.Page?.media;
    if (!Array.isArray(mediaList) || mediaList.length === 0) return null;

    const normalizedSearch = normalizeAlphanumeric(title);
    const lowerTitle = title.toLowerCase();

    let bestMatch = null;
    let highestScore = 0;
    let bestWasExactBase = false;

    for (const media of mediaList) {
      if (!media || typeof media.id !== 'number') continue;

      const candidates = [
        media.title?.english,
        media.title?.romaji,
        media.title?.native,
        ...(Array.isArray(media.synonyms) ? media.synonyms : [])
      ].filter((c) => typeof c === 'string' && c.trim());

      const isExactBase =
        Boolean(normalizedSearch) &&
        candidates.some((candidate) => normalizeAlphanumeric(candidate) === normalizedSearch);

      let score = isExactBase
        ? 1.0
        : candidates.reduce((max, candidate) => Math.max(max, calculateSimilarity(title, candidate)), 0);

      if (media.format === 'NOVEL' && !lowerTitle.includes('novel')) {
        score -= 0.5;
      } else if (
        media.format === 'ONE_SHOT' &&
        !lowerTitle.includes('one shot') &&
        !lowerTitle.includes('oneshot')
      ) {
        score -= 0.25;
      }

      const isBetterScore = score > highestScore;
      const isMalTieBreak = score === highestScore && Boolean(media.idMal) && !bestMatch?.idMal;

      if (isBetterScore || isMalTieBreak) {
        highestScore = score;
        bestMatch = media;
        bestWasExactBase = isExactBase;
      }
    }

    if (!bestMatch || highestScore < 0.4) {
      log.warn(`No good AniList match for "${title}"`);
      return null;
    }

    const clampedScore = Math.min(1.0, Math.max(0, highestScore));
    const matchType = bestWasExactBase && clampedScore >= 0.99 ? 'exact' : 'fuzzy';
    const result = formatAniListResult(bestMatch, title, clampedScore, matchType);

    await store.setCachedMatch(title, result, 'anilist');
    return result;
  } catch (error) {
    if (error instanceof RateLimitError || error instanceof UpstreamBlockedError) {
      throw error;
    }
    log.error(`AniList fetch failed for "${title}": ${error.message}`);
    return null;
  }
}

/**
 * Enrich extracted subscriptions with AniList IDs and MyAnimeList `idMal` using bounded concurrency.
 */
export async function enrichWithAniList(subscriptions, onProgress, options = {}) {
  divider('AniList Enrichment');
  log.step(`Verifying ${subscriptions.length} titles against AniList...`);
  const enriched = [...subscriptions];
  let processed = 0;
  const CONCURRENCY = 2;

  const processItem = async (index) => {
    const sub = enriched[index];
    if (sub.al_id === undefined) {
      const match = await fetchBestAniListMatch(sub.title, options);
      enriched[index] = {
        ...sub,
        al_id: match ? match.id : null,
        al_id_mal: match ? match.idMal : null,
        al_title: match ? match.title : sub.title,
        al_url: match ? match.url : null,
        al_year: match ? match.year : null,
        al_format: match ? match.format : null,
        al_image: match ? match.image : null,
        al_score: match ? match.al_score : 0,
        al_match_type: match ? match.al_match_type : 'none'
      };
    }
    processed++;
    if (onProgress) await onProgress(processed, subscriptions.length);
  };

  for (let i = 0; i < subscriptions.length; i += CONCURRENCY) {
    const chunk = [];
    for (let j = 0; j < CONCURRENCY && i + j < subscriptions.length; j++) {
      chunk.push(processItem(i + j));
    }
    await Promise.all(chunk);
  }

  log.ok(`AniList enrichment complete (${enriched.length} titles processed)`);
  return enriched;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/anilistEnricher.test.js`
Expected: PASS

- [ ] **Step 5: Logic & Edge-Case Audit Checklist**
  - Verify `isMalTieBreak` check! Wait: what if `highestScore` is `0` initially and first item scores `0` with `idMal = 123` (`bestMatch` is `null`)? `score === highestScore && Boolean(media.idMal) && !bestMatch?.idMal` sets `bestMatch` even on score `0` (safe because `highestScore < 0.4` filter below rejects it cleanly!). Even cleaner: `bestMatch !== null && score === highestScore && Boolean(media.idMal) && !bestMatch.idMal` avoids ever touching score `0` candidates cleanly. Update if needed!
  - Verify `maxRetries: 2` + `ANILIST_DELAY_MS = 900` stays comfortably below AniList's limit.

- [ ] **Step 6: Commit**

```bash
git add src/utils/anilistEnricher.js test/anilistEnricher.test.js
git commit -m "feat(anilist): add GraphQL title enricher with format penalties and idMal tie-breaker"
```

---

### Task 3.2: Implement `src/utils/anilistOAuth.js`

**Files:**
- Create: `src/utils/anilistOAuth.js`
- Create: `test/anilistOAuth.test.js`

**Interfaces:**
- Consumes: `ValidationError`, `UpstreamHttpError` (`src/utils/errors.js`)
- Produces:
  - `isAniListOAuthConfigured(env = process.env)` -> `boolean`
  - `generateOAuthState()` -> 48-char lowercase hex string
  - `buildAuthorizeUrl(state, env = process.env)` -> HTTPS AniList authorize URL
  - `exchangeCodeForToken(code, options = {})` -> `Promise<{ accessToken: string, expiresIn: number | null }>`

- [ ] **Step 1: Write the failing test**

Create `test/anilistOAuth.test.js`:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isAniListOAuthConfigured,
  generateOAuthState,
  buildAuthorizeUrl,
  exchangeCodeForToken
} from '../src/utils/anilistOAuth.js';
import { ValidationError, UpstreamHttpError } from '../src/utils/errors.js';

const ENV = {
  ANILIST_CLIENT_ID: 'client-123',
  ANILIST_CLIENT_SECRET: 'secret-xyz',
  ANILIST_REDIRECT_URI: 'https://app.example.com/api/auth/anilist/callback'
};

test('isAniListOAuthConfigured requires all three env vars', () => {
  assert.equal(isAniListOAuthConfigured(ENV), true);
  assert.equal(isAniListOAuthConfigured({ ...ENV, ANILIST_CLIENT_SECRET: '' }), false);
  assert.equal(isAniListOAuthConfigured({}), false);
});

test('generateOAuthState produces unique 48-char hex and buildAuthorizeUrl encodes params', () => {
  const s1 = generateOAuthState();
  const s2 = generateOAuthState();
  assert.match(s1, /^[0-9a-f]{48}$/);
  assert.notEqual(s1, s2);

  const url = new URL(buildAuthorizeUrl(s1, ENV));
  assert.equal(url.origin + url.pathname, 'https://anilist.co/api/v2/oauth/authorize');
  assert.equal(url.searchParams.get('client_id'), 'client-123');
  assert.equal(url.searchParams.get('redirect_uri'), ENV.ANILIST_REDIRECT_URI);
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('state'), s1);

  assert.throws(() => buildAuthorizeUrl(s1, {}), ValidationError);
  assert.throws(() => buildAuthorizeUrl('', ENV), ValidationError);
});

test('exchangeCodeForToken handles success, error statuses, invalid JSON, and network failure', async () => {
  const res = await exchangeCodeForToken('auth_code_1', {
    env: ENV,
    fetchImpl: async (url, init) => {
      assert.equal(url, 'https://anilist.co/api/v2/oauth/token');
      const body = JSON.parse(init.body);
      assert.equal(body.grant_type, 'authorization_code');
      assert.equal(body.client_id, ENV.ANILIST_CLIENT_ID);
      assert.equal(body.client_secret, ENV.ANILIST_CLIENT_SECRET);
      assert.equal(body.redirect_uri, ENV.ANILIST_REDIRECT_URI);
      assert.equal(body.code, 'auth_code_1');
      return { ok: true, status: 200, text: async () => JSON.stringify({ access_token: 'tok_abc', expires_in: 31536000 }) };
    }
  });
  assert.deepEqual(res, { accessToken: 'tok_abc', expiresIn: 31536000 });

  await assert.rejects(
    () =>
      exchangeCodeForToken('bad', {
        env: ENV,
        fetchImpl: async () => ({ ok: false, status: 400, text: async () => '{"error":"invalid_grant"}' })
      }),
    UpstreamHttpError
  );

  await assert.rejects(
    () =>
      exchangeCodeForToken('missing_tok', {
        env: ENV,
        fetchImpl: async () => ({ ok: true, status: 200, text: async () => '{}' })
      }),
    UpstreamHttpError
  );

  await assert.rejects(
    () =>
      exchangeCodeForToken('net_err', {
        env: ENV,
        fetchImpl: async () => {
          throw new Error('ECONNRESET');
        }
      }),
    UpstreamHttpError
  );
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/anilistOAuth.test.js`
Expected: FAIL (`ERR_MODULE_NOT_FOUND: Cannot find module '.../src/utils/anilistOAuth.js'`)

- [ ] **Step 3: Write minimal implementation**

Create `src/utils/anilistOAuth.js`:

```js
import crypto from 'crypto';
import { ValidationError, UpstreamHttpError } from './errors.js';

const AUTHORIZE_URL = 'https://anilist.co/api/v2/oauth/authorize';
const TOKEN_URL = 'https://anilist.co/api/v2/oauth/token';

/** Return whether all required AniList OAuth env vars are set. */
export function isAniListOAuthConfigured(env = process.env) {
  return Boolean(
    env?.ANILIST_CLIENT_ID &&
    env?.ANILIST_CLIENT_SECRET &&
    env?.ANILIST_REDIRECT_URI
  );
}

/** Generate a cryptographically random 48-character hex CSRF state token. */
export function generateOAuthState() {
  return crypto.randomBytes(24).toString('hex');
}

/** Build the AniList OAuth 2.0 authorization URL with CSRF `state`. */
export function buildAuthorizeUrl(state, env = process.env) {
  if (!isAniListOAuthConfigured(env)) {
    throw new ValidationError('AniList OAuth is not configured on the server.');
  }
  if (!state || typeof state !== 'string') {
    throw new ValidationError('Invalid OAuth state parameter.');
  }

  const params = new URLSearchParams({
    client_id: env.ANILIST_CLIENT_ID,
    redirect_uri: env.ANILIST_REDIRECT_URI,
    response_type: 'code',
    state
  });
  return `${AUTHORIZE_URL}?${params.toString()}`;
}

/** Exchange an authorization code for a short-lived AniList user access token. */
export async function exchangeCodeForToken(
  code,
  { fetchImpl = globalThis.fetch, env = process.env, timeoutMs = 15_000 } = {}
) {
  if (!isAniListOAuthConfigured(env)) {
    throw new ValidationError('AniList OAuth is not configured on the server.');
  }
  if (!code || typeof code !== 'string') {
    throw new ValidationError('Missing AniList authorization code.');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let res;
  let text = '';
  try {
    res = await fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        client_id: env.ANILIST_CLIENT_ID,
        client_secret: env.ANILIST_CLIENT_SECRET,
        redirect_uri: env.ANILIST_REDIRECT_URI,
        code
      }),
      signal: controller.signal
    });
    text = await res.text();
  } catch (err) {
    throw new UpstreamHttpError('anilist', 0, `AniList token exchange failed: ${err?.message ?? err}`);
  } finally {
    clearTimeout(timer);
  }

  let data = {};
  try {
    data = JSON.parse(text);
  } catch {
    data = {};
  }

  if (!res.ok || !data?.access_token) {
    const detail = data?.error_description || data?.message || `HTTP ${res.status}`;
    throw new UpstreamHttpError(
      'anilist',
      res.status || 502,
      `AniList OAuth token exchange rejected (${detail}).`
    );
  }

  return {
    accessToken: data.access_token,
    expiresIn: data.expires_in ?? null
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/anilistOAuth.test.js`
Expected: PASS

- [ ] **Step 5: Logic & Edge-Case Audit Checklist**
  - Verify `ANILIST_CLIENT_SECRET` is NEVER logged or included in thrown error messages (`detail` only contains upstream JSON `error_description` / HTTP status).
  - Verify `clearTimeout(timer)` runs in `finally` on both success and network errors.

- [ ] **Step 6: Commit**

```bash
git add src/utils/anilistOAuth.js test/anilistOAuth.test.js
git commit -m "feat(anilist): add server-side OAuth 2.0 helper module"
```

---

### Task 3.3: Implement `src/utils/anilistImporter.js`

**Files:**
- Create: `src/utils/anilistImporter.js`
- Create: `test/anilistImporter.test.js`

**Interfaces:**
- Consumes: `fetchWithRetry`, `defaultDelay` (`src/utils/http.js`), `OAuthExpiredError`, `RateLimitError`, `UpstreamBlockedError`, `UpstreamHttpError` (`src/utils/errors.js`), `log` (`src/utils/logger.js`)
- Produces: `export async function importToAniList(subscriptions, accessToken, onProgress, options = {})` -> `Promise<{ total, added, skipped, failed }>`

- [ ] **Step 1: Write the failing test**

Create `test/anilistImporter.test.js`:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { importToAniList } from '../src/utils/anilistImporter.js';
import { resetCooldowns } from '../src/utils/http.js';
import { OAuthExpiredError, RateLimitError } from '../src/utils/errors.js';

const mockRes = (body, status = 200, headers = {}) => ({
  status,
  ok: status >= 200 && status < 300,
  headers: new Headers(headers),
  text: async () => JSON.stringify(body)
});

test.beforeEach(() => resetCooldowns());

test('importToAniList skips existing entries across lists, deduplicates al_id, paces writes, and handles per-item failures', async () => {
  const subs = [
    { title: 'Existing Reading', al_id: 10 },
    { title: 'Existing Completed', al_id: 20 },
    { title: 'New One', al_id: 30 },
    { title: 'New One Dup', al_id: 30 },
    { title: 'Deleted Media', al_id: 40 },
    { title: 'Unmatched', al_id: null }
  ];

  const mutatedIds = [];
  const sleeps = [];
  const snapshots = [];

  const result = await importToAniList(
    subs,
    'tok_live',
    (p) => snapshots.push({ ...p }),
    {
      delayMs: 25,
      sleepImpl: async (ms) => sleeps.push(ms),
      fetchImpl: async (_url, init) => {
        assert.equal(init.headers.Authorization, 'Bearer tok_live');
        const { query, variables } = JSON.parse(init.body);
        if (query.includes('Viewer')) return mockRes({ data: { Viewer: { id: 777, name: 'Reader' } } });
        if (query.includes('MediaListCollection')) {
          assert.equal(variables.userId, 777);
          return mockRes({
            data: {
              MediaListCollection: {
                lists: [
                  { entries: [{ mediaId: 10 }] },
                  { entries: [{ mediaId: 20 }] }
                ]
              }
            }
          });
        }
        mutatedIds.push(variables.mediaId);
        if (variables.mediaId === 40) return mockRes({ errors: [{ message: 'Not Found' }] }, 404);
        return mockRes({ data: { SaveMediaListEntry: { id: 1, mediaId: variables.mediaId, status: 'CURRENT' } } });
      }
    }
  );

  assert.deepEqual(mutatedIds, [30, 40]);
  assert.deepEqual(sleeps, [25]); // Sleeps only between item 0 and item 1, not after last item
  assert.deepEqual(result, { total: 4, added: 1, skipped: 2, failed: 1 });
  assert.deepEqual(snapshots[0], { current: 2, total: 4, added: 0, skipped: 2, failed: 0 });
  assert.deepEqual(snapshots.at(-1), { current: 4, total: 4, added: 1, skipped: 2, failed: 1 });
});

test('importToAniList attaches err.progress on 401/429 mid-import aborts', async () => {
  const subs = [{ title: 'A', al_id: 1 }, { title: 'B', al_id: 2 }];
  let writes = 0;

  let caught;
  try {
    await importToAniList(subs, 'tok_exp', null, {
      delayMs: 0,
      sleepImpl: async () => {},
      fetchImpl: async (_u, init) => {
        const { query } = JSON.parse(init.body);
        if (query.includes('Viewer')) return mockRes({ data: { Viewer: { id: 1 } } });
        if (query.includes('MediaListCollection')) return mockRes({ data: { MediaListCollection: { lists: [] } } });
        writes++;
        if (writes === 1) return mockRes({ data: { SaveMediaListEntry: { id: 1 } } });
        return mockRes({ errors: [{ message: 'Invalid token' }] }, 401);
      }
    });
  } catch (err) {
    caught = err;
  }

  assert.ok(caught instanceof OAuthExpiredError);
  assert.deepEqual(caught.progress, { current: 1, total: 2, added: 1, skipped: 0, failed: 0 });

  await assert.rejects(
    () =>
      importToAniList(subs, 'tok_rl', null, {
        delayMs: 0,
        sleepImpl: async () => {},
        fetchImpl: async (_u, init) => {
          const { query } = JSON.parse(init.body);
          if (query.includes('Viewer')) return mockRes({ data: { Viewer: { id: 1 } } });
          if (query.includes('MediaListCollection')) return mockRes({ data: { MediaListCollection: { lists: [] } } });
          return mockRes({}, 429, { 'retry-after': '90' });
        }
      }),
    RateLimitError
  );
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/anilistImporter.test.js`
Expected: FAIL (`ERR_MODULE_NOT_FOUND: Cannot find module '.../src/utils/anilistImporter.js'`)

- [ ] **Step 3: Write minimal implementation**

Create `src/utils/anilistImporter.js`:

```js
import { fetchWithRetry, defaultDelay } from './http.js';
import { OAuthExpiredError, RateLimitError, UpstreamBlockedError, UpstreamHttpError } from './errors.js';
import log from './logger.js';

const ANILIST_GRAPHQL_URL = 'https://graphql.anilist.co';
const VIEWER_QUERY = 'query { Viewer { id name } }';
const LIST_QUERY = `
query ($userId: Int) {
  MediaListCollection(userId: $userId, type: MANGA) {
    lists {
      entries {
        mediaId
      }
    }
  }
}`.trim();
const SAVE_MUTATION = `
mutation ($mediaId: Int) {
  SaveMediaListEntry(mediaId: $mediaId, status: CURRENT) {
    id
    mediaId
    status
  }
}`.trim();

/**
 * Import missing matched AniList titles into the authenticated user's list as CURRENT (`Reading`).
 * Existing entries in any list status are always skipped.
 */
export async function importToAniList(subscriptions = [], accessToken, onProgress, options = {}) {
  const { fetchImpl = globalThis.fetch, sleepImpl = defaultDelay, delayMs = 1_100 } = options;

  if (!accessToken || typeof accessToken !== 'string') {
    throw new OAuthExpiredError('Missing AniList access token.');
  }

  const seenIds = new Set();
  const mediaIds = [];
  for (const sub of subscriptions || []) {
    if (Number.isInteger(sub?.al_id) && sub.al_id > 0 && !seenIds.has(sub.al_id)) {
      seenIds.add(sub.al_id);
      mediaIds.push(sub.al_id);
    }
  }

  if (mediaIds.length === 0) {
    const emptyResult = { current: 0, total: 0, added: 0, skipped: 0, failed: 0 };
    if (onProgress) await onProgress(emptyResult);
    return { total: 0, added: 0, skipped: 0, failed: 0 };
  }

  const gqlRequest = async (query, variables = {}) => {
    const res = await fetchWithRetry(ANILIST_GRAPHQL_URL, {
      upstream: 'anilist',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`
      },
      body: JSON.stringify({ query, variables }),
      maxRetries: 2,
      treat401AsAuthError: true,
      fetchImpl,
      sleepImpl
    });

    let data = {};
    try {
      data = JSON.parse(res.text);
    } catch {
      data = {};
    }

    if (Array.isArray(data?.errors) && data.errors.some((e) => e?.status === 401)) {
      throw new OAuthExpiredError();
    }
    return { res, data };
  };

  const viewerRes = await gqlRequest(VIEWER_QUERY);
  const viewerId = viewerRes.data?.data?.Viewer?.id;
  if (!Number.isInteger(viewerId)) {
    throw new UpstreamHttpError('anilist', viewerRes.res.status || 502, 'Could not read AniList user profile.');
  }

  const listRes = await gqlRequest(LIST_QUERY, { userId: viewerId });
  if (!listRes.res.ok || listRes.data?.errors?.length) {
    throw new UpstreamHttpError('anilist', listRes.res.status || 502, 'Could not read existing AniList manga list.');
  }

  const existingIds = new Set();
  const lists = listRes.data?.data?.MediaListCollection?.lists || [];
  for (const list of lists) {
    for (const entry of list?.entries || []) {
      if (Number.isInteger(entry?.mediaId)) {
        existingIds.add(entry.mediaId);
      }
    }
  }

  const toAdd = [];
  let skipped = 0;
  for (const id of mediaIds) {
    if (existingIds.has(id)) {
      skipped++;
    } else {
      toAdd.push(id);
    }
  }

  let added = 0;
  let failed = 0;
  const total = mediaIds.length;

  const snapshot = () => ({ current: skipped + added + failed, total, added, skipped, failed });
  if (onProgress) await onProgress(snapshot());

  for (let i = 0; i < toAdd.length; i++) {
    const mediaId = toAdd[i];
    try {
      const mutRes = await gqlRequest(SAVE_MUTATION, { mediaId });
      if (!mutRes.res.ok || mutRes.data?.errors?.length || !mutRes.data?.data?.SaveMediaListEntry) {
        log.warn(`AniList SaveMediaListEntry failed for mediaId=${mediaId}`);
        failed++;
      } else {
        added++;
      }
    } catch (err) {
      if (
        err instanceof OAuthExpiredError ||
        err instanceof RateLimitError ||
        err instanceof UpstreamBlockedError
      ) {
        err.progress = snapshot();
        throw err;
      }
      log.warn(`AniList mutation exception for mediaId=${mediaId}: ${err.message}`);
      failed++;
    }

    if (onProgress) await onProgress(snapshot());
    if (i < toAdd.length - 1 && delayMs > 0) {
      await sleepImpl(delayMs);
    }
  }

  return { total, added, skipped, failed };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/anilistImporter.test.js`
Expected: PASS

- [ ] **Step 5: Logic & Edge-Case Audit Checklist**
  - Verify 100% skip case (`toAdd.length === 0`) makes only 2 GraphQL reads (`Viewer` + `MediaListCollection`), 0 mutations, and returns `{ total, added: 0, skipped: total, failed: 0 }`.
  - Verify `gqlRequest` catches GraphQL `{ errors: [{ status: 401 }] }` even on HTTP `200`, throwing `OAuthExpiredError`.
  - Verify `err.progress` attaches accurate pre-abort counts whenever a fatal `OAuthExpiredError`/`RateLimitError`/`UpstreamBlockedError` occurs mid-loop.

- [ ] **Step 6: Commit**

```bash
git add src/utils/anilistImporter.js test/anilistImporter.test.js
git commit -m "feat(anilist): add skip-existing OAuth list importer with progress snapshots"
```

---

### Task 3.4: Phase 3 Verification & 140+ Matrix Tests

**Files:**
- Modify: `test/anilistEnricher.test.js`
- Modify: `test/anilistOAuth.test.js`
- Modify: `test/anilistImporter.test.js`

- [ ] **Step 1: Add Phase 3 matrix subtests (`>= 140` subtests)**
  - In `test/anilistEnricher.test.js`: 60 subtests covering `format` scoring matrix (`MANGA`, `NOVEL`, `ONE_SHOT`, with/without `'novel'`/`'one shot'` in query), `idMal` tie-breaking permutations, `synonyms` matching (`15` variants), empty/CJK/malformed JSON/missing `Page.media` safety, slot pacing across `8` uncached concurrent items, and cache hit zero-network guarantees.
  - In `test/anilistOAuth.test.js`: 30 subtests covering special characters in redirect URIs (`?a=1&b=2`), missing/whitespace/nullish inputs across all 4 functions, `10` distinct CSRF state hex checks, HTTP error codes (`400`, `401`, `403`, `500`, `502`, invalid JSON, abort).
  - In `test/anilistImporter.test.js`: 55 subtests covering deduplication & invalid `al_id` filtering (`0`, `-1`, `1.5`, `'10'`, `null`), 100%-already-on-list fast completion, multi-status `MediaListCollection` (`CURRENT`, `COMPLETED`, `PLANNING`, `PAUSED`, `DROPPED`, `REPEATING`, custom lists), partial non-fatal GraphQL errors (`20` mixed batch items), missing `Viewer.id`, `401` GraphQL-embedded error abort, and `429` partial-progress preservation.

- [ ] **Step 2: Run Phase 3 full regression suite**

Run: `node --test test/anilistEnricher.test.js test/anilistOAuth.test.js test/anilistImporter.test.js`
Expected: PASS (`>= 145` new Phase 3 subtests passing).

Run: `npm test`
Expected: PASS (cumulative total `>= 1,266` passing, `0` failed, `0` skipped).

- [ ] **Step 3: Commit Phase 3 matrix**

```bash
git add test/anilistEnricher.test.js test/anilistOAuth.test.js test/anilistImporter.test.js
git commit -m "test(phase3): add 145 matrix tests for AniList enricher, OAuth, and importer"
```

---

## Phase 4: Server Endpoints, Frontend UI, Docs & E2E Integration

### Task 4.1: Upgrade `src/server.js` with Dual-Target Routes, MAL XML Download & OAuth Endpoints

**Files:**
- Modify: `src/server.js:1-333`
- Modify: `test/server.test.js`

**Interfaces:**
- Consumes:
  - `store` (`consumeSessionOAuthState`, `getSessionOAuthToken`, `rejectSessionMatches`, etc.)
  - `enrichWithAniList` (`src/utils/anilistEnricher.js`)
  - `isAniListOAuthConfigured`, `generateOAuthState`, `buildAuthorizeUrl`, `exchangeCodeForToken` (`src/utils/anilistOAuth.js`)
  - `importToAniList` (`src/utils/anilistImporter.js`)
  - `exportToMalXml` (`src/exporters/mangaupdates.js`)
  - `getCooldownRemainingMs` (`src/utils/http.js`)
- Produces (`createApp(deps)` routes):
  - `GET /api/config`
  - `POST /api/enrich` (targets `'mangaupdates' | 'anilist'`, cross-target/import locks, error recovery keeping `'complete'` if other target finished)
  - `POST /api/update` (optional `target = 'mangaupdates' | 'anilist'`, `409` while `'importing'`)
  - `GET /api/download/:sessionId/:format` (`'muTxt' | 'plainTxt' | 'malXml'`)
  - `GET /api/auth/anilist/login`
  - `GET /api/auth/anilist/callback`
  - `POST /api/import/anilist` (always clears `'oauth.anilistToken': null` in `.finally(...)`)

- [ ] **Step 1: Write the failing test**

Add to `test/server.test.js`:

```js
test('server dual-target enrich, cross-lock, malXml download, and full AniList OAuth + import lifecycle', async () => {
  let activeState = null;
  const mockOAuth = {
    isConfigured: () => true,
    generateState: () => {
      activeState = 'f'.repeat(48);
      return activeState;
    },
    buildAuthorizeUrl: (s) => `https://anilist.co/api/v2/oauth/authorize?state=${s}`,
    exchangeCodeForToken: async (code) => {
      assert.equal(code, 'code_ok');
      return { accessToken: 'tok_ephemeral', expiresIn: 3600 };
    }
  };

  const { baseUrl, cleanup } = await startTestServer({
    anilistEnrichFn: async (subs) =>
      subs.map((s) => ({
        ...s,
        al_id: 30002,
        al_id_mal: 2,
        al_title: 'One Piece',
        al_url: 'https://anilist.co/manga/30002',
        al_year: 1997,
        al_format: 'MANGA',
        al_score: 0.85,
        al_match_type: 'fuzzy'
      })),
    anilistOAuth: mockOAuth,
    anilistImportFn: async (subs, token) => {
      assert.equal(token, 'tok_ephemeral');
      return { total: subs.length, added: subs.length, skipped: 0, failed: 0 };
    }
  });

  try {
    const cfg = await (await fetch(`${baseUrl}/api/config`)).json();
    assert.deepEqual(cfg, { anilistOAuthEnabled: true });

    const ex = await (await fetch(`${baseUrl}/api/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileUrl: 'https://weebcentral.com/users/U1/profiles' })
    })).json();
    const { sessionId } = ex;

    for (let i = 0; i < 30; i++) {
      const s = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
      if (s.status === 'ready') break;
      await new Promise((r) => setTimeout(r, 10));
    }

    // Login before AniList verification returns 409
    const preLogin = await fetch(`${baseUrl}/api/auth/anilist/login?sessionId=${sessionId}`, { redirect: 'manual' });
    assert.equal(preLogin.status, 409);

    // Enrich AniList
    const enr = await fetch(`${baseUrl}/api/enrich`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, target: 'anilist' })
    });
    assert.equal(enr.status, 202);
    for (let i = 0; i < 30; i++) {
      const s = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
      if (s.enrichment.anilist.status === 'complete') break;
      await new Promise((r) => setTimeout(r, 10));
    }

    // Download MAL XML
    const xmlRes = await fetch(`${baseUrl}/api/download/${sessionId}/malXml`);
    assert.equal(xmlRes.status, 200);
    assert.match(xmlRes.headers.get('content-type'), /application\/xml/);
    assert.match(xmlRes.headers.get('content-disposition'), /_mal\.xml"/);
    assert.ok((await xmlRes.text()).includes('<manga_mangadb_id>2</manga_mangadb_id>'));

    // OAuth login & callback without following external redirect
    const loginRes = await fetch(`${baseUrl}/api/auth/anilist/login?sessionId=${sessionId}`, { redirect: 'manual' });
    assert.equal(loginRes.status, 302);
    assert.match(loginRes.headers.get('location'), new RegExp(activeState));

    const cbRes = await fetch(`${baseUrl}/api/auth/anilist/callback?code=code_ok&state=${activeState}`, { redirect: 'manual' });
    assert.equal(cbRes.status, 302);
    assert.equal(cbRes.headers.get('location'), `/?sessionId=${sessionId}&anilist=connected`);

    // Public session shows anilistConnected: true, never exposes .oauth
    const sesBeforeImport = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
    assert.equal(sesBeforeImport.anilistConnected, true);
    assert.equal(sesBeforeImport.oauth, undefined);

    // Start import & verify completion + token wiped afterward
    const imp = await fetch(`${baseUrl}/api/import/anilist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId })
    });
    assert.equal(imp.status, 202);
    for (let i = 0; i < 30; i++) {
      const s = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
      if (s.import.anilist.status === 'complete') {
        assert.equal(s.anilistConnected, false);
        assert.equal(s.import.anilist.added, 1);
        break;
      }
      await new Promise((r) => setTimeout(r, 10));
    }
  } finally {
    await cleanup();
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/server.test.js`
Expected: FAIL (`/api/config` 404, `target: 'anilist'` rejected with 400)

- [ ] **Step 3: Write minimal implementation**

Update `src/server.js`:
1. Import `enrichWithAniList` (`./utils/anilistEnricher.js`), `isAniListOAuthConfigured`, `generateOAuthState`, `buildAuthorizeUrl`, `exchangeCodeForToken` (`./utils/anilistOAuth.js`), `importToAniList` (`./utils/anilistImporter.js`), and `exportToMalXml` (`./exporters/mangaupdates.js`).
2. Add default injectable dependencies in `createApp(deps)`:
   - `anilistEnrichFn = enrichWithAniList`
   - `anilistOAuth = { isConfigured: isAniListOAuthConfigured, generateState: generateOAuthState, buildAuthorizeUrl, exchangeCodeForToken }`
   - `anilistImportFn = importToAniList`
   - `authLimiter = createRateLimiter({ name: 'auth', windowMs: 600_000, maxRequests: 15 })`
   - `authCallbackLimiter = createRateLimiter({ name: 'auth-cb', windowMs: 600_000, maxRequests: 30 })`
   - `importLimiter = createRateLimiter({ name: 'import', windowMs: 600_000, maxRequests: 10 })`
3. Add `GET /api/config`:
   `return res.json({ anilistOAuthEnabled: Boolean(anilistOAuth.isConfigured()) });`
4. Generalize `POST /api/enrich`:
   - Validate `target === 'mangaupdates' || target === 'anilist'` (`ValidationError('Invalid target. Must be mangaupdates or anilist.')`).
   - Check `session.status` in `['queued', 'scraping', 'error']` (`409 scrape_not_ready`).
   - Compute `otherTarget = target === 'mangaupdates' ? 'anilist' : 'mangaupdates'`.
   - Reject `409 enrichment_in_progress` if `session.enrichment?.[otherTarget]?.status === 'enriching'`.
   - Reject `409 import_in_progress` if `session.import?.anilist?.status === 'importing'`.
   - Return `200 { success: true, status: current }` if `current.status === 'enriching' || current.status === 'complete'`.
   - Cooldown check: `checkUpstreamCooldown(res, getCooldownMsFn, target, target === 'anilist' ? 'AniList' : 'MangaUpdates')`.
   - Pick runner (`target === 'anilist' ? anilistEnrichFn : enrichFn`), update `enrichment.${target}`, and on `.catch(...)`:
     fetch fresh summary session (fallback to pre-existing status) so `restoreStatus = session.enrichment?.[otherTarget]?.status === 'complete' ? 'complete' : 'ready'`.
5. Update `POST /api/update`:
   - Destructure `{ sessionId, rejectedIndices, target = 'mangaupdates' }`.
   - Validate `target === 'mangaupdates' || target === 'anilist'`.
   - Reject `409 operation_in_progress` if `['queued', 'scraping', 'enriching'].includes(session.status) || session.import?.anilist?.status === 'importing'`.
   - Pass `target` to `store.rejectSessionMatches(sessionId, rejectedIndices, target)`.
6. Update `GET /api/download/:sessionId/:format`:
   - Accept `'muTxt'`, `'plainTxt'`, `'malXml'`.
   - For `'malXml'`: `exportToMalXml(session.subscriptions)`, `filename = ${baseFilename}_mal.xml`, `Content-Type: application/xml; charset=utf-8`.
7. Add `GET /api/auth/anilist/login`, `GET /api/auth/anilist/callback`, and `POST /api/import/anilist` per Section 5.1 of the spec.
   - Ensure `/api/import/anilist` counts deduplicated valid positive integer `al_id` items (`uniqueAlCount`), checks active `'anilist'` cooldown, requires non-empty `accessToken = await store.getSessionOAuthToken(sessionId)` (`401 oauth_required`), runs `anilistImportFn` with `createProgressThrottler` (`1_000`ms), records partial `err.progress` on errors, and **always** clears `'oauth.anilistToken': null` in `.finally(...)`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/server.test.js`
Expected: PASS (all existing + new dual-target & OAuth server tests pass)

- [ ] **Step 5: Logic & Edge-Case Audit Checklist**
  - Verify `tests/server.test.js` earlier test lines sending `{ sessionId, target: 'mangaupdates' }` or `{ sessionId, rejectedIndices }` (without `target`) behave identically!
  - Verify `callback` ALWAYS redirects with `302` to relative `/?...` and never echoes `req.query` strings unsanitized into the `Location` header (only UUID `session.sessionId` and whitelisted enum `connected | denied | expired | error`).
  - Verify `.finally(...)` wipes `oauth.anilistToken` even when `anilistImportFn` rejects synchronously or throws `OAuthExpiredError`.

- [ ] **Step 6: Commit**

```bash
git add src/server.js test/server.test.js
git commit -m "feat(server): add AniList enrichment, MAL XML export, OAuth, and import routes"
```

---

### Task 4.2: Upgrade Frontend (`public/index.html`, `public/styles.css`, `public/app.js`)

**Files:**
- Modify: `public/index.html`
- Modify: `public/styles.css`
- Modify: `public/app.js`
- Modify: `test/frontend.test.js`

**Interfaces:**
- Consumes HTTP endpoints: `GET /api/config`, `POST /api/extract`, `GET /api/session/:id`, `POST /api/enrich`, `POST /api/update`, `GET /api/download/:id/:format`, `GET /api/auth/anilist/login`, `POST /api/import/anilist`
- Produces DOM elements: `.verify-grid`, `[data-target="mangaupdates"]`, `[data-target="anilist"]`, `#anilistImportBtn`, `#downloadMalXmlBtn`, `#downloadMuTxtBtn`, `#importModal` (`#importFill`, `#importCount`, `#importAdded`, `#importSkipped`, `#importFailed`), `#importBanner`

- [ ] **Step 1: Write the failing test**

Add to `test/frontend.test.js`:

```js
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
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/frontend.test.js`
Expected: FAIL (`Missing id="anilistImportBtn" in public/index.html`)

- [ ] **Step 3: Write implementation**

1. Update `public/index.html`:
   - Replace `#step1Group` with `.verify-grid` holding `[data-target="mangaupdates"]` (`Verify with MangaUpdates` / `Needed for Comix`) and `[data-target="anilist"]` (`Verify with AniList` / `Needed for AniList, MAL XML & Mangafire`). Keep Step 1 compact/accessible even after `#step2Group` opens so users can verify the second platform at any time.
   - Replace `#step2Group` buttons with:
     - `#anilistImportBtn` (`Import Directly to AniList` / `Skip existing entries`)
     - `#downloadMalXmlBtn` (`data-file="malXml"`, `MAL XML` / `For MyAnimeList & Mangafire`)
     - `#downloadMuTxtBtn` (`data-file="muTxt"`, `MangaUpdates Links` / `For Comix`)
     - `[data-file="plainTxt"]` (`Simple List` / `Titles Only`)
   - Add `#importBanner` (`.import-banner.hidden`, `role="status"`).
   - Update `.guides-grid` 3 cards:
     - **AniList (`Direct Import`)**: 1-Click OAuth guide
     - **MyAnimeList & Mangafire (`Direct MAL XML`)**: Direct upload with MAL XML (all external links have `target="_blank" rel="noopener noreferrer"`)
     - **Comix (`MangaUpdates .txt`)**: Direct Comix import guide
   - Add `id="enrichModalDesc"` on `#enrichModal .modal-description`.
   - Add `#importModal` with `#importFill`, `#importCount`, `#importAdded`, `#importSkipped`, `#importFailed`.
2. Update `public/styles.css`:
   - Add `.verify-grid`, `.btn-export.verified`, `.btn-export:disabled`, `.guide-header.anilist`, `.import-banner`, `.import-stats` matching the existing dark theme (`--bg-secondary`, `--border`, `--accent`), plus mobile `@media (max-width: 768px)` single-column rule for `.verify-grid`.
3. Update `public/app.js`:
   - Track `state = { sessionId, subscriptions, enrichment: {}, anilistConnected: false, anilistOAuthEnabled: false, isExtracting: false, scrapePollTimer: null, enrichPollTimer: null, importPollTimer: null }`.
   - On `DOMContentLoaded`: fetch `/api/config` (`readJsonSafe`), parse `?sessionId=&anilist=`, immediately invoke `window.history.replaceState({}, '', window.location.pathname)`, and restore session if UUID-valid (`restoreSessionAfterOAuth(sessionId, anilistParam)`).
   - Wire `[data-target]` verify buttons (`handleVerifyClick`), `#anilistImportBtn` (`handleAniListImportClick` — starts import directly if `state.anilistConnected`, else redirects `/api/auth/anilist/login?sessionId=...`), `[data-file]` downloads (`handleDownload` — `malXml`, `muTxt`, `plainTxt`).
   - Parameterize `checkReviewNeeded(target, sessionData)` & `showReviewModal(items, target)` so `mu_*` or `al_*` are reviewed accurately and confirmed via `POST /api/update` with `{ sessionId, rejectedIndices, target }`, then refresh session state via `/api/session/:id` so `state.subscriptions` & step UI buttons stay synchronized.
   - Implement `startAniListImport()`, `startImportPolling()`, `#importModal` stats rendering, and `#importBanner` XSS-safe (`textContent`) summary rendering (`Added X, Skipped Y existing, Failed Z`).

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/frontend.test.js`
Expected: PASS

- [ ] **Step 5: Logic & Edge-Case Audit Checklist**
  - Verify `index.html` keeps matching counts of `target="_blank"` and `rel="noopener noreferrer"` (`test/frontend.test.js` asserts exact equality!).
  - Verify `app.js` uses `readJsonSafe(...)` on every non-polling `fetch()` response before trusting `.ok`/`.json()`, and zero `await response.json()` / `innerHTML` patterns exist.
  - Verify reload (`F5`) after OAuth callback cannot trigger duplicate imports because `history.replaceState` clears `?anilist=connected` immediately on startup.
  - Verify disabling `#anilistImportBtn` when `anilistOAuthEnabled === false` still leaves `#downloadMalXmlBtn` enabled once AniList verification completes.

- [ ] **Step 6: Commit**

```bash
git add public/index.html public/styles.css public/app.js test/frontend.test.js
git commit -m "feat(frontend): add dual verification, MAL XML download, and AniList OAuth UI"
```

---

### Task 4.3: Update `.gitignore`, `README.md` & Add Phase 4 + Full-Workflow Test Matrix (`>= 120` New Tests)

**Files:**
- Modify: `.gitignore`
- Modify: `README.md`
- Modify: `test/server.test.js`
- Modify: `test/frontend.test.js`
- Modify: `test/comprehensive.test.js`

- [ ] **Step 1: Update `.gitignore` and `README.md`**
  - Add `# Local AniList cache` + `cache_anilist.json` to `.gitignore`.
  - Update `README.md` to document:
    - Step-by-step usage for `Verify with AniList`, `Import Directly to AniList` (`Skip existing`), `MAL XML` for MyAnimeList & Mangafire, and `MangaUpdates Links` for Comix.
    - Environment Variables table adding `ANILIST_CLIENT_ID`, `ANILIST_CLIENT_SECRET`, `ANILIST_REDIRECT_URI` and a clear **"AniList OAuth Setup (Local vs Render)"** subsection explaining AniList's single-Redirect-URI rule and why separate Local (`http://localhost:6767/api/auth/anilist/callback`) and Render (`https://<your-app>.onrender.com/api/auth/anilist/callback`) Developer Apps are needed.

- [ ] **Step 2: Add Phase 4 & Comprehensive Matrix Tests (`>= 120` subtests)**
  - In `test/server.test.js` (`>= 50` subtests):
    - `GET /api/config` true/false matrix.
    - `POST /api/enrich`: invalid targets (`''`, `'comix'`, `null`), both orders (`MU -> AL` and `AL -> MU`), `409 enrichment_in_progress` cross-lock, `409 import_in_progress` lock, `'complete'` status preserved on second-target error, idempotent retry after error, `'anilist'` cooldown `429` without blocking `'mangaupdates'`.
    - `GET /api/download/:id/malXml`: `200` XML headers & sanitized userId filename, zero-match valid empty XML, invalid formats rejected `400`.
    - `/api/auth/anilist/login` & `/callback`: `503` unconfigured, `400` bad UUID, `404` missing session, `409` unverified AniList, `409` importing active, `302 /?anilist=expired` on replay/bad state/expired state, `302 /?sessionId=...&anilist=denied`, `302 /?sessionId=...&anilist=error` on token exchange error/missing code, rate limiter `429` enforcement.
    - `/api/import/anilist`: `400`/`404`/`409`/`401 oauth_required`/`429` cooldown, idempotent `200` while importing, `err.progress` partial error persisted AND `oauth.anilistToken` cleared in `finally` on both success and failure.
  - In `test/frontend.test.js` (`>= 25` subtests): validate every guide card link, modal field ID, ARIA banner attributes, no unsafe HTML sinks, `.gitignore` + `README.md` AniList doc presence.
  - In `test/comprehensive.test.js` (`>= 50` subtests): full end-to-end offline workflow integrating real `store.js` + real `queue.js` + real `scraper.js` + real `enricher.js` + real `anilistEnricher.js` + real `anilistImporter.js` + real `exportToMalXml` + real Express `server.js` over live HTTP loopback: extract -> verify MU -> verify AniList -> reject low-confidence AniList match (`POST /api/update` `target: 'anilist'`) -> download `malXml` (confirming rejected item omitted & `mu_*` preserved!) -> OAuth `/login` + `/callback` -> `POST /api/import/anilist` (confirming pre-existing entries skipped & missing entries added, `oauth.anilistToken` wiped!).

- [ ] **Step 3: Commit docs, gitignore & Phase 4 tests**

```bash
git add .gitignore README.md test/server.test.js test/frontend.test.js test/comprehensive.test.js
git commit -m "docs+test(phase4): document AniList OAuth setup and add 125 server, frontend, and E2E matrix tests"
```

---

### Task 4.4: Final Verification Gate (`>= 500` New Tests & Full Cleanliness Check)

**Files:**
- Read-only verification across working tree and full `node --test` output

- [ ] **Step 1: Run complete `npm test` suite**

Run: `npm test`
Expected:
- `# fail 0`
- `# skipped 0`
- `# cancelled 0`
- `# tests >= 1371` (`871` baseline + `>= 500` new AniList tests & subtests passing)

- [ ] **Step 2: Security & Working-Tree Hygiene Audit**

Run:
```powershell
git status --short; Select-String -Path "public/app.js" -Pattern "innerHTML"; git diff --name-only main~4..HEAD
```
Verify:
- `git status --short` is completely clean (zero untracked test temp files or `cache_anilist.json` modified/tracked).
- Zero `innerHTML` occurrences in `public/app.js`.
- `.gitignore` excludes `cache_anilist.json`.
- Server start smoke check (optional ephemeral port check cleanly stopped) works with missing `ANILIST_*` env vars (unauthenticated mode) and does not crash.

- [ ] **Step 3: Tag or mark Plan Ready for Final Code Review**
All Phases 1–4 complete and verified.
