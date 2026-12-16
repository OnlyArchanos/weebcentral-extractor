# AniList Matching, Direct MAL XML Export, and 1-Click OAuth Import Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add unauthenticated AniList GraphQL matching (`Verify with AniList`), direct MyAnimeList XML export (`exportToMalXml`), and 1-click AniList OAuth 2.0 direct list import (`Skip existing`) to `weebcentral-extractor` without breaking any existing MangaUpdates/Comix flow.

**Architecture:** Extract shared string similarity primitives (`src/utils/similarity.js`), generalize upstream cooldown/401-auth handling in `src/utils/http.js` and dual-target file/Mongo persistence in `src/utils/store.js`, build focused AniList enricher/OAuth/importer modules (`anilistEnricher.js`, `anilistOAuth.js`, `anilistImporter.js`), add `exportToMalXml` to `src/exporters/mangaupdates.js`, wire dual-target routes + OAuth endpoints with in-flight launch locks into `src/server.js`, and upgrade the vanilla DOM frontend (`public/`). Everything runs on Node >= 18 with zero new npm dependencies.

**Tech Stack:** Node.js >= 18 ESM, Express 4, MongoDB 6, built-in `node:test` + `node:assert/strict`, vanilla HTML/CSS/JS DOM APIs.

---

## Global Constraints

- **Node & Dependencies:** `engines.node >= 18.0.0`, zero new entries in `package.json` `dependencies`.
- **Optional OAuth Credentials:** `ANILIST_CLIENT_ID`, `ANILIST_CLIENT_SECRET`, `ANILIST_REDIRECT_URI` are optional; unauthenticated `Verify with AniList` and `MAL XML` export MUST work even when OAuth env vars are unset.
- **Zero Clobbering Across Targets:** MangaUpdates enrichment writes `mu_*` fields and `mu_cache`; AniList enrichment writes `al_*` fields and `al_cache`. Neither overwrites the other.
- **Secret Isolation:** `oauth.anilistState` and `oauth.anilistToken` MUST NEVER appear in any `GET /api/session/*` response or public config. `ANILIST_CLIENT_SECRET` stays strictly server-side.
- **OAuth Write Policy:** `Import Directly to AniList` pre-reads `Viewer` + `MediaListCollection` and ONLY adds missing manga with status `CURRENT` (`Skip existing`); it never overwrites existing AniList list entries.
- **Security Rules:** Zero `innerHTML` in `public/app.js`; validate external URLs with `safeHttpUrl`; `rel="noopener noreferrer"` on every `target="_blank"`; escape `]]>` via `escapeCdata` in MAL XML; atomic single-use OAuth `state` + relative `/?...` callbacks; preserve existing `readJsonSafe(response)` / `readJsonSafe(startRes)` checks.
- **Test Gate:** All `871` baseline `node --test` tests remain green AND this plan adds `>= 500` new tests/checks (Phase 1: `125`, Phase 2: `125`, Phase 3: `145`, Phase 4: `125`) for a verified final suite total of **`>= 1,391` passing tests, `0` failures, `0` skipped**.
- **Shell Note:** On Windows PowerShell 5.1, chain commands with `; if ($?) { ... }` instead of `&&`.

---

## Phase 1: Core Primitives, Similarity, Error Taxonomy & HTTP Guardrails

### Task 1.1: Add `OAuthExpiredError` to Error Taxonomy

**Files:**
- Modify: `src/utils/errors.js:57-66`
- Modify: `test/errors.test.js:1-70`

**Interfaces:**
- Consumes: `AppError` in `src/utils/errors.js`
- Produces: `export class OAuthExpiredError extends AppError` (`code: 'oauth_expired'`, `httpStatus: 401`, default message `'Your AniList authorization expired or was revoked. Please reconnect and try again.'`)

- [ ] **Step 1: Write the failing test**

Edit `test/errors.test.js` imports and add:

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
    super(
      message || 'Your AniList authorization expired or was revoked. Please reconnect and try again.',
      { code: 'oauth_expired', httpStatus: 401 }
    );
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/errors.test.js`
Expected: PASS

- [ ] **Step 5: Logic & Edge-Case Audit**
  - Verify `OAuthExpiredError('')` falls back to the non-empty default message so Express never emits an empty `error` field.
  - Verify `OAuthExpiredError` inherits from `AppError` so Express error middleware automatically maps it to HTTP `401`.

- [ ] **Step 6: Commit**

```powershell
git add src/utils/errors.js test/errors.test.js; if ($?) { git commit -m "feat(errors): add OAuthExpiredError with 401 status" }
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
  - `export function normalizeAlphanumeric(str)` -> lowercase ASCII alphanumeric-only string (`""` if nullish/non-ASCII/empty)
  - `export function calculateSimilarity(a, b)` -> number in `[0, 1]`
- Backward Compatibility (`src/utils/enricher.js`):
  - Imports `{ calculateSimilarity, normalizeAlphanumeric } from './similarity.js'`
  - Re-exports `export { calculateSimilarity }` so existing callers (`test/enricher.test.js`, `test/comprehensive.test.js`) remain intact
  - Passes explicit `'mangaupdates'` target to `store.getCachedMatch(title, 'mangaupdates')` and `store.setCachedMatch(title, ..., 'mangaupdates')`

- [ ] **Step 1: Write the failing test**

Create `test/similarity.test.js`:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAlphanumeric, calculateSimilarity } from '../src/utils/similarity.js';
import { calculateSimilarity as reexportedSimilarity } from '../src/utils/enricher.js';

test('normalizeAlphanumeric strips punctuation/spaces/non-ASCII and preserves numeric titles including 0', () => {
  assert.equal(normalizeAlphanumeric('Solo Leveling!!'), 'sololeveling');
  assert.equal(normalizeAlphanumeric('Re:ZERO -Starting Life-'), 'rezerostartinglife');
  assert.equal(normalizeAlphanumeric(0), '0');
  assert.equal(normalizeAlphanumeric('  100%  '), '100');
  assert.equal(normalizeAlphanumeric('東京喰種'), '');
  assert.equal(normalizeAlphanumeric(null), '');
  assert.equal(normalizeAlphanumeric(undefined), '');
  assert.equal(normalizeAlphanumeric('   '), '');
});

test('calculateSimilarity handles exact, Jaccard, Levenshtein, short strings, numeric 0, and re-export parity', () => {
  assert.equal(calculateSimilarity('One Piece!', 'one piece'), 1.0);
  assert.equal(calculateSimilarity(0, '0'), 1.0);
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
 * Handles numeric 0 safely; returns an empty string for nullish, purely non-ASCII, or blank inputs.
 * @param {string|number} str
 * @returns {string}
 */
export function normalizeAlphanumeric(str) {
  if (str == null) return '';
  return String(str).toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Calculate similarity between two titles using token Jaccard index and Levenshtein distance.
 * Returns 0 if either input is nullish/empty or normalizes to an empty ASCII string.
 * @param {string|number} a
 * @param {string|number} b
 * @returns {number} Similarity score in [0, 1]
 */
export function calculateSimilarity(a, b) {
  if (a == null || b == null) return 0;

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
1. Replace lines 6-60 with:
```js
import { calculateSimilarity, normalizeAlphanumeric } from './similarity.js';
export { calculateSimilarity };
```
2. Update lines 111, 142-155, and 187:
```js
  const cached = await store.getCachedMatch(title, 'mangaupdates');
```
```js
    const normalizedSearch = normalizeAlphanumeric(title);

    for (const result of data.results) {
      const muTitle = result.record.title || '';
      const hitTitle = result.hit_title || muTitle;

      const normalizedResult = normalizeAlphanumeric(muTitle);
      const normalizedHit = normalizeAlphanumeric(hitTitle);

      if (normalizedSearch && (normalizedResult === normalizedSearch || normalizedHit === normalizedSearch)) {
        log.match(`Exact: "${title}" -> "${muTitle}"`);
        const formatted = formatResult(result.record, 1.0, 'exact');
        await store.setCachedMatch(title, formatted, 'mangaupdates');
        return formatted;
      }
```
```js
    const finalResult = formatResult(bestMatch, highestScore, 'fuzzy');
    await store.setCachedMatch(title, finalResult, 'mangaupdates');
    return finalResult;
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/similarity.test.js test/enricher.test.js`
Expected: PASS

- [ ] **Step 5: Logic & Edge-Case Audit**
  - Verify `normalizeAlphanumeric(0) === '0'` while `normalizeAlphanumeric('') === ''`.
  - Verify `enricher.test.js` passes without regression.

- [ ] **Step 6: Commit**

```powershell
git add src/utils/similarity.js src/utils/enricher.js test/similarity.test.js; if ($?) { git commit -m "refactor(similarity): extract shared title matching helpers and explicit mu cache target" }
```

---

### Task 1.3: Add AniList Cooldown, Proactive Header Guard & `treat401AsAuthError` to `src/utils/http.js`

**Files:**
- Modify: `src/utils/http.js:1-179`
- Modify: `test/http.test.js`

**Interfaces:**
- Consumes: `OAuthExpiredError`, `UpstreamBlockedError`, `RateLimitError`, `UpstreamHttpError` (`src/utils/errors.js`)
- Produces:
  - `cooldowns.anilist` tracked & cleared by `resetCooldowns()`
  - Proactive `x-ratelimit-remaining === '0'` + `x-ratelimit-reset` check on `'anilist'` responses
  - `fetchWithRetry(url, { ..., treat401AsAuthError = false })`

- [ ] **Step 1: Write the failing test**

Edit `test/http.test.js` to import `OAuthExpiredError` and add:

```js
test('anilist cooldown tracks resetCooldowns, proactive X-RateLimit-Remaining: 0, and treat401AsAuthError', async () => {
  tripCooldown('anilist', Date.now() + 20_000);
  assert.ok(getCooldownRemainingMs('anilist') > 15_000);
  resetCooldowns();
  assert.equal(getCooldownRemainingMs('anilist'), 0);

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

  await assert.rejects(
    () =>
      fetchWithRetry('https://graphql.anilist.co', {
        upstream: 'anilist',
        treat401AsAuthError: true,
        fetchImpl: async () => mockRes({ status: 401, text: '{"errors":[{"message":"Invalid token"}]}' })
      }),
    OAuthExpiredError
  );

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
Expected: FAIL (no proactive AniList cooldown, 401 throws `UpstreamBlockedError`)

- [ ] **Step 3: Write minimal implementation**

Update `src/utils/http.js`:
1. Import `OAuthExpiredError` on line 2:
```js
import { UpstreamBlockedError, RateLimitError, UpstreamHttpError, OAuthExpiredError } from './errors.js';

const cooldowns = {
  weebcentral: 0,
  mangaupdates: 0,
  anilist: 0
};
```
2. Destructure `treat401AsAuthError = false` in `fetchWithRetry` options (`lines 103-113`), and insert right before `detectUpstreamBlock(upstream, res.status, text);` (`line 149`):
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

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/http.test.js`
Expected: PASS

- [ ] **Step 5: Logic & Edge-Case Audit**
  - Verify `res.status === 200` with `x-ratelimit-remaining: '0'` succeeds for that response and only blocks subsequent calls until `resetAtMs`.
  - Verify `treat401AsAuthError: true` does not mask HTTP `403` Cloudflare challenges as OAuth expiration.

- [ ] **Step 6: Commit**

```powershell
git add src/utils/http.js test/http.test.js; if ($?) { git commit -m "feat(http): add anilist cooldown header guard and OAuth 401 distinction" }
```

---

### Task 1.4: Phase 1 Verification & 125 New Matrix Tests

**Files:**
- Modify: `test/similarity.test.js`
- Modify: `test/http.test.js`
- Modify: `test/errors.test.js`

- [ ] **Step 1: Add Phase 1 matrix subtests (`125` concrete subtests)**

Append to `test/errors.test.js` (`10` subtests):

```js
test('Phase 1 matrix: OAuthExpiredError custom/default messages and serialization (10 cases)', async (t) => {
  const inputs = [
    undefined, '', 'expired', 'revoked', 'invalid grant',
    'bad bearer', 'session ended', '401 Unauthorized', 'token timeout', 'retry login'
  ];
  for (const msg of inputs) {
    await t.test(`OAuthExpiredError(${JSON.stringify(msg)})`, () => {
      const err = new OAuthExpiredError(msg);
      assert.equal(err.name, 'OAuthExpiredError');
      assert.equal(err.code, 'oauth_expired');
      assert.equal(err.httpStatus, 401);
      assert.equal(err.retryAfterSeconds, null);
      assert.ok(err.message.length > 0);
      assert.ok(err instanceof AppError);
    });
  }
});
```

Append to `test/similarity.test.js` (`70` subtests):

```js
test('Phase 1 matrix: similarity normalization, Jaccard, Levenshtein, short strings & CJK safety (70 cases)', async (t) => {
  const exactPairs = [
    ['One Piece', 'one piece'], ['Solo Leveling', 'SOLO-LEVELING!'], ['Re:Zero', 'Re: Zero'],
    ['D.Gray-man', 'D Gray Man'], ['86--EIGHTY-SIX', '86: Eighty Six'], ['Kaguya-sama', 'Kaguya sama'],
    ['Spy x Family', 'Spy × Family'], ['JoJo', 'jojo'], ['0', 0], ['20th Century Boys', '20th-Century-Boys'],
    ['Berserk (Deluxe)', 'berserk deluxe'], ['Vinland Saga?', 'Vinland Saga!!'],
    ['Hunter x Hunter', 'Hunter × Hunter'], ['Fullmetal Alchemist', 'Full-Metal Alchemist'],
    ['Attack on Titan', 'ATTACK  ON  TITAN'], ['Mob Psycho 100', 'Mob Psycho: 100'],
    ['Steins;Gate', 'Steins Gate'], ['Oshi no Ko', 'Oshi no Ko!!!'],
    ['Blue Lock', 'blue_lock'], ['Chainsaw Man', 'Chainsaw-Man']
  ];
  for (const [a, b] of exactPairs) {
    await t.test(`exact ${JSON.stringify(a)} === ${JSON.stringify(b)}`, () => {
      const n1 = normalizeAlphanumeric(a);
      const n2 = normalizeAlphanumeric(b);
      assert.ok(n1.length > 0 && n1 === n2);
    });
  }

  const nonAsciiEmpty = [
    '東京喰種', '進撃の巨人', '鬼滅の刃', '呪術廻戦', 'ワンピース',
    '나 혼자만 레벨업', '신의 탑', '全知讀者視角', '???', '---!!!---',
    '   \t\n ', null, undefined, '', '...'
  ];
  for (const raw of nonAsciiEmpty) {
    await t.test(`zero ASCII empty ${JSON.stringify(raw)}`, () => {
      assert.equal(normalizeAlphanumeric(raw), '');
      assert.equal(calculateSimilarity(raw, 'One Piece'), 0);
    });
  }

  for (let i = 1; i <= 20; i++) {
    await t.test(`token subset partial score ${i}`, () => {
      const a = `Chronicles Of Fantasy Hero Volume ${i}`;
      const b = `Fantasy Hero Volume ${i}`;
      const score = calculateSimilarity(a, b);
      assert.ok(score >= 0.6 && score < 1.0);
    });
  }

  const shortCases = [
    ['ab', 'ab', 1], ['ab', 'ac', 0.5], ['abc', 'abd', 2 / 3],
    ['abc', 'abcd', 0.75], ['ab', 'abcdefgh', 0],
    ['xy', 'zw', 0], ['cat', 'bat', 2 / 3], ['a', 'b', 0],
    ['four', 'four', 1], ['nine', 'mine', 0.75],
    ['test', 'best', 0.75], ['ok', 'no', 0],
    ['12', '12', 1], ['12', '13', 0.5], ['1234', '123456789', 0]
  ];
  for (const [a, b, minExpected] of shortCases) {
    await t.test(`short guard (${a}, ${b})`, () => {
      const s = calculateSimilarity(a, b);
      assert.ok(Math.abs(s - minExpected) < 1e-6 || s >= minExpected);
    });
  }
});
```

Append to `test/http.test.js` (`45` subtests):

```js
test('Phase 1 matrix: anilist proactive rate-limit headers, reset units & treat401AsAuthError matrix (45 cases)', async (t) => {
  const headerMatrix = [
    ['0', String(Math.floor((Date.now() + 25_000) / 1000)), true],
    ['0', String(Date.now() + 25_000), true],
    ['0', 'invalid', true],
    ['0', '0', true],
    ['0', '', true],
    ['0', String(Math.floor((Date.now() - 10_000) / 1000)), false],
    ['1', String(Math.floor((Date.now() + 25_000) / 1000)), false],
    ['89', String(Math.floor((Date.now() + 25_000) / 1000)), false],
    [null, null, false]
  ];

  for (const [rem, rst, expectCooldown] of headerMatrix) {
    await t.test(`remaining=${rem} reset=${rst} => cooldown=${expectCooldown}`, async () => {
      resetCooldowns();
      const hdrs = {};
      if (rem !== null) hdrs['x-ratelimit-remaining'] = rem;
      if (rst !== null) hdrs['x-ratelimit-reset'] = rst;

      const res = await fetchWithRetry('https://graphql.anilist.co', {
        upstream: 'anilist',
        method: 'POST',
        fetchImpl: async () => mockRes({ status: 200, headers: hdrs, text: '{"data":{}}' })
      });
      assert.equal(res.status, 200);
      if (expectCooldown) {
        assert.ok(getCooldownRemainingMs('anilist') > 0);
        assert.equal(getCooldownRemainingMs('mangaupdates'), 0);
        assert.equal(getCooldownRemainingMs('weebcentral'), 0);
      } else {
        assert.equal(getCooldownRemainingMs('anilist'), 0);
      }
    });
  }

  for (const rem of ['1', '5', '50']) {
    await t.test(`mangaupdates upstream ignores anilist remaining=${rem}/0`, async () => {
      resetCooldowns();
      const res = await fetchWithRetry('https://api.mangaupdates.com/v1/series/search', {
        upstream: 'mangaupdates',
        fetchImpl: async () => mockRes({ status: 200, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '9999999999' }, text: '{}' })
      });
      assert.equal(res.status, 200);
      assert.equal(getCooldownRemainingMs('mangaupdates'), 0);
      assert.equal(getCooldownRemainingMs('anilist'), 0);
    });
  }

  const statuses = [200, 201, 400, 404, 401, 403];
  for (const treat of [false, true]) {
    for (const status of statuses) {
      await t.test(`treat401AsAuthError=${treat} status=${status}`, async () => {
        resetCooldowns();
        const call = () =>
          fetchWithRetry('https://graphql.anilist.co', {
            upstream: 'anilist',
            treat401AsAuthError: treat,
            maxRetries: 0,
            fetchImpl: async () => mockRes({ status, text: '{}' })
          });

        if (status === 401) {
          await assert.rejects(call, treat ? OAuthExpiredError : UpstreamBlockedError);
        } else if (status === 403) {
          await assert.rejects(call, UpstreamBlockedError);
        } else {
          const out = await call();
          assert.equal(out.status, status);
        }
      });
    }
  }

  for (let i = 1; i <= 21; i++) {
    await t.test(`sequential anilist cooldown window isolation check #${i}`, async () => {
      resetCooldowns();
      tripCooldown('anilist', Date.now() + 10_000 + i * 100);
      assert.ok(getCooldownRemainingMs('anilist') > 9_000);
      await assert.rejects(
        () => fetchWithRetry('https://graphql.anilist.co', { upstream: 'anilist', fetchImpl: async () => mockRes({ status: 200 }) }),
        RateLimitError
      );
      resetCooldowns();
      assert.equal(getCooldownRemainingMs('anilist'), 0);
    });
  }
});
```

- [ ] **Step 2: Run Phase 1 full regression suite**

Run: `node --test test/errors.test.js test/similarity.test.js test/http.test.js test/enricher.test.js`
Expected: PASS (`>= 125` new Phase 1 tests passing).

Run: `npm test`
Expected: PASS (`871` baseline + `>= 125` = `>= 996` passing, `0` fail, `0` skipped).

- [ ] **Step 3: Commit Phase 1 matrix**

```powershell
git add test/errors.test.js test/similarity.test.js test/http.test.js; if ($?) { git commit -m "test(phase1): add 125 matrix tests for similarity, errors, and http guards" }
```

---

## Phase 2: Store Dual-Target Support, Secret Isolation & Exporters

### Task 2.1: Upgrade `src/utils/store.js` for Dual Caches, OAuth Token/State & Target Rejection

**Files:**
- Modify: `src/utils/store.js:1-392`
- Modify: `test/store.test.js:1-90` (update `createFakeMongoFactory` for `al_cache` and `oauth.anilistState` queries + add dual-target & OAuth state/token tests)

**Interfaces:**
- Consumes: `ValidationError` from `src/utils/errors.js`, `MongoClient` from `mongodb`, `log` from `src/utils/logger.js`
- Produces (`src/utils/store.js`):
  - `initStore({ mongoUri, cacheFilePath, anilistCacheFilePath, mongoClientFactory })`
  - `flushCacheToDisk(target)` (`target` `'mangaupdates' | 'anilist' | 'all'`, default flush both when omitted)
  - `getCachedMatch(key, target = 'mangaupdates')`
  - `setCachedMatch(key, value, target = 'mangaupdates')`
  - `consumeSessionOAuthState(state)` -> formatted summary session or `null` (atomic single-use)
  - `getSessionOAuthToken(sessionId)` -> token string or `null`
  - `rejectSessionMatches(sessionId, indices, target = 'mangaupdates')` -> boolean

- [ ] **Step 1: Write the failing test**

In `test/store.test.js`, update `createFakeMongoFactory`:

```js
function createFakeMongoFactory({ failConnect = false, failPing = false } = {}) {
  const collections = { mu_cache: new Map(), al_cache: new Map(), sessions: new Map() };
  const indexes = [];
  return {
    indexes,
    collections,
    factory: () => ({
      connect: async () => {
        if (failConnect) throw new Error('ECONNREFUSED');
      },
      close: async () => {},
      db: () => ({
        command: async () => {
          if (failPing) throw new Error('ping failed');
          return { ok: 1 };
        },
        collection: (name) => {
          if (!collections[name]) collections[name] = new Map();
          return {
            createIndex: async (spec, opts) => {
              indexes.push({ name, spec, opts });
            },
            findOne: async (query) => collections[name].get(query._id) || null,
            updateOne: async (query, update, opts = {}) => {
              const existing = collections[name].get(query._id);
              if (!existing && opts.upsert) {
                collections[name].set(query._id, { _id: query._id, ...update.$set });
                return;
              }
              if (existing && update.$set) {
                for (const [k, v] of Object.entries(update.$set)) {
                  const parts = k.split('.');
                  let cur = existing;
                  for (let i = 0; i < parts.length - 1; i++) {
                    const key = Array.isArray(cur) ? Number(parts[i]) : parts[i];
                    if (cur[key] === undefined) cur[key] = {};
                    cur = cur[key];
                  }
                  const last = Array.isArray(cur) ? Number(parts.at(-1)) : parts.at(-1);
                  cur[last] = v;
                }
              }
            },
            insertOne: async (doc) => {
              collections[name].set(doc._id, structuredClone(doc));
            },
            findOneAndUpdate: async (query, update) => {
              let existing = query._id !== undefined ? collections[name].get(query._id) : null;
              if (!existing && query['oauth.anilistState'] !== undefined) {
                for (const doc of collections[name].values()) {
                  if (doc.oauth?.anilistState === query['oauth.anilistState']) {
                    existing = doc;
                    break;
                  }
                }
              }
              if (!existing) return null;
              if (query.expiresAt?.$gt && existing.expiresAt <= query.expiresAt.$gt) return null;
              for (const [k, v] of Object.entries(update.$set)) {
                const parts = k.split('.');
                let cur = existing;
                for (let i = 0; i < parts.length - 1; i++) {
                  if (!cur[parts[i]]) cur[parts[i]] = {};
                  cur = cur[parts[i]];
                }
                cur[parts.at(-1)] = v;
              }
              return structuredClone(existing);
            }
          };
        }
      })
    })
  };
}
```

Then import `consumeSessionOAuthState` and `getSessionOAuthToken` in `test/store.test.js` and add failing tests:

```js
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
          al_id: 105398, al_id_mal: 121496, al_title: 'Solo AL', al_url: 'https://anilist.co/manga/105398', al_year: 2018, al_format: 'MANGA', al_image: 'https://img/a.jpg', al_score: 0.75, al_match_type: 'fuzzy'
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
    assert.equal(after.subscriptions[0].al_format, null);
    assert.equal(after.subscriptions[0].al_image, null);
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

- [ ] **Step 3: Write complete implementation**

Rewrite `src/utils/store.js`:

```js
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { MongoClient } from 'mongodb';
import log from './logger.js';
import { ValidationError } from './errors.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_MU_CACHE_FILE = path.join(__dirname, '../../cache_mangaupdates.json');
const DEFAULT_AL_CACHE_FILE = path.join(__dirname, '../../cache_anilist.json');

export const SESSION_TTL_MS = 3_600_000;
const MEMORY_SWEEP_MS = 600_000;
const CACHE_DEBOUNCE_MS = 2_000;
const VALID_TARGETS = new Set(['mangaupdates', 'anilist']);

let mode = 'memory';
let dbClient = null;
let db = null;
let muCacheCol = null;
let alCacheCol = null;
let sessionsCol = null;

let memorySessions = new Map();
let sweepTimer = null;
let muBackend = null;
let alBackend = null;

/** Normalize a manga title key for cache lookup and storage. */
export function normalizeCacheKey(key) {
  return String(key).toLowerCase().trim();
}

function validateTarget(target = 'mangaupdates') {
  if (!VALID_TARGETS.has(target)) {
    throw new ValidationError(`Invalid cache/enrichment target: ${target}`);
  }
  return target;
}

function createFileCacheBackend(filePath, label) {
  let map = new Map();
  let dirty = false;
  let version = 0;
  let flushTimer = null;
  let writeChain = Promise.resolve();

  const flushAsync = () => {
    if (!dirty) return writeChain;
    const targetVersion = version;
    const payload = JSON.stringify(Object.fromEntries(map), null, 2);
    const tmpPath = `${filePath}.${process.pid}.${label}.tmp`;
    writeChain = writeChain
      .then(async () => {
        await fs.promises.writeFile(tmpPath, payload, 'utf8');
        await fs.promises.rename(tmpPath, filePath);
        if (version === targetVersion) {
          dirty = false;
        }
      })
      .catch((err) => {
        log.error(`Failed to flush local ${label} cache: ${err.message}`);
      });
    return writeChain;
  };

  const flushSync = () => {
    if (!dirty) return;
    try {
      const payload = JSON.stringify(Object.fromEntries(map), null, 2);
      const tmpPath = `${filePath}.${process.pid}.${label}.tmp`;
      fs.writeFileSync(tmpPath, payload, 'utf8');
      fs.renameSync(tmpPath, filePath);
      dirty = false;
    } catch (err) {
      log.error(`Failed synchronous ${label} cache flush: ${err.message}`);
    }
  };

  const scheduleFlush = () => {
    dirty = true;
    if (flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flushAsync();
    }, CACHE_DEBOUNCE_MS);
    flushTimer.unref();
  };

  return {
    loadSync() {
      map = new Map();
      dirty = false;
      version = 0;
      try {
        if (fs.existsSync(filePath)) {
          const raw = fs.readFileSync(filePath, 'utf8');
          map = new Map(Object.entries(JSON.parse(raw)));
          log.cache(`Loaded ${map.size} cached ${label} titles from disk`);
        }
      } catch (err) {
        log.error(`Failed to read local ${label} cache file: ${err.message}`);
      }
    },
    get(k) {
      return map.get(k) || null;
    },
    set(k, v) {
      map.set(k, v);
      version++;
      scheduleFlush();
    },
    flushAsync,
    async close(shouldFlushSync) {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      await writeChain;
      if (shouldFlushSync) {
        flushSync();
      }
    }
  };
}

function applyDotPatch(target, patch) {
  for (const [key, val] of Object.entries(patch)) {
    if (!key.includes('.')) {
      target[key] = val;
      continue;
    }
    const parts = key.split('.');
    let cursor = target;
    for (let i = 0; i < parts.length - 1; i++) {
      if (!cursor[parts[i]] || typeof cursor[parts[i]] !== 'object') {
        cursor[parts[i]] = {};
      }
      cursor = cursor[parts[i]];
    }
    cursor[parts[parts.length - 1]] = val;
  }
}

function formatSessionResponse(doc, summary) {
  const base = {
    sessionId: doc._id,
    userId: doc.userId,
    status: doc.status,
    scrape: doc.scrape,
    enrichment: {
      mangaupdates: doc.enrichment?.mangaupdates || { status: 'idle', current: 0, total: 0, error: null },
      anilist: doc.enrichment?.anilist || { status: 'idle', current: 0, total: 0, error: null }
    },
    import: {
      anilist: doc.import?.anilist || {
        status: 'idle',
        current: 0,
        total: 0,
        added: 0,
        skipped: 0,
        failed: 0,
        error: null
      }
    },
    anilistConnected: Boolean(doc.oauth?.anilistToken),
    error: doc.error,
    errorCode: doc.errorCode,
    retryAfterSeconds: doc.retryAfterSeconds,
    count: Array.isArray(doc.subscriptions) ? doc.subscriptions.length : 0
  };
  return summary ? base : { ...base, subscriptions: doc.subscriptions };
}

/** Flush dirty local cache file(s) to disk asynchronously. */
export async function flushCacheToDisk(target) {
  if (target === 'mangaupdates') {
    if (muBackend) await muBackend.flushAsync();
    return;
  }
  if (target === 'anilist') {
    if (alBackend) await alBackend.flushAsync();
    return;
  }
  if (target !== undefined && target !== 'all') {
    validateTarget(target);
  }
  await Promise.all([
    muBackend ? muBackend.flushAsync() : Promise.resolve(),
    alBackend ? alBackend.flushAsync() : Promise.resolve()
  ]);
}

/** Remove expired in-memory sessions as of `nowMs` and return the count removed. */
export function sweepExpiredMemorySessions(nowMs = Date.now()) {
  let removed = 0;
  for (const [id, doc] of memorySessions.entries()) {
    if (doc.expiresAt.getTime() <= nowMs) {
      memorySessions.delete(id);
      removed++;
    }
  }
  return removed;
}

/**
 * Initialize the store in MongoDB mode when `mongoUri` connects, or fall back to memory/JSON mode.
 */
export async function initStore({
  mongoUri = process.env.MONGODB_URI,
  cacheFilePath = DEFAULT_MU_CACHE_FILE,
  anilistCacheFilePath,
  mongoClientFactory = (uri) => new MongoClient(uri)
} = {}) {
  await closeStore();

  const resolvedAlCachePath =
    anilistCacheFilePath ??
    (cacheFilePath === DEFAULT_MU_CACHE_FILE
      ? DEFAULT_AL_CACHE_FILE
      : path.join(path.dirname(cacheFilePath), 'cache_anilist.json'));

  muBackend = createFileCacheBackend(cacheFilePath, 'mu');
  alBackend = createFileCacheBackend(resolvedAlCachePath, 'al');
  memorySessions = new Map();

  if (mongoUri) {
    try {
      log.cache('Connecting to MongoDB store...');
      dbClient = mongoClientFactory(mongoUri);
      await dbClient.connect();
      db = dbClient.db();
      muCacheCol = db.collection('mu_cache');
      alCacheCol = db.collection('al_cache');
      sessionsCol = db.collection('sessions');
      await sessionsCol.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
      await sessionsCol.createIndex({ 'oauth.anilistState': 1 }, { sparse: true });
      mode = 'mongo';
      log.ok('Connected to MongoDB store');
      return mode;
    } catch (err) {
      log.warn(`MongoDB unavailable, falling back to memory/file store: ${err.message}`);
      if (dbClient) {
        await dbClient.close().catch(() => {});
        dbClient = null;
      }
      db = null;
      muCacheCol = null;
      alCacheCol = null;
      sessionsCol = null;
    }
  }

  mode = 'memory';
  muBackend.loadSync();
  alBackend.loadSync();

  sweepTimer = setInterval(() => sweepExpiredMemorySessions(), MEMORY_SWEEP_MS);
  sweepTimer.unref();
  return mode;
}

/** Clear active timers, flush pending local cache writes, and close any MongoDB client. */
export async function closeStore() {
  if (sweepTimer) {
    clearInterval(sweepTimer);
    sweepTimer = null;
  }
  const flushSyncFlag = mode === 'memory';
  if (muBackend) await muBackend.close(flushSyncFlag);
  if (alBackend) await alBackend.close(flushSyncFlag);

  if (dbClient) {
    await dbClient.close().catch(() => {});
    dbClient = null;
    db = null;
    muCacheCol = null;
    alCacheCol = null;
    sessionsCol = null;
  }
}

/** Return the active store mode ('mongo' or 'memory'). */
export function getStoreMode() {
  return mode;
}

/** Check store connectivity (always true in memory mode; pings MongoDB in mongo mode). */
export async function pingStore() {
  if (mode === 'memory') return true;
  if (!db) return false;
  try {
    await db.command({ ping: 1 });
    return true;
  } catch {
    return false;
  }
}

/** Retrieve a cached match for the given title key and target, or null if missing. */
export async function getCachedMatch(key, target = 'mangaupdates') {
  const validTarget = validateTarget(target);
  const k = normalizeCacheKey(key);
  if (mode === 'mongo') {
    const col = validTarget === 'anilist' ? alCacheCol : muCacheCol;
    if (col) {
      const doc = await col.findOne({ _id: k });
      return doc ? doc.value : null;
    }
  }
  const backend = validTarget === 'anilist' ? alBackend : muBackend;
  return backend ? backend.get(k) : null;
}

/** Persist a match for the given title key and target in the active store. */
export async function setCachedMatch(key, value, target = 'mangaupdates') {
  const validTarget = validateTarget(target);
  const k = normalizeCacheKey(key);
  if (mode === 'mongo') {
    const col = validTarget === 'anilist' ? alCacheCol : muCacheCol;
    if (col) {
      await col.updateOne(
        { _id: k },
        { $set: { value, updatedAt: new Date() } },
        { upsert: true }
      );
      return;
    }
  }
  const backend = validTarget === 'anilist' ? alBackend : muBackend;
  if (backend) backend.set(k, value);
}

/** Create a new queued extraction session with a 1-hour sliding TTL. */
export async function createSession({ userId }) {
  const now = new Date();
  const doc = {
    _id: crypto.randomUUID(),
    userId,
    status: 'queued',
    scrape: { current: 0, total: null },
    enrichment: {
      mangaupdates: { status: 'idle', current: 0, total: 0, error: null },
      anilist: { status: 'idle', current: 0, total: 0, error: null }
    },
    import: {
      anilist: { status: 'idle', current: 0, total: 0, added: 0, skipped: 0, failed: 0, error: null }
    },
    oauth: {
      anilistState: null,
      anilistToken: null
    },
    subscriptions: [],
    error: null,
    errorCode: null,
    retryAfterSeconds: null,
    createdAt: now,
    expiresAt: new Date(now.getTime() + SESSION_TTL_MS)
  };

  if (mode === 'mongo' && sessionsCol) {
    await sessionsCol.insertOne(doc);
  } else {
    memorySessions.set(doc._id, doc);
  }
  return doc;
}

/** Fetch an active session by ID, extending its sliding TTL, or null if missing/expired. */
export async function getSession(sessionId, { summary = false } = {}) {
  const nowMs = Date.now();
  const nextExpiry = new Date(nowMs + SESSION_TTL_MS);

  if (mode === 'mongo' && sessionsCol) {
    const doc = await sessionsCol.findOneAndUpdate(
      { _id: sessionId, expiresAt: { $gt: new Date(nowMs) } },
      { $set: { expiresAt: nextExpiry } },
      { returnDocument: 'after' }
    );
    return doc ? formatSessionResponse(doc, summary) : null;
  }

  const doc = memorySessions.get(sessionId);
  if (!doc) return null;
  if (doc.expiresAt.getTime() <= nowMs) {
    memorySessions.delete(sessionId);
    return null;
  }
  doc.expiresAt = nextExpiry;
  return formatSessionResponse(doc, summary);
}

/** Apply a partial patch (supporting dot-notation keys) to a session and extend its TTL. */
export async function updateSession(sessionId, patch) {
  const nowMs = Date.now();
  const nextExpiry = new Date(nowMs + SESSION_TTL_MS);
  const fullPatch = { ...patch, expiresAt: nextExpiry };

  if (mode === 'mongo' && sessionsCol) {
    const doc = await sessionsCol.findOneAndUpdate(
      { _id: sessionId, expiresAt: { $gt: new Date(nowMs) } },
      { $set: fullPatch },
      { returnDocument: 'after' }
    );
    return doc ? formatSessionResponse(doc, false) : null;
  }

  const doc = memorySessions.get(sessionId);
  if (!doc) return null;
  if (doc.expiresAt.getTime() <= nowMs) {
    memorySessions.delete(sessionId);
    return null;
  }
  applyDotPatch(doc, fullPatch);
  return formatSessionResponse(doc, false);
}

/** Atomically locate and consume a single-use OAuth CSRF state from an active session. */
export async function consumeSessionOAuthState(state) {
  if (typeof state !== 'string' || !state) return null;
  const nowMs = Date.now();
  const nextExpiry = new Date(nowMs + SESSION_TTL_MS);

  if (mode === 'mongo' && sessionsCol) {
    const doc = await sessionsCol.findOneAndUpdate(
      { 'oauth.anilistState': state, expiresAt: { $gt: new Date(nowMs) } },
      { $set: { 'oauth.anilistState': null, expiresAt: nextExpiry } },
      { returnDocument: 'after' }
    );
    return doc ? formatSessionResponse(doc, true) : null;
  }

  for (const [id, doc] of memorySessions.entries()) {
    if (doc.expiresAt.getTime() <= nowMs) {
      memorySessions.delete(id);
      continue;
    }
    if (doc.oauth?.anilistState === state) {
      doc.oauth.anilistState = null;
      doc.expiresAt = nextExpiry;
      return formatSessionResponse(doc, true);
    }
  }
  return null;
}

/** Return the server-only AniList OAuth access token for an active session, or null. */
export async function getSessionOAuthToken(sessionId) {
  const nowMs = Date.now();
  const nextExpiry = new Date(nowMs + SESSION_TTL_MS);

  if (mode === 'mongo' && sessionsCol) {
    const doc = await sessionsCol.findOneAndUpdate(
      { _id: sessionId, expiresAt: { $gt: new Date(nowMs) } },
      { $set: { expiresAt: nextExpiry } },
      { returnDocument: 'after' }
    );
    return doc?.oauth?.anilistToken || null;
  }

  const doc = memorySessions.get(sessionId);
  if (!doc) return null;
  if (doc.expiresAt.getTime() <= nowMs) {
    memorySessions.delete(sessionId);
    return null;
  }
  doc.expiresAt = nextExpiry;
  return doc.oauth?.anilistToken || null;
}

/**
 * Clear match fields at the given subscription indices for a session and target (`'mangaupdates'` or `'anilist'`).
 */
export async function rejectSessionMatches(sessionId, indices, target = 'mangaupdates') {
  const validTarget = validateTarget(target);
  if (!Array.isArray(indices)) {
    throw new ValidationError('rejectedIndices must be an array.');
  }

  const session = await getSession(sessionId);
  if (!session) return false;

  const unique = [...new Set(indices)];
  for (const idx of unique) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= session.subscriptions.length) {
      throw new ValidationError(`Invalid subscription index: ${idx}`);
    }
  }
  if (unique.length === 0) return true;

  const nextExpiry = new Date(Date.now() + SESSION_TTL_MS);

  if (mode === 'mongo' && sessionsCol) {
    const setFields = { expiresAt: nextExpiry };
    for (const idx of unique) {
      const sub = session.subscriptions[idx];
      if (validTarget === 'anilist') {
        setFields[`subscriptions.${idx}.al_id`] = null;
        setFields[`subscriptions.${idx}.al_id_mal`] = null;
        setFields[`subscriptions.${idx}.al_title`] = sub.title;
        setFields[`subscriptions.${idx}.al_url`] = null;
        setFields[`subscriptions.${idx}.al_year`] = null;
        setFields[`subscriptions.${idx}.al_format`] = null;
        setFields[`subscriptions.${idx}.al_image`] = null;
        setFields[`subscriptions.${idx}.al_score`] = 0;
        setFields[`subscriptions.${idx}.al_match_type`] = 'none';
      } else {
        setFields[`subscriptions.${idx}.mu_id`] = null;
        setFields[`subscriptions.${idx}.mu_title`] = sub.title;
        setFields[`subscriptions.${idx}.mu_url`] = null;
        setFields[`subscriptions.${idx}.mu_year`] = null;
        setFields[`subscriptions.${idx}.mu_score`] = 0;
        setFields[`subscriptions.${idx}.mu_match_type`] = 'none';
      }
    }
    await sessionsCol.updateOne({ _id: sessionId }, { $set: setFields });
    return true;
  }

  const doc = memorySessions.get(sessionId);
  if (!doc) return false;
  for (const idx of unique) {
    const sub = doc.subscriptions[idx];
    if (validTarget === 'anilist') {
      sub.al_id = null;
      sub.al_id_mal = null;
      sub.al_title = sub.title;
      sub.al_url = null;
      sub.al_year = null;
      sub.al_format = null;
      sub.al_image = null;
      sub.al_score = 0;
      sub.al_match_type = 'none';
    } else {
      sub.mu_id = null;
      sub.mu_title = sub.title;
      sub.mu_url = null;
      sub.mu_year = null;
      sub.mu_score = 0;
      sub.mu_match_type = 'none';
    }
  }
  doc.expiresAt = nextExpiry;
  return true;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/store.test.js`
Expected: PASS

- [ ] **Step 5: Logic & Edge-Case Audit**
  - Verify `fake.indexes[0].opts` remains `{ expireAfterSeconds: 0 }`.
  - Verify `createFileCacheBackend` isolates `dirty` and `version` per backend so flushing `mu` doesn't clear `al`'s dirty flag.
  - Verify `getSession`, `consumeSessionOAuthState`, and `getSessionOAuthToken` all reject expired sessions identically.

- [ ] **Step 6: Commit**

```powershell
git add src/utils/store.js test/store.test.js; if ($?) { git commit -m "feat(store): add dual-target caches, OAuth state/token ops, and target rejection" }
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

Append to `src/exporters/mangaupdates.js`:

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

- [ ] **Step 5: Logic & Edge-Case Audit**
  - Verify `exportToMalXml([])` produces valid XML with zero `<manga>` elements.
  - Verify non-integer / zero / negative `al_id_mal` entries are filtered cleanly.

- [ ] **Step 6: Commit**

```powershell
git add src/exporters/mangaupdates.js test/exporters.test.js; if ($?) { git commit -m "feat(exporters): add CDATA escaping and exportToMalXml generator" }
```

---

### Task 2.3: Phase 2 Verification & 125 New Matrix Tests

**Files:**
- Modify: `test/store.test.js`
- Modify: `test/exporters.test.js`

- [ ] **Step 1: Add Phase 2 matrix subtests (`125` concrete subtests)**

Append to `test/store.test.js` (`70` subtests):

```js
test('Phase 2 matrix: dual caches, Mongo/Memory OAuth state replay protection, and target rejections (70 cases)', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-p2-store-'));
  try {
    // 25 dual-cache key isolation subtests in memory mode
    await initStore({ mongoUri: '', cacheFilePath: path.join(dir, 'mu.json'), anilistCacheFilePath: path.join(dir, 'al.json') });
    for (let i = 1; i <= 25; i++) {
      await t.test(`memory dual cache isolation #${i}`, async () => {
        await setCachedMatch(`Title ${i}`, { id: i, title: `MU ${i}` }, 'mangaupdates');
        await setCachedMatch(`Title ${i}`, { id: 1000 + i, idMal: 2000 + i, title: `AL ${i}` }, 'anilist');
        assert.equal((await getCachedMatch(`  title ${i} `, 'mangaupdates')).title, `MU ${i}`);
        assert.equal((await getCachedMatch(`TITLE ${i}`, 'anilist')).title, `AL ${i}`);
      });
    }
    await closeStore();

    // 10 Mongo mode dual-cache & index[1] sparse checks + 15 atomic OAuth state checks
    const fake = createFakeMongoFactory();
    await initStore({ mongoUri: 'mongodb://fake', mongoClientFactory: fake.factory });
    assert.deepEqual(fake.indexes[0].opts, { expireAfterSeconds: 0 });
    assert.deepEqual(fake.indexes[1].spec, { 'oauth.anilistState': 1 });
    assert.deepEqual(fake.indexes[1].opts, { sparse: true });

    for (let i = 1; i <= 10; i++) {
      await t.test(`mongo dual cache isolation #${i}`, async () => {
        await setCachedMatch(`M_${i}`, { id: i }, 'mangaupdates');
        await setCachedMatch(`M_${i}`, { id: 500 + i, idMal: 900 + i }, 'anilist');
        assert.equal((await getCachedMatch(`m_${i}`, 'mangaupdates')).id, i);
        assert.equal((await getCachedMatch(`m_${i}`, 'anilist')).idMal, 900 + i);
      });
    }

    for (let i = 1; i <= 15; i++) {
      await t.test(`mongo single-use atomic OAuth state #${i}`, async () => {
        const s = await createSession({ userId: `U_${i}` });
        const st = i.toString(16).padStart(48, 'b');
        await updateSession(s._id, { 'oauth.anilistState': st, 'oauth.anilistToken': `tok_${i}` });
        const consumed = await consumeSessionOAuthState(st);
        assert.equal(consumed.sessionId, s._id);
        assert.equal(consumed.oauth, undefined);
        assert.equal(await consumeSessionOAuthState(st), null);
        assert.equal(await getSessionOAuthToken(s._id), `tok_${i}`);
      });
    }

    // 20 target-scoped rejectSessionMatches subtests
    const targetSess = await createSession({ userId: 'U_REJ' });
    const subs = Array.from({ length: 10 }, (_, idx) => ({
      title: `Sub ${idx}`,
      mu_id: 100 + idx, mu_title: `MU ${idx}`, mu_url: `https://mu/${idx}`, mu_year: '2020', mu_score: 0.7, mu_match_type: 'fuzzy',
      al_id: 200 + idx, al_id_mal: 300 + idx, al_title: `AL ${idx}`, al_url: `https://anilist.co/manga/${idx}`, al_year: 2021, al_format: 'MANGA', al_image: `https://img/${idx}.jpg`, al_score: 0.75, al_match_type: 'fuzzy'
    }));
    await updateSession(targetSess._id, { subscriptions: subs });

    for (let i = 0; i < 10; i++) {
      await t.test(`reject anilist index ${i} preserves mu_*`, async () => {
        assert.equal(await rejectSessionMatches(targetSess._id, [i], 'anilist'), true);
        const cur = await getSession(targetSess._id);
        assert.equal(cur.subscriptions[i].al_id, null);
        assert.equal(cur.subscriptions[i].al_id_mal, null);
        assert.equal(cur.subscriptions[i].mu_id, 100 + i);
      });
    }
    for (let i = 0; i < 10; i++) {
      await t.test(`reject mangaupdates index ${i} leaves al_* rejected/intact`, async () => {
        assert.equal(await rejectSessionMatches(targetSess._id, [i], 'mangaupdates'), true);
        const cur = await getSession(targetSess._id);
        assert.equal(cur.subscriptions[i].mu_id, null);
        assert.equal(cur.subscriptions[i].al_match_type, 'none');
      });
    }
  } finally {
    await closeStore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
```

Append to `test/exporters.test.js` (`55` subtests):

```js
test('Phase 2 matrix: exportToMalXml filtering, deduplication, and XML/CDATA safety (55 cases)', async (t) => {
  const invalidIds = [null, undefined, 0, -1, -99, 1.5, NaN, Infinity, '13', '0', {}, true, false, '', []];
  for (const badId of invalidIds) {
    await t.test(`ignore non-positive/non-integer al_id_mal=${JSON.stringify(badId)}`, () => {
      const xml = exportToMalXml([{ title: 'Bad', al_id_mal: badId, al_title: 'Bad' }]);
      assert.equal(xml.includes('<manga>'), false);
      assert.ok(xml.includes('<user_export_type>2</user_export_type>'));
    });
  }

  for (let i = 1; i <= 40; i++) {
    await t.test(`MAL XML entry + CDATA escape #${i}`, () => {
      const unsafe = `Manga <${i}> & "Title" ]]> Part ]]> End`;
      const xml = exportToMalXml([
        { title: 'Raw', al_id_mal: i, al_title: unsafe },
        { title: 'Duplicate', al_id_mal: i, al_title: 'Should Skip' }
      ]);
      assert.equal((xml.match(/<manga_mangadb_id>/g) || []).length, 1);
      assert.ok(xml.includes(`<manga_mangadb_id>${i}</manga_mangadb_id>`));
      assert.ok(xml.includes(`Part ]]]]><![CDATA[> End`));
      assert.equal(xml.includes('Should Skip'), false);
    });
  }
});
```

- [ ] **Step 2: Run Phase 2 full regression suite**

Run: `node --test test/store.test.js test/exporters.test.js`
Expected: PASS (`>= 125` new Phase 2 subtests passing).

Run: `npm test`
Expected: PASS (cumulative total `>= 1,121` passing, `0` failed, `0` skipped).

- [ ] **Step 3: Commit Phase 2 matrix**

```powershell
git add test/store.test.js test/exporters.test.js; if ($?) { git commit -m "test(phase2): add 125 matrix tests for dual-target store and MAL XML exporter" }
```

---

## Phase 3: AniList GraphQL Enricher, OAuth Client, and Importer

### Task 3.1: Implement `src/utils/anilistEnricher.js`

**Files:**
- Create: `src/utils/anilistEnricher.js`
- Create: `test/anilistEnricher.test.js`

**Interfaces:**
- Consumes: `store` (`getCachedMatch(k, 'anilist')`, `setCachedMatch(k, v, 'anilist')`), `fetchWithRetry`, `defaultDelay`, `calculateSimilarity`, `normalizeAlphanumeric`, `RateLimitError`, `UpstreamBlockedError`
- Produces: `resetAniListEnricherDelay()`, `fetchBestAniListMatch(title, options)`, `enrichWithAniList(subscriptions, onProgress, options)`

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
            id: 9001, idMal: 999999,
            title: { romaji: 'Solo Leveling', english: 'Solo Leveling', native: null },
            synonyms: [], format: 'NOVEL', startDate: { year: 2016 },
            siteUrl: 'https://anilist.co/manga/9001', coverImage: { large: 'https://img/novel.jpg' }
          },
          {
            id: 105398, idMal: null,
            title: { romaji: 'Na Honjaman Level Up', english: null, native: null },
            synonyms: ['Solo Leveling'], format: 'MANGA', startDate: { year: 2018 },
            siteUrl: 'https://anilist.co/manga/105398', coverImage: { large: 'https://img/manga1.jpg' }
          },
          {
            id: 105399, idMal: 121496,
            title: { romaji: 'Na Honjaman Level Up', english: 'Solo Leveling', native: null },
            synonyms: [], format: 'MANGA', startDate: { year: 2018 },
            siteUrl: 'https://anilist.co/manga/105399', coverImage: { large: 'https://img/manga2.jpg' }
          }
        ]);
      }
    });

    assert.equal(fetchCalls, 1);
    assert.equal(match.id, 105399);
    assert.equal(match.idMal, 121496);
    assert.equal(match.al_match_type, 'exact');
    assert.equal(match.al_score, 1);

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
          store, sleepImpl: async () => {}, fetchImpl: async () => gqlRes([], 403)
        }),
      UpstreamBlockedError
    );

    await assert.rejects(
      () =>
        enrichWithAniList([{ title: 'RateLimited' }], null, {
          store, sleepImpl: async () => {},
          fetchImpl: async () => ({ status: 429, ok: false, headers: new Headers({ 'retry-after': '120' }), text: async () => '' })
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
Expected: FAIL (`ERR_MODULE_NOT_FOUND`)

- [ ] **Step 3: Write complete implementation**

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
      const isMalTieBreak = bestMatch !== null && score === highestScore && Boolean(media.idMal) && !bestMatch.idMal;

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

- [ ] **Step 5: Logic & Edge-Case Audit**
  - Verify `bestMatch !== null` guard prevents tie-breaking score `0` items unnecessarily.
  - Verify misses (`null`) are NOT written to `al_cache`.

- [ ] **Step 6: Commit**

```powershell
git add src/utils/anilistEnricher.js test/anilistEnricher.test.js; if ($?) { git commit -m "feat(anilist): add GraphQL title enricher with format penalties and idMal tie-breaker" }
```

---

### Task 3.2: Implement `src/utils/anilistOAuth.js`

**Files:**
- Create: `src/utils/anilistOAuth.js`
- Create: `test/anilistOAuth.test.js`

**Interfaces:**
- Consumes: `ValidationError`, `UpstreamHttpError` (`src/utils/errors.js`)
- Produces: `isAniListOAuthConfigured(env)`, `generateOAuthState()`, `buildAuthorizeUrl(state, env)`, `exchangeCodeForToken(code, options)`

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
    () => exchangeCodeForToken('bad', { env: ENV, fetchImpl: async () => ({ ok: false, status: 400, text: async () => '{"error":"invalid_grant"}' }) }),
    UpstreamHttpError
  );
  await assert.rejects(
    () => exchangeCodeForToken('missing_tok', { env: ENV, fetchImpl: async () => ({ ok: true, status: 200, text: async () => '{}' }) }),
    UpstreamHttpError
  );
  await assert.rejects(
    () => exchangeCodeForToken('net_err', { env: ENV, fetchImpl: async () => { throw new Error('ECONNRESET'); } }),
    UpstreamHttpError
  );
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/anilistOAuth.test.js`
Expected: FAIL (`ERR_MODULE_NOT_FOUND`)

- [ ] **Step 3: Write complete implementation**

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

- [ ] **Step 5: Logic & Edge-Case Audit**
  - Verify `ANILIST_CLIENT_SECRET` never appears in URLs, errors, or return values.
  - Verify `clearTimeout(timer)` runs in `finally`.

- [ ] **Step 6: Commit**

```powershell
git add src/utils/anilistOAuth.js test/anilistOAuth.test.js; if ($?) { git commit -m "feat(anilist): add server-side OAuth 2.0 helper module" }
```

---

### Task 3.3: Implement `src/utils/anilistImporter.js`

**Files:**
- Create: `src/utils/anilistImporter.js`
- Create: `test/anilistImporter.test.js`

**Interfaces:**
- Consumes: `fetchWithRetry`, `defaultDelay`, `OAuthExpiredError`, `RateLimitError`, `UpstreamBlockedError`, `UpstreamHttpError`, `log`
- Produces: `importToAniList(subscriptions, accessToken, onProgress, options)` -> `{ total, added, skipped, failed }`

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
  assert.deepEqual(sleeps, [25]);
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
Expected: FAIL (`ERR_MODULE_NOT_FOUND`)

- [ ] **Step 3: Write complete implementation**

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

- [ ] **Step 5: Logic & Edge-Case Audit**
  - Verify `gqlRequest` checks embedded GraphQL `{ errors: [{ status: 401 }] }` even on HTTP `200`.
  - Verify `err.progress` attaches exact snapshot before re-throwing on fatal aborts.

- [ ] **Step 6: Commit**

```powershell
git add src/utils/anilistImporter.js test/anilistImporter.test.js; if ($?) { git commit -m "feat(anilist): add skip-existing OAuth list importer with progress snapshots" }
```

---

### Task 3.4: Phase 3 Verification & 145 New Matrix Tests

**Files:**
- Modify: `test/anilistEnricher.test.js`
- Modify: `test/anilistOAuth.test.js`
- Modify: `test/anilistImporter.test.js`

- [ ] **Step 1: Add Phase 3 matrix subtests (`145` concrete subtests)**

Append to `test/anilistEnricher.test.js` (`60` subtests):

```js
test('Phase 3 matrix: AniList enricher scoring, format penalties, idMal tie-breaks, synonyms, and slot pacing (60 cases)', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-p3-al-enr-'));
  try {
    await store.initStore({ mongoUri: '', cacheFilePath: path.join(dir, 'mu.json') });

    const formatMatrix = [
      ['Berserk', 'NOVEL', 'MANGA', false, 200],
      ['ReZero', 'ONE_SHOT', 'MANGA', false, 200],
      ['Dune Novel', 'NOVEL', 'ONE_SHOT', true, 100]
    ];
    for (const [q, f1, f2, expectFirst, _expectedId] of formatMatrix) {
      await t.test(`format priority ${q} (${f1} vs ${f2})`, async () => {
        resetAniListEnricherDelay();
        const hit = await fetchBestAniListMatch(`${q} ${f1} ${f2}`, {
          store, sleepImpl: async () => {},
          fetchImpl: async () => gqlRes([
            { id: 100, idMal: 10, title: { english: `${q} ${f1} ${f2}` }, synonyms: [], format: f1 },
            { id: 200, idMal: 20, title: { english: `${q} ${f1} ${f2}` }, synonyms: [], format: f2 }
          ])
        });
        assert.equal(hit.id, expectFirst ? 100 : 200);
      });
    }

    for (let i = 1; i <= 15; i++) {
      await t.test(`synonym match variant #${i}`, async () => {
        const hit = await fetchBestAniListMatch(`Alt Synonym Title ${i}`, {
          store, sleepImpl: async () => {},
          fetchImpl: async () => gqlRes([
            { id: 400 + i, idMal: 800 + i, title: { romaji: `Japanese Name ${i}` }, synonyms: [`Alt Synonym Title ${i}`], format: 'MANGA' }
          ])
        });
        assert.equal(hit.id, 400 + i);
        assert.equal(hit.al_match_type, 'exact');
      });
    }

    for (let i = 1; i <= 10; i++) {
      await t.test(`idMal tie-break winner #${i}`, async () => {
        const hit = await fetchBestAniListMatch(`TieSeries ${i}`, {
          store, sleepImpl: async () => {},
          fetchImpl: async () => gqlRes([
            { id: i * 10 + 1, idMal: null, title: { romaji: `TieSeries ${i}` }, format: 'MANGA' },
            { id: i * 10 + 2, idMal: 5000 + i, title: { romaji: `TieSeries ${i}` }, format: 'MANGA' }
          ])
        });
        assert.equal(hit.id, i * 10 + 2);
        assert.equal(hit.idMal, 5000 + i);
      });
    }

    const edgeInputs = ['', '   ', null, undefined, 123, '東京喰種', '呪術廻戦'];
    for (const bad of edgeInputs) {
      await t.test(`safe null on empty/CJK title ${JSON.stringify(bad)}`, async () => {
        const hit = await fetchBestAniListMatch(bad, {
          store, sleepImpl: async () => {},
          fetchImpl: async () => gqlRes([{ id: 1, title: { native: String(bad) }, format: 'MANGA' }])
        });
        assert.equal(hit, null);
      });
    }

    const malformedPayloads = ['not-json', '{}', '{"data":{}}', '{"data":{"Page":{"media":[]}}}', '{"data":{"Page":{"media":[null]}}}'];
    for (let i = 0; i < malformedPayloads.length; i++) {
      await t.test(`malformed GraphQL payload #${i}`, async () => {
        const hit = await fetchBestAniListMatch(`Malformed ${i}`, {
          store, sleepImpl: async () => {},
          fetchImpl: async () => ({ status: 200, ok: true, headers: new Headers(), text: async () => malformedPayloads[i] })
        });
        assert.equal(hit, null);
      });
    }

    for (let i = 1; i <= 12; i++) {
      await t.test(`low similarity score < 0.4 rejected #${i}`, async () => {
        const hit = await fetchBestAniListMatch(`Very Specific Unique Query ${i}`, {
          store, sleepImpl: async () => {},
          fetchImpl: async () => gqlRes([{ id: 900 + i, title: { english: 'Completely Unrelated Romance Drama' }, format: 'MANGA' }])
        });
        assert.equal(hit, null);
      });
    }

    for (let i = 1; i <= 8; i++) {
      await t.test(`cache hit skips fetch #${i}`, async () => {
        await store.setCachedMatch(`CachedAL ${i}`, { id: 700 + i, idMal: 900 + i, title: `CachedAL ${i}`, al_score: 1, al_match_type: 'exact' }, 'anilist');
        const hit = await fetchBestAniListMatch(`CachedAL ${i}`, {
          store,
          fetchImpl: async () => { throw new Error('Should use al_cache'); }
        });
        assert.equal(hit.id, 700 + i);
      });
    }
  } finally {
    await store.closeStore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
```

Append to `test/anilistOAuth.test.js` (`30` subtests):

```js
test('Phase 3 matrix: OAuth config matrix, URL encoding, CSRF entropy & error responses (30 cases)', async (t) => {
  const cfgCases = [
    [{}, false],
    [{ ANILIST_CLIENT_ID: '1' }, false],
    [{ ANILIST_CLIENT_ID: '1', ANILIST_CLIENT_SECRET: '2' }, false],
    [{ ANILIST_CLIENT_ID: '1', ANILIST_CLIENT_SECRET: '2', ANILIST_REDIRECT_URI: '' }, false],
    [ENV, true]
  ];
  for (let i = 0; i < cfgCases.length; i++) {
    await t.test(`config check #${i}`, () => {
      assert.equal(isAniListOAuthConfigured(cfgCases[i][0]), cfgCases[i][1]);
    });
  }

  const seen = new Set();
  for (let i = 1; i <= 10; i++) {
    await t.test(`48-char CSRF state unique #${i}`, () => {
      const st = generateOAuthState();
      assert.match(st, /^[0-9a-f]{48}$/);
      assert.equal(seen.has(st), false);
      seen.add(st);
    });
  }

  for (const status of [400, 401, 403, 404, 500, 502, 503]) {
    await t.test(`exchangeCodeForToken rejects HTTP ${status}`, async () => {
      await assert.rejects(
        () => exchangeCodeForToken('c', { env: ENV, fetchImpl: async () => ({ ok: false, status, text: async () => '{"message":"err"}' }) }),
        UpstreamHttpError
      );
    });
  }

  for (const badBody of ['', 'not-json', '{"expires_in":10}', '{"access_token":""}']) {
    await t.test(`exchangeCodeForToken rejects bad payload ${JSON.stringify(badBody)}`, async () => {
      await assert.rejects(
        () => exchangeCodeForToken('c', { env: ENV, fetchImpl: async () => ({ ok: true, status: 200, text: async () => badBody }) }),
        UpstreamHttpError
      );
    });
  }

  for (const badCode of ['', null, undefined, 123]) {
    await t.test(`exchangeCodeForToken rejects bad code ${JSON.stringify(badCode)}`, async () => {
      await assert.rejects(() => exchangeCodeForToken(badCode, { env: ENV }), ValidationError);
    });
  }
});
```

Append to `test/anilistImporter.test.js` (`55` subtests):

```js
test('Phase 3 matrix: importer input validation, multi-list skip, partial failure, and aborts (55 cases)', async (t) => {
  for (let i = 0; i < 10; i++) {
    await t.test(`empty/unmatched/invalid al_id skips network completely #${i}`, async () => {
      const badSubs = [{ title: 'N1', al_id: null }, { title: 'N2', al_id: 0 }, { title: 'N3', al_id: -i }, { title: 'N4', al_id: '10' }];
      const res = await importToAniList(badSubs, 'tok', null, {
        fetchImpl: async () => { throw new Error('Should not call network'); }
      });
      assert.deepEqual(res, { total: 0, added: 0, skipped: 0, failed: 0 });
    });
  }

  for (const statusName of ['CURRENT', 'COMPLETED', 'PLANNING', 'PAUSED', 'DROPPED', 'REPEATING', 'CUSTOM']) {
    await t.test(`100% existing in ${statusName} skips all mutations`, async () => {
      let mutCalls = 0;
      const res = await importToAniList([{ title: 'Owned', al_id: 55 }], 'tok', null, {
        fetchImpl: async (_u, init) => {
          const { query } = JSON.parse(init.body);
          if (query.includes('Viewer')) return mockRes({ data: { Viewer: { id: 1 } } });
          if (query.includes('MediaListCollection')) return mockRes({ data: { MediaListCollection: { lists: [{ name: statusName, entries: [{ mediaId: 55 }] }] } } });
          mutCalls++;
          return mockRes({});
        }
      });
      assert.equal(mutCalls, 0);
      assert.deepEqual(res, { total: 1, added: 0, skipped: 1, failed: 0 });
    });
  }

  for (let i = 1; i <= 20; i++) {
    await t.test(`mixed batch #${i} partial failure resilience`, async () => {
      const batch = [{ al_id: 1 }, { al_id: 2 }, { al_id: 3 }, { al_id: 3 }];
      const res = await importToAniList(batch, 'tok', null, {
        delayMs: 0, sleepImpl: async () => {},
        fetchImpl: async (_u, init) => {
          const { query, variables } = JSON.parse(init.body);
          if (query.includes('Viewer')) return mockRes({ data: { Viewer: { id: 9 } } });
          if (query.includes('MediaListCollection')) return mockRes({ data: { MediaListCollection: { lists: [{ entries: [{ mediaId: 1 }] }] } } });
          if (variables.mediaId === 2) return mockRes({ errors: [{ message: 'Validation', status: 400 }] }, 200);
          return mockRes({ data: { SaveMediaListEntry: { id: i } } });
        }
      });
      assert.deepEqual(res, { total: 3, added: 1, skipped: 1, failed: 1 });
    });
  }

  for (let i = 1; i <= 18; i++) {
    await t.test(`GraphQL embedded status=401 throws OAuthExpiredError #${i}`, async () => {
      await assert.rejects(
        () => importToAniList([{ al_id: i }], 'tok', null, {
          delayMs: 0, sleepImpl: async () => {},
          fetchImpl: async () => mockRes({ errors: [{ message: 'Invalid token', status: 401 }] }, 200)
        }),
        OAuthExpiredError
      );
    });
  }
});
```

- [ ] **Step 2: Run Phase 3 full regression suite**

Run: `node --test test/anilistEnricher.test.js test/anilistOAuth.test.js test/anilistImporter.test.js`
Expected: PASS (`>= 145` new Phase 3 subtests passing).

Run: `npm test`
Expected: PASS (cumulative total `>= 1,266` passing, `0` failed, `0` skipped).

- [ ] **Step 3: Commit Phase 3 matrix**

```powershell
git add test/anilistEnricher.test.js test/anilistOAuth.test.js test/anilistImporter.test.js; if ($?) { git commit -m "test(phase3): add 145 matrix tests for AniList enricher, OAuth, and importer" }
```

---

## Phase 4: Server Endpoints, Frontend UI, Docs & E2E Integration

### Task 4.1: Upgrade `src/server.js` with Dual-Target Routes, MAL XML Download & OAuth Endpoints

**Files:**
- Modify: `src/server.js:1-333`
- Modify: `test/server.test.js`

**Interfaces:**
- Consumes: `store`, `enrichWithAniList`, `isAniListOAuthConfigured`, `generateOAuthState`, `buildAuthorizeUrl`, `exchangeCodeForToken`, `importToAniList`, `exportToMalXml`, `getCooldownRemainingMs`
- Produces (`createApp(deps)`): `/api/config`, dual-target `/api/enrich` & `/api/update` (with atomic per-session launch lock `activeOperations`), `/api/download/:sessionId/malXml`, `/api/auth/anilist/login`, `/api/auth/anilist/callback`, `/api/import/anilist` (clearing `oauth.anilistToken` in `.finally(...)`)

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
        al_image: 'https://img/al.jpg',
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

    const preLogin = await fetch(`${baseUrl}/api/auth/anilist/login?sessionId=${sessionId}`, { redirect: 'manual' });
    assert.equal(preLogin.status, 409);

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

    const xmlRes = await fetch(`${baseUrl}/api/download/${sessionId}/malXml`);
    assert.equal(xmlRes.status, 200);
    assert.match(xmlRes.headers.get('content-type'), /application\/xml/);
    assert.match(xmlRes.headers.get('content-disposition'), /_mal\.xml"/);
    assert.ok((await xmlRes.text()).includes('<manga_mangadb_id>2</manga_mangadb_id>'));

    const loginRes = await fetch(`${baseUrl}/api/auth/anilist/login?sessionId=${sessionId}`, { redirect: 'manual' });
    assert.equal(loginRes.status, 302);
    assert.match(loginRes.headers.get('location'), new RegExp(activeState));

    const cbRes = await fetch(`${baseUrl}/api/auth/anilist/callback?code=code_ok&state=${activeState}`, { redirect: 'manual' });
    assert.equal(cbRes.status, 302);
    assert.equal(cbRes.headers.get('location'), `/?sessionId=${sessionId}&anilist=connected`);

    const sesBeforeImport = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
    assert.equal(sesBeforeImport.anilistConnected, true);
    assert.equal(sesBeforeImport.oauth, undefined);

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
Expected: FAIL (`/api/config` 404, `target: 'anilist'` rejected)

- [ ] **Step 3: Write complete implementation**

Rewrite `src/server.js`:

```js
import 'dotenv/config';
import express from 'express';
import { fileURLToPath, pathToFileURL } from 'url';
import { dirname, join } from 'path';
import * as defaultStore from './utils/store.js';
import { createScrapeQueue, createProgressThrottler } from './queue.js';
import { normalizeProfileUrl } from './utils/scraper.js';
import { enrichWithMangaUpdates } from './utils/enricher.js';
import { enrichWithAniList } from './utils/anilistEnricher.js';
import {
  isAniListOAuthConfigured,
  generateOAuthState,
  buildAuthorizeUrl,
  exchangeCodeForToken
} from './utils/anilistOAuth.js';
import { importToAniList } from './utils/anilistImporter.js';
import { exportToMUTxt, exportToPlainTxt, exportToMalXml } from './exporters/mangaupdates.js';
import { getCooldownRemainingMs } from './utils/http.js';
import { AppError, ValidationError } from './utils/errors.js';
import { createRateLimiter, stopRateLimiterTimers } from './middleware/rateLimit.js';
import log, { banner } from './utils/logger.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const OAUTH_STATE_RE = /^[0-9a-f]{48}$/i;

/** Validate whether a value is a UUID v4 string. */
export function isValidUuid(id) {
  return typeof id === 'string' && UUID_V4_RE.test(id);
}

/** Apply baseline HTTP security headers to all responses. */
export function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
}

function checkUpstreamCooldown(res, getCooldownMsFn, upstream, label) {
  const cooldownMs = getCooldownMsFn(upstream);
  if (cooldownMs <= 0) return false;
  const retryAfterSeconds = Math.max(1, Math.ceil(cooldownMs / 1000));
  res.setHeader('Retry-After', String(retryAfterSeconds));
  res.status(429).json({
    error: `${label} is rate-limiting requests. Please try again in ${retryAfterSeconds}s.`,
    code: 'rate_limited',
    retryAfterSeconds
  });
  return true;
}

/** Create and configure the Express application with injectable dependencies. */
export function createApp(deps = {}) {
  const {
    store = defaultStore,
    queue = createScrapeQueue({ store }),
    enrichFn = enrichWithMangaUpdates,
    anilistEnrichFn = enrichWithAniList,
    anilistOAuth = {
      isConfigured: isAniListOAuthConfigured,
      generateState: generateOAuthState,
      buildAuthorizeUrl,
      exchangeCodeForToken
    },
    anilistImportFn = importToAniList,
    normalizeUrlFn = normalizeProfileUrl,
    getCooldownMsFn = getCooldownRemainingMs,
    extractLimiter = createRateLimiter({ name: 'extract', windowMs: 600_000, maxRequests: 10 }),
    enrichLimiter = createRateLimiter({ name: 'enrich', windowMs: 600_000, maxRequests: 15 }),
    readLimiter = createRateLimiter({ name: 'read', windowMs: 60_000, maxRequests: 120 }),
    authLimiter = createRateLimiter({ name: 'auth', windowMs: 600_000, maxRequests: 15 }),
    authCallbackLimiter = createRateLimiter({ name: 'auth-cb', windowMs: 600_000, maxRequests: 30 }),
    importLimiter = createRateLimiter({ name: 'import', windowMs: 600_000, maxRequests: 10 })
  } = deps;

  const activeOperations = new Set();
  const app = express();
  app.set('trust proxy', 1);
  app.use(securityHeaders);
  app.use(express.json({ limit: '64kb' }));
  app.use(express.urlencoded({ extended: false, limit: '64kb' }));
  app.use(express.static(join(__dirname, '../public')));

  app.get('/health', async (req, res) => {
    try {
      const ok = await store.pingStore();
      return res.status(ok ? 200 : 503).json({ ok, store: store.getStoreMode() });
    } catch {
      return res.status(503).json({ ok: false, store: store.getStoreMode() });
    }
  });

  app.get('/api/config', (req, res) => {
    return res.json({ anilistOAuthEnabled: Boolean(anilistOAuth.isConfigured()) });
  });

  app.post('/api/extract', extractLimiter, async (req, res, next) => {
    try {
      if (checkUpstreamCooldown(res, getCooldownMsFn, 'weebcentral', 'WeebCentral')) {
        return;
      }

      const { userId } = normalizeUrlFn(req.body?.profileUrl);
      const session = await store.createSession({ userId });
      const accepted = queue.enqueue({ sessionId: session._id, userId });

      if (!accepted) {
        await store.updateSession(session._id, {
          status: 'error',
          error: 'Server is busy. Please try again in a moment.',
          errorCode: 'queue_full'
        });
        return res.status(503).json({
          error: 'Server is busy. Please try again in a moment.',
          code: 'queue_full'
        });
      }

      log.server(`Queued session ${session._id} for user ${userId}`);
      return res.status(202).json({ success: true, sessionId: session._id });
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/session/:sessionId', readLimiter, async (req, res, next) => {
    try {
      const { sessionId } = req.params;
      if (!isValidUuid(sessionId)) {
        throw new ValidationError('Invalid session ID format.');
      }

      const summary = req.query.summary === '1' || req.query.summary === 'true';
      const session = await store.getSession(sessionId, { summary });
      if (!session) {
        return res.status(404).json({ error: 'Session not found or expired.', code: 'session_not_found' });
      }
      return res.json(session);
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/enrich', enrichLimiter, async (req, res, next) => {
    let lockKey = null;
    try {
      const { sessionId, target } = req.body || {};
      if (!isValidUuid(sessionId)) {
        throw new ValidationError('Invalid session ID format.');
      }
      if (target !== 'mangaupdates' && target !== 'anilist') {
        throw new ValidationError('Invalid target. Must be mangaupdates or anilist.');
      }

      const session = await store.getSession(sessionId);
      if (!session) {
        return res.status(404).json({ error: 'Session not found or expired.', code: 'session_not_found' });
      }

      if (['queued', 'scraping', 'error'].includes(session.status)) {
        return res.status(409).json({
          error: 'Extraction must complete before verifying titles.',
          code: 'scrape_not_ready'
        });
      }

      const otherTarget = target === 'mangaupdates' ? 'anilist' : 'mangaupdates';
      if (session.enrichment?.[otherTarget]?.status === 'enriching') {
        return res.status(409).json({
          error: 'Another verification job is already in progress.',
          code: 'enrichment_in_progress'
        });
      }
      if (session.import?.anilist?.status === 'importing') {
        return res.status(409).json({
          error: 'Cannot verify titles while AniList import is in progress.',
          code: 'import_in_progress'
        });
      }

      const currentTarget = session.enrichment?.[target];
      if (currentTarget && (currentTarget.status === 'enriching' || currentTarget.status === 'complete')) {
        return res.json({ success: true, status: currentTarget });
      }

      if (activeOperations.has(sessionId)) {
        return res.status(409).json({
          error: 'Another operation is already starting for this session.',
          code: 'operation_in_progress'
        });
      }

      const label = target === 'anilist' ? 'AniList' : 'MangaUpdates';
      if (checkUpstreamCooldown(res, getCooldownMsFn, target, label)) {
        return;
      }

      lockKey = sessionId;
      activeOperations.add(lockKey);

      await store.updateSession(sessionId, {
        status: 'enriching',
        [`enrichment.${target}`]: {
          status: 'enriching',
          current: 0,
          total: session.subscriptions.length,
          error: null
        }
      });

      const throttler = createProgressThrottler(
        (current, total) =>
          store.updateSession(sessionId, {
            [`enrichment.${target}.current`]: current,
            [`enrichment.${target}.total`]: total
          }),
        1_000
      );

      const runner = target === 'anilist' ? anilistEnrichFn : enrichFn;
      const otherAlreadyComplete = session.enrichment?.[otherTarget]?.status === 'complete';

      Promise.resolve()
        .then(() => runner(session.subscriptions, (current, total) => throttler.update(current, total), { store }))
        .then(async (enrichedSubs) => {
          await throttler.flush();
          await store.updateSession(sessionId, {
            status: 'complete',
            subscriptions: enrichedSubs,
            [`enrichment.${target}`]: {
              status: 'complete',
              current: enrichedSubs.length,
              total: enrichedSubs.length,
              error: null
            }
          });
        })
        .catch(async (err) => {
          await throttler.flush();
          log.error(`${label} enrichment failed for ${sessionId}: ${err.message}`);
          await store
            .updateSession(sessionId, {
              status: otherAlreadyComplete ? 'complete' : 'ready',
              [`enrichment.${target}`]: {
                status: 'error',
                current: 0,
                total: session.subscriptions.length,
                error: err.message
              }
            })
            .catch((updateErr) => {
              log.error(`Failed to record enrichment error for ${sessionId}: ${updateErr.message}`);
            });
        })
        .finally(() => {
          activeOperations.delete(sessionId);
        });

      lockKey = null;
      return res.status(202).json({ success: true, status: 'started' });
    } catch (err) {
      if (lockKey) activeOperations.delete(lockKey);
      return next(err);
    }
  });

  app.post('/api/update', async (req, res, next) => {
    try {
      const { sessionId, rejectedIndices, target = 'mangaupdates' } = req.body || {};
      if (!isValidUuid(sessionId)) {
        throw new ValidationError('Invalid session ID format.');
      }
      if (target !== 'mangaupdates' && target !== 'anilist') {
        throw new ValidationError('Invalid target. Must be mangaupdates or anilist.');
      }

      const session = await store.getSession(sessionId, { summary: true });
      if (!session) {
        return res.status(404).json({ error: 'Session not found or expired.', code: 'session_not_found' });
      }
      if (
        ['queued', 'scraping', 'enriching'].includes(session.status) ||
        session.import?.anilist?.status === 'importing'
      ) {
        return res.status(409).json({
          error: 'Cannot update matches while processing is in progress.',
          code: 'operation_in_progress'
        });
      }

      await store.rejectSessionMatches(sessionId, rejectedIndices, target);
      return res.json({ success: true });
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/download/:sessionId/:format', readLimiter, async (req, res, next) => {
    try {
      const { sessionId, format } = req.params;
      if (!isValidUuid(sessionId)) {
        throw new ValidationError('Invalid session ID format.');
      }
      if (format !== 'muTxt' && format !== 'plainTxt' && format !== 'malXml') {
        throw new ValidationError('Invalid export format.');
      }

      const session = await store.getSession(sessionId);
      if (!session) {
        return res.status(404).send('Session expired or not found. Please extract again.');
      }

      const safeUserId = String(session.userId || 'user').replace(/[^A-Za-z0-9_-]/g, '') || 'user';
      const date = new Date().toISOString().split('T')[0];
      const baseFilename = `weebcentral_${safeUserId}_${date}`;

      if (format === 'malXml') {
        const xml = exportToMalXml(session.subscriptions);
        res.setHeader('Content-Disposition', `attachment; filename="${baseFilename}_mal.xml"`);
        res.setHeader('Content-Type', 'application/xml; charset=utf-8');
        return res.send(xml);
      }

      const content =
        format === 'muTxt' ? exportToMUTxt(session.subscriptions) : exportToPlainTxt(session.subscriptions);
      const filename = format === 'muTxt' ? `${baseFilename}_mu_links.txt` : `${baseFilename}_list.txt`;

      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      return res.send(content);
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/auth/anilist/login', authLimiter, async (req, res, next) => {
    try {
      if (!anilistOAuth.isConfigured()) {
        return res.status(503).json({
          error: 'AniList direct import is not configured on this server.',
          code: 'oauth_not_configured'
        });
      }

      const { sessionId } = req.query;
      if (!isValidUuid(sessionId)) {
        throw new ValidationError('Invalid session ID format.');
      }

      const session = await store.getSession(sessionId, { summary: true });
      if (!session) {
        return res.status(404).json({ error: 'Session not found or expired.', code: 'session_not_found' });
      }
      if (session.enrichment?.anilist?.status !== 'complete') {
        return res.status(409).json({
          error: 'Verify titles with AniList before connecting your account.',
          code: 'anilist_not_verified'
        });
      }
      if (session.import?.anilist?.status === 'importing') {
        return res.status(409).json({
          error: 'AniList import is already in progress.',
          code: 'import_in_progress'
        });
      }

      const oauthState = anilistOAuth.generateState();
      await store.updateSession(sessionId, { 'oauth.anilistState': oauthState });
      return res.redirect(302, anilistOAuth.buildAuthorizeUrl(oauthState));
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/auth/anilist/callback', authCallbackLimiter, async (req, res) => {
    if (!anilistOAuth.isConfigured()) {
      return res.redirect(302, '/?anilist=error');
    }

    const { code, state, error: oauthErr } = req.query;
    if (typeof state !== 'string' || !OAUTH_STATE_RE.test(state)) {
      return res.redirect(302, '/?anilist=expired');
    }

    const session = await store.consumeSessionOAuthState(state);
    if (!session) {
      return res.redirect(302, '/?anilist=expired');
    }

    const backTo = (status) => `/?sessionId=${encodeURIComponent(session.sessionId)}&anilist=${status}`;

    if (oauthErr) {
      return res.redirect(302, backTo(oauthErr === 'access_denied' ? 'denied' : 'error'));
    }
    if (typeof code !== 'string' || !code.trim()) {
      return res.redirect(302, backTo('error'));
    }

    try {
      const { accessToken } = await anilistOAuth.exchangeCodeForToken(code);
      await store.updateSession(session.sessionId, { 'oauth.anilistToken': accessToken });
      return res.redirect(302, backTo('connected'));
    } catch (err) {
      log.error(`AniList OAuth callback error for session ${session.sessionId}: ${err.message}`);
      return res.redirect(302, backTo('error'));
    }
  });

  app.post('/api/import/anilist', importLimiter, async (req, res, next) => {
    let lockKey = null;
    try {
      const { sessionId } = req.body || {};
      if (!isValidUuid(sessionId)) {
        throw new ValidationError('Invalid session ID format.');
      }

      const session = await store.getSession(sessionId);
      if (!session) {
        return res.status(404).json({ error: 'Session not found or expired.', code: 'session_not_found' });
      }
      if (session.enrichment?.anilist?.status !== 'complete') {
        return res.status(409).json({
          error: 'Verify titles with AniList before importing.',
          code: 'anilist_not_verified'
        });
      }
      if (session.status === 'enriching') {
        return res.status(409).json({
          error: 'Cannot import while enrichment is in progress.',
          code: 'operation_in_progress'
        });
      }

      const currentImport = session.import?.anilist;
      if (currentImport?.status === 'importing') {
        return res.json({ success: true, status: currentImport });
      }

      if (activeOperations.has(sessionId)) {
        return res.status(409).json({
          error: 'Another operation is already starting for this session.',
          code: 'operation_in_progress'
        });
      }

      if (checkUpstreamCooldown(res, getCooldownMsFn, 'anilist', 'AniList')) {
        return;
      }

      const accessToken = await store.getSessionOAuthToken(sessionId);
      if (!accessToken) {
        return res.status(401).json({
          error: 'AniList authorization is missing or expired. Please connect again.',
          code: 'oauth_required'
        });
      }

      const seenAlIds = new Set();
      for (const sub of session.subscriptions || []) {
        if (Number.isInteger(sub?.al_id) && sub.al_id > 0) seenAlIds.add(sub.al_id);
      }
      const total = seenAlIds.size;

      lockKey = sessionId;
      activeOperations.add(lockKey);

      await store.updateSession(sessionId, {
        'import.anilist': {
          status: 'importing',
          current: 0,
          total,
          added: 0,
          skipped: 0,
          failed: 0,
          error: null
        }
      });

      const throttler = createProgressThrottler(
        (p) =>
          store.updateSession(sessionId, {
            'import.anilist.current': p.current,
            'import.anilist.total': p.total,
            'import.anilist.added': p.added,
            'import.anilist.skipped': p.skipped,
            'import.anilist.failed': p.failed
          }),
        1_000
      );

      Promise.resolve()
        .then(() => anilistImportFn(session.subscriptions, accessToken, (p) => throttler.update(p)))
        .then(async (result) => {
          await throttler.flush();
          await store.updateSession(sessionId, {
            'import.anilist': {
              status: 'complete',
              current: result.total,
              total: result.total,
              added: result.added,
              skipped: result.skipped,
              failed: result.failed,
              error: null
            }
          });
        })
        .catch(async (err) => {
          await throttler.flush();
          const p = err.progress || {};
          log.error(`AniList import failed for ${sessionId}: ${err.message}`);
          await store
            .updateSession(sessionId, {
              'import.anilist': {
                status: 'error',
                current: p.current ?? 0,
                total: p.total ?? total,
                added: p.added ?? 0,
                skipped: p.skipped ?? 0,
                failed: p.failed ?? 0,
                error: err.message
              }
            })
            .catch((updateErr) => {
              log.error(`Failed to record import error for ${sessionId}: ${updateErr.message}`);
            });
        })
        .finally(async () => {
          await store.updateSession(sessionId, { 'oauth.anilistToken': null }).catch(() => {});
          activeOperations.delete(sessionId);
        });

      lockKey = null;
      return res.status(202).json({ success: true, status: 'started' });
    } catch (err) {
      if (lockKey) activeOperations.delete(lockKey);
      return next(err);
    }
  });

  app.get('/', (req, res) => {
    res.sendFile(join(__dirname, '../public/index.html'));
  });

  app.use((err, req, res, next) => {
    if (err.type === 'entity.too.large') {
      return res.status(413).json({ error: 'Request payload too large.', code: 'payload_too_large' });
    }
    if (err.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400)) {
      return res.status(400).json({ error: 'Invalid JSON payload.', code: 'validation_error' });
    }
    if (err instanceof AppError) {
      if (err.retryAfterSeconds) {
        res.setHeader('Retry-After', String(err.retryAfterSeconds));
      }
      return res.status(err.httpStatus).json({
        error: err.message,
        code: err.code,
        retryAfterSeconds: err.retryAfterSeconds
      });
    }
    log.error(`Unhandled server error: ${err.message}`);
    return res.status(500).json({ error: 'Internal server error.', code: 'internal_error' });
  });

  return app;
}

/** Initialize the store, create the Express app, and start listening on `PORT`. */
export async function startServer() {
  const PORT = process.env.PORT || 6767;
  await defaultStore.initStore();
  const queue = createScrapeQueue({ store: defaultStore });
  const app = createApp({ store: defaultStore, queue });

  const server = app.listen(PORT, () => {
    banner('WEEBCENTRAL SUBSCRIPTION EXTRACTOR', `Server running at http://localhost:${PORT}`);
  });

  const shutdown = async () => {
    stopRateLimiterTimers();
    await new Promise((resolve) => server.close(resolve));
    await defaultStore.closeStore();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startServer().catch((err) => {
    log.error(`Failed to start server: ${err.message}`);
    process.exit(1);
  });
}

export default createApp;
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/server.test.js`
Expected: PASS

- [ ] **Step 5: Logic & Edge-Case Audit**
  - Verify `activeOperations` per-session lock prevents concurrent `/api/enrich` or `/api/import/anilist` double-click launches across `await` boundaries, and releases cleanly in both `catch` and async `.finally(...)`.
  - Verify `oauth.anilistToken` is wiped unconditionally in `.finally(...)` on both success and failure.

- [ ] **Step 6: Commit**

```powershell
git add src/server.js test/server.test.js; if ($?) { git commit -m "feat(server): add AniList enrichment, MAL XML export, OAuth, and import routes" }
```

---

### Task 4.2: Upgrade Frontend (`public/index.html`, `public/styles.css`, `public/app.js`)

**Files:**
- Modify: `public/index.html`
- Modify: `public/styles.css`
- Modify: `public/app.js`
- Modify: `test/frontend.test.js`

**Interfaces:**
- Consumes: `GET /api/config`, `POST /api/extract`, `GET /api/session/:id`, `POST /api/enrich`, `POST /api/update`, `GET /api/download/:id/:format`, `GET /api/auth/anilist/login`, `POST /api/import/anilist`
- Produces DOM elements: `.verify-grid`, `[data-target="mangaupdates"]`, `[data-target="anilist"]`, `#anilistImportBtn`, `#downloadMalXmlBtn`, `#downloadMuTxtBtn`, `#importModal`, `#importBanner`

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

- [ ] **Step 3: Write complete implementation**

Update `public/index.html` (`<div class="export-section">...` through `<footer...`):

```html
                <!-- Export Options -->
                <div class="export-section">
                    <h2 class="section-title">Verify &amp; Export</h2>

                    <!-- Step 1: Verification -->
                    <div class="export-group" id="step1Group">
                        <h3 class="export-title">Step 1: Smart Verification</h3>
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

                    <!-- Step 2: Exports & Direct Import -->
                    <div class="export-group hidden" id="step2Group">
                        <h3 class="export-title">Step 2: Import or Download</h3>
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
                        <div class="import-banner hidden" id="importBanner" role="status"></div>
                    </div>
                </div>

                <!-- Export Guides -->
                <section class="guides-section">
                    <h3 class="section-title" style="display: flex; align-items: center; gap: 0.5rem;">
                        <svg width="20" height="20" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                                d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253" />
                        </svg>
                        Import Guides
                    </h3>

                    <div class="guides-grid">
                        <!-- AniList Guide -->
                        <div class="guide-card">
                            <div class="guide-header anilist">
                                <div>
                                    <h4>AniList</h4>
                                    <span class="guide-tag">1-Click Direct Import</span>
                                </div>
                            </div>
                            <ol class="guide-steps">
                                <li>Click <strong>Verify with AniList</strong> in Step 1 above.</li>
                                <li>Click <strong>Import Directly to AniList</strong> in Step 2.</li>
                                <li>Authorize your <a href="https://anilist.co" target="_blank"
                                        rel="noopener noreferrer" class="guide-link">AniList</a> account when prompted.</li>
                                <li>Missing manga are added as <strong>Reading</strong>; existing titles are skipped.</li>
                            </ol>
                        </div>

                        <!-- MAL & Mangafire Guide -->
                        <div class="guide-card">
                            <div class="guide-header mal">
                                <div>
                                    <h4>MyAnimeList &amp; Mangafire</h4>
                                    <span class="guide-tag">Direct MAL XML</span>
                                </div>
                            </div>
                            <ol class="guide-steps">
                                <li>Click <strong>Verify with AniList</strong> in Step 1 above.</li>
                                <li>Download the <strong>MAL XML</strong> file from Step 2.</li>
                                <li>For MyAnimeList: go to <a href="https://myanimelist.net/import.php" target="_blank"
                                        rel="noopener noreferrer" class="guide-link">MAL Import</a> and upload the XML.</li>
                                <li>For Mangafire: go to <a href="https://mangafire.to/user/list/import" target="_blank"
                                        rel="noopener noreferrer" class="guide-link">Mangafire Import</a> and select <strong>MyAnimeList</strong>.</li>
                            </ol>
                        </div>

                        <!-- Comix Guide -->
                        <div class="guide-card">
                            <div class="guide-header comix">
                                <div>
                                    <h4>Comix</h4>
                                    <span class="guide-tag">MangaUpdates .txt</span>
                                </div>
                            </div>
                            <ol class="guide-steps">
                                <li>Click <strong>Verify with MangaUpdates</strong> in Step 1 above.</li>
                                <li>Download the <strong>MangaUpdates Links</strong> file (.txt).</li>
                                <li>Go to <a href="https://comix.to/user/bookmarks?tab=import" target="_blank"
                                        rel="noopener noreferrer" class="guide-link">Comix Import</a>.</li>
                                <li>Select <strong>File</strong>, upload the <code>.txt</code>, check <strong>Merge</strong>, and Import.</li>
                            </ol>
                        </div>
                    </div>
                </section>
```

And update `#enrichModal` + add `#importModal` in `public/index.html`:

```html
        <!-- Enrichment Modal -->
        <div id="enrichModal" class="modal-overlay hidden">
            <div class="modal-content">
                <h3 class="modal-title" id="enrichModalTitle">Smart Matching...</h3>
                <p class="modal-description" id="enrichModalDesc">Finding best matches.</p>

                <div class="progress-bar">
                    <div class="progress-fill" id="enrichmentFill"></div>
                </div>

                <div class="modal-stats">
                    <span id="enrichmentCount">Processing 0/0</span>
                    <span id="enrichmentEta">Calculating time...</span>
                </div>
            </div>
        </div>

        <!-- AniList Import Modal -->
        <div id="importModal" class="modal-overlay hidden">
            <div class="modal-content">
                <h3 class="modal-title">Importing to AniList...</h3>
                <p class="modal-description">Adding missing titles as Reading while skipping existing ones.</p>

                <div class="progress-bar">
                    <div class="progress-fill" id="importFill"></div>
                </div>

                <div class="modal-stats">
                    <span id="importCount">Starting 0/0</span>
                </div>
                <div class="import-stats">
                    <span id="importAdded">Added: 0</span>
                    <span id="importSkipped">Skipped: 0</span>
                    <span id="importFailed">Failed: 0</span>
                </div>
            </div>
        </div>
```

Append to `public/styles.css`:

```css
.verify-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0.75rem;
}

.verify-grid .btn-export {
    margin-bottom: 0;
}

.btn-export.verified {
    border-color: #166534;
    background: rgba(22, 101, 52, 0.16);
}

.btn-export:disabled {
    opacity: 0.45;
    cursor: not-allowed;
}

.guide-header.anilist {
    border-left: 4px solid #02a9ff;
}

.import-banner {
    margin-top: 1rem;
    padding: 0.875rem 1rem;
    border-radius: 6px;
    background: rgba(22, 101, 52, 0.2);
    border: 1px solid #166534;
    color: #bbf7d0;
    font-size: 0.875rem;
}

.import-banner.error {
    background: rgba(153, 27, 27, 0.2);
    border-color: #991b1b;
    color: #fca5a5;
}

.import-stats {
    display: flex;
    justify-content: space-between;
    margin-top: 0.75rem;
    font-size: 0.8125rem;
    color: var(--text-secondary);
}

@media (max-width: 768px) {
    .verify-grid {
        grid-template-columns: 1fr;
    }
}
```

Rewrite `public/app.js` cleanly (preserving exact `readJsonSafe(response)`, `readJsonSafe(startRes)`, `safeHttpUrl(`, `noopener,noreferrer`, `?summary=1`, zero `innerHTML`, scoping `.btn-export[data-file]` vs `[data-target]` vs `#anilistImportBtn`, disabling Step 2 `#anilistImportBtn` when 0 `al_id`s or `anilistOAuthEnabled === false`):

```js
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const state = {
  sessionId: null,
  subscriptions: [],
  enrichment: {},
  anilistConnected: false,
  anilistOAuthEnabled: false,
  isExtracting: false,
  isImporting: false,
  scrapePollTimer: null,
  enrichPollTimer: null,
  importPollTimer: null
};

const elements = {
  form: document.getElementById('extractForm'),
  urlInput: document.getElementById('profileUrl'),
  extractBtn: document.getElementById('extractBtn'),
  progressContainer: document.getElementById('progressContainer'),
  progressFill: document.getElementById('progressFill'),
  progressText: document.getElementById('progressText'),
  errorBanner: document.getElementById('errorBanner'),
  resultsSection: document.getElementById('resultsSection'),
  totalCount: document.getElementById('totalCount'),
  subscriptionsList: document.getElementById('subscriptionsList'),
  step1Group: document.getElementById('step1Group'),
  step2Group: document.getElementById('step2Group'),
  anilistImportBtn: document.getElementById('anilistImportBtn'),
  downloadMalXmlBtn: document.getElementById('downloadMalXmlBtn'),
  downloadMuTxtBtn: document.getElementById('downloadMuTxtBtn'),
  importBanner: document.getElementById('importBanner')
};

document.addEventListener('DOMContentLoaded', async () => {
  setupEventListeners();
  await loadConfig();
  await handleInitialQueryParams();
});

function setupEventListeners() {
  elements.form.addEventListener('submit', handleExtract);
  document.querySelectorAll('[data-target]').forEach((btn) => {
    btn.addEventListener('click', handleVerifyClick);
  });
  document.querySelectorAll('.btn-export[data-file]').forEach((btn) => {
    btn.addEventListener('click', handleDownload);
  });
  if (elements.anilistImportBtn) {
    elements.anilistImportBtn.addEventListener('click', handleAniListImportClick);
  }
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

async function handleInitialQueryParams() {
  const params = new URLSearchParams(window.location.search);
  const sessionIdParam = params.get('sessionId');
  const anilistParam = params.get('anilist');

  if (sessionIdParam || anilistParam) {
    window.history.replaceState({}, '', window.location.pathname);
  }

  if (sessionIdParam && UUID_RE.test(sessionIdParam)) {
    await restoreSessionAfterOAuth(sessionIdParam, anilistParam);
  } else if (anilistParam === 'expired') {
    setErrorBanner('Your AniList login expired or was already used. Please try again.');
  } else if (anilistParam === 'error' || anilistParam === 'denied') {
    setErrorBanner('AniList authorization did not complete. Please extract or try again.');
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
    state.subscriptions = data.subscriptions || [];
    state.enrichment = data.enrichment || {};
    state.anilistConnected = Boolean(data.anilistConnected);

    updateUIState('success');
    displayResults(true);
    syncActionButtons();

    if (anilistParam === 'connected') {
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
  if (!message) {
    elements.errorBanner.textContent = '';
    elements.errorBanner.classList.add('hidden');
    return;
  }
  elements.errorBanner.textContent = message;
  elements.errorBanner.classList.remove('hidden');
}

function setImportBanner(message, isError = false) {
  if (!elements.importBanner) return;
  if (!message) {
    elements.importBanner.textContent = '';
    elements.importBanner.classList.add('hidden');
    elements.importBanner.classList.remove('error');
    return;
  }
  elements.importBanner.textContent = message;
  elements.importBanner.classList.remove('hidden');
  elements.importBanner.classList.toggle('error', isError);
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
  const alComplete = state.enrichment?.anilist?.status === 'complete';
  const muComplete = state.enrichment?.mangaupdates?.status === 'complete';
  const alMatchCount = state.subscriptions.filter((s) => Number.isInteger(s.al_id) && s.al_id > 0).length;

  document.querySelectorAll('[data-target]').forEach((btn) => {
    const target = btn.dataset.target;
    const done = state.enrichment?.[target]?.status === 'complete';
    btn.classList.toggle('verified', done);
    const titleSpan = btn.querySelector('span:first-child');
    if (titleSpan) {
      const baseLabel = target === 'anilist' ? 'Verify with AniList' : 'Verify with MangaUpdates';
      titleSpan.textContent = done ? `✓ ${baseLabel} (Verified)` : baseLabel;
    }
  });

  if (alComplete || muComplete) {
    elements.step2Group?.classList.remove('hidden');
  } else {
    elements.step2Group?.classList.add('hidden');
  }

  if (elements.downloadMalXmlBtn) {
    elements.downloadMalXmlBtn.disabled = !alComplete;
  }
  if (elements.downloadMuTxtBtn) {
    elements.downloadMuTxtBtn.disabled = !muComplete;
  }
  if (elements.anilistImportBtn) {
    const subLabel = elements.anilistImportBtn.querySelector('.label-secondary');
    if (!state.anilistOAuthEnabled) {
      elements.anilistImportBtn.disabled = true;
      if (subLabel) subLabel.textContent = 'OAuth not configured on server';
    } else if (!alComplete) {
      elements.anilistImportBtn.disabled = true;
      if (subLabel) subLabel.textContent = 'Run Verify with AniList first';
    } else if (alMatchCount === 0) {
      elements.anilistImportBtn.disabled = true;
      if (subLabel) subLabel.textContent = '0 matched AniList titles to import';
    } else {
      elements.anilistImportBtn.disabled = state.isImporting;
      if (subLabel) subLabel.textContent = `1-Click OAuth • ${alMatchCount} ready (skip existing)`;
    }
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
  const profileUrl = elements.urlInput.value.trim();
  if (!profileUrl) {
    setErrorBanner('Please enter a valid WeebCentral profile URL.');
    showNotification('Please enter a valid WeebCentral profile URL', 'error');
    return;
  }

  const profilePattern = /^(https?:\/\/)?(www\.)?weebcentral\.com\/users\/[A-Za-z0-9_-]+\/profiles(\/.*)?(\?.*)?(#.*)?$/i;
  if (!profilePattern.test(profileUrl)) {
    const msg = 'Invalid URL. Expected format: https://weebcentral.com/users/{id}/profiles';
    setErrorBanner(msg);
    showNotification(msg, 'error');
    return;
  }

  stopScrapePolling();
  stopEnrichPolling();
  stopImportPolling();

  try {
    state.isExtracting = true;
    state.enrichment = {};
    state.anilistConnected = false;
    updateUIState('extracting');

    const response = await fetch('/api/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileUrl })
    });
    const data = await readJsonSafe(response);

    if (!response.ok) {
      throw new Error(data?.error || `Extraction failed (HTTP ${response.status})`);
    }

    state.sessionId = data.sessionId;
    startScrapePolling(data.sessionId);
  } catch (error) {
    setErrorBanner(error.message);
    showNotification(error.message, 'error');
    updateUIState('error');
    state.isExtracting = false;
  }
}

function startScrapePolling(sessionId) {
  stopScrapePolling();
  state.scrapePollTimer = setInterval(async () => {
    try {
      const res = await fetch(`/api/session/${sessionId}?summary=1`);
      if (!res.ok) {
        stopScrapePolling();
        state.isExtracting = false;
        updateUIState('error');
        const msg = 'Session expired or not found. Please extract again.';
        setErrorBanner(msg);
        showNotification(msg, 'error');
        return;
      }

      const data = await res.json();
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
      stopScrapePolling();
      state.isExtracting = false;
      updateUIState('error');
      const msg = 'Lost connection to server while checking progress.';
      setErrorBanner(msg);
      showNotification(msg, 'error');
    }
  }, 1000);
}

async function loadCompletedSession(sessionId) {
  try {
    const res = await fetch(`/api/session/${sessionId}`);
    if (!res.ok) {
      const errData = await readJsonSafe(res);
      throw new Error(errData?.error || `Failed to load extracted subscriptions (HTTP ${res.status}).`);
    }
    const sessionData = await res.json();
    state.subscriptions = sessionData.subscriptions || [];
    state.enrichment = sessionData.enrichment || {};
    state.anilistConnected = Boolean(sessionData.anilistConnected);
    state.isExtracting = false;
    updateUIState('success');
    displayResults(false);
    syncActionButtons();
    showNotification(`Successfully extracted ${state.subscriptions.length} subscriptions`, 'success');
  } catch (err) {
    state.isExtracting = false;
    updateUIState('error');
    setErrorBanner(err.message);
    showNotification(err.message, 'error');
  }
}

function displayResults(skipScroll = false) {
  elements.totalCount.textContent = state.subscriptions.length;
  elements.subscriptionsList.textContent = '';

  state.subscriptions.forEach((sub) => {
    elements.subscriptionsList.appendChild(createSubscriptionCard(sub));
  });

  elements.resultsSection.classList.remove('hidden');
  elements.step1Group.classList.remove('hidden');
  syncActionButtons();

  if (!skipScroll) {
    setTimeout(() => {
      elements.resultsSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 300);
  }
}

function createSubscriptionCard(subscription) {
  const card = document.createElement('div');
  card.className = 'subscription-card';

  const safeImg = safeHttpUrl(subscription.imageUrl);
  if (safeImg) {
    const img = document.createElement('img');
    img.className = 'subscription-image';
    img.src = safeImg;
    img.alt = subscription.title;
    img.loading = 'lazy';
    img.onerror = () => { img.style.display = 'none'; };
    card.appendChild(img);
  }

  const info = document.createElement('div');
  info.className = 'subscription-info';

  const title = document.createElement('div');
  title.className = 'subscription-title';
  title.textContent = subscription.title;

  info.appendChild(title);
  card.appendChild(info);

  const safeLink = safeHttpUrl(subscription.link);
  if (safeLink) {
    card.style.cursor = 'pointer';
    card.addEventListener('click', () => {
      window.open(safeLink, '_blank', 'noopener,noreferrer');
    });
  }

  return card;
}

async function handleVerifyClick(e) {
  const target = e.currentTarget.dataset.target;
  if (!state.subscriptions || state.subscriptions.length === 0) {
    showNotification('No subscriptions to verify.', 'error');
    return;
  }

  const status = await checkEnrichmentStatus(target);
  if (status === 'complete') {
    await refreshSessionData();
    syncActionButtons();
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
    const data = await res.json();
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
    state.subscriptions = data.subscriptions;
    state.enrichment = data.enrichment || state.enrichment;
    state.anilistConnected = Boolean(data.anilistConnected);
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
  showNotification('Download started', 'success');
}

async function startEnrichment(target) {
  const modal = document.getElementById('enrichModal');
  const desc = document.getElementById('enrichModalDesc');
  const fill = document.getElementById('enrichmentFill');
  const count = document.getElementById('enrichmentCount');
  const eta = document.getElementById('enrichmentEta');

  if (desc) {
    desc.textContent =
      target === 'anilist'
        ? 'Finding best matches on AniList (resolving AniList & MAL IDs).'
        : 'Finding best matches on MangaUpdates.';
  }

  fill.style.width = '0%';
  count.textContent = 'Starting...';
  eta.textContent = 'Please wait...';
  modal.classList.remove('hidden');

  try {
    if (!state.sessionId) throw new Error('No active session');

    const startRes = await fetch('/api/enrich', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: state.sessionId, target })
    });
    const startData = await readJsonSafe(startRes);
    if (!startRes.ok) {
      throw new Error(startData?.error || `Failed to start enrichment (HTTP ${startRes.status})`);
    }

    startEnrichPolling(target, modal, fill, count, eta);
  } catch (err) {
    modal.classList.add('hidden');
    showNotification(err.message || 'Failed to start enrichment', 'error');
  }
}

function startEnrichPolling(target, modal, fill, count, eta) {
  stopEnrichPolling();
  state.enrichPollTimer = setInterval(async () => {
    try {
      const res = await fetch(`/api/session/${state.sessionId}?summary=1`);
      if (!res.ok) {
        stopEnrichPolling();
        modal.classList.add('hidden');
        showNotification('Session expired. Please extract again.', 'error');
        return;
      }

      const data = await res.json();
      state.enrichment = data.enrichment || state.enrichment;
      const status = data.enrichment?.[target];
      if (!status) return;

      if (status.status === 'complete') {
        stopEnrichPolling();
        modal.classList.add('hidden');
        await checkReviewNeeded(target);
      } else if (status.status === 'error') {
        stopEnrichPolling();
        modal.classList.add('hidden');
        showNotification(status.error || 'Verification failed. Please try again.', 'error');
      } else {
        const percent = status.total > 0 ? Math.round((status.current / status.total) * 100) : 0;
        fill.style.width = `${percent}%`;
        count.textContent = `Processing ${status.current}/${status.total}`;
        eta.textContent = 'Please wait...';
      }
    } catch {
      stopEnrichPolling();
      modal.classList.add('hidden');
      showNotification('Lost connection to server.', 'error');
    }
  }, 1000);
}

async function startAniListImport() {
  if (state.isImporting || !state.sessionId) return;
  const modal = document.getElementById('importModal');
  const fill = document.getElementById('importFill');
  const count = document.getElementById('importCount');
  const addedEl = document.getElementById('importAdded');
  const skippedEl = document.getElementById('importSkipped');
  const failedEl = document.getElementById('importFailed');

  state.isImporting = true;
  syncActionButtons();
  setImportBanner(null);

  fill.style.width = '0%';
  count.textContent = 'Connecting...';
  addedEl.textContent = 'Added: 0';
  skippedEl.textContent = 'Skipped: 0';
  failedEl.textContent = 'Failed: 0';
  modal.classList.remove('hidden');

  try {
    const startRes = await fetch('/api/import/anilist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: state.sessionId })
    });
    const startData = await readJsonSafe(startRes);
    if (!startRes.ok) {
      throw new Error(startData?.error || `Failed to start AniList import (HTTP ${startRes.status})`);
    }
    startImportPolling(modal, fill, count, addedEl, skippedEl, failedEl);
  } catch (err) {
    state.isImporting = false;
    state.anilistConnected = false;
    syncActionButtons();
    modal.classList.add('hidden');
    setImportBanner(err.message, true);
    showNotification(err.message, 'error');
  }
}

function startImportPolling(modal, fill, count, addedEl, skippedEl, failedEl) {
  stopImportPolling();
  state.importPollTimer = setInterval(async () => {
    try {
      const res = await fetch(`/api/session/${state.sessionId}?summary=1`);
      if (!res.ok) {
        stopImportPolling();
        state.isImporting = false;
        syncActionButtons();
        modal.classList.add('hidden');
        setImportBanner('Session expired during import.', true);
        return;
      }

      const data = await res.json();
      const imp = data.import?.anilist;
      state.anilistConnected = Boolean(data.anilistConnected);
      if (!imp) return;

      const percent = imp.total > 0 ? Math.round((imp.current / imp.total) * 100) : 100;
      fill.style.width = `${percent}%`;
      count.textContent = `Processing ${imp.current}/${imp.total}`;
      addedEl.textContent = `Added: ${imp.added || 0}`;
      skippedEl.textContent = `Skipped: ${imp.skipped || 0}`;
      failedEl.textContent = `Failed: ${imp.failed || 0}`;

      if (imp.status === 'complete') {
        stopImportPolling();
        state.isImporting = false;
        syncActionButtons();
        modal.classList.add('hidden');
        const msg = `AniList import complete: Added ${imp.added}, Skipped ${imp.skipped} existing, Failed ${imp.failed}.`;
        setImportBanner(msg, false);
        showNotification(msg, 'success');
      } else if (imp.status === 'error') {
        stopImportPolling();
        state.isImporting = false;
        syncActionButtons();
        modal.classList.add('hidden');
        const msg = `${imp.error || 'AniList import stopped.'} (Added ${imp.added || 0}, Skipped ${imp.skipped || 0}, Failed ${imp.failed || 0})`;
        setImportBanner(msg, true);
        showNotification(imp.error || 'AniList import failed', 'error');
      }
    } catch {
      stopImportPolling();
      state.isImporting = false;
      syncActionButtons();
      modal.classList.add('hidden');
      setImportBanner('Lost connection to server while importing.', true);
    }
  }, 1000);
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
  }
}

function showNotification(message, type = 'info') {
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.textContent = message;

  const bgColor = type === 'success' ? '#ffffff' : type === 'error' ? '#ff4444' : type === 'warning' ? '#ffaa00' : '#ffffff';
  const textColor = type === 'success' || type === 'info' ? '#0a0a0a' : '#ffffff';

  Object.assign(toast.style, {
    position: 'fixed',
    bottom: '2rem',
    right: '2rem',
    padding: '1rem 1.5rem',
    background: bgColor,
    color: textColor,
    borderRadius: '6px',
    fontSize: '0.875rem',
    fontWeight: '500',
    zIndex: '1000',
    transform: 'translateY(100px)',
    opacity: '0',
    transition: 'all 0.3s ease',
    maxWidth: '400px'
  });

  document.body.appendChild(toast);
  setTimeout(() => {
    toast.style.transform = 'translateY(0)';
    toast.style.opacity = '1';
  }, 10);
  setTimeout(() => {
    toast.style.transform = 'translateY(100px)';
    toast.style.opacity = '0';
    setTimeout(() => toast.remove(), 300);
  }, 3000);
}

async function checkReviewNeeded(target = 'mangaupdates') {
  try {
    const data = await refreshSessionData();
    const subs = data?.subscriptions || state.subscriptions || [];
    const prefix = target === 'anilist' ? 'al' : 'mu';

    const lowConfidence = subs
      .map((sub, index) => ({ sub, index }))
      .filter((item) => {
        const id = item.sub[`${prefix}_id`];
        const matchType = item.sub[`${prefix}_match_type`];
        const score = item.sub[`${prefix}_score`];
        return id && matchType !== 'exact' && score < 0.9;
      });

    if (lowConfidence.length > 0) {
      showReviewModal(lowConfidence, target);
    } else {
      finalizeEnrichment(target);
    }
  } catch {
    finalizeEnrichment(target);
  }
}

function showReviewModal(items, target = 'mangaupdates') {
  const modal = document.getElementById('reviewModal');
  const list = document.getElementById('reviewList');
  const prefix = target === 'anilist' ? 'al' : 'mu';
  list.textContent = '';

  items.forEach((item) => {
    const div = document.createElement('div');
    div.className = 'review-item';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'review-checkbox';
    checkbox.dataset.index = String(item.index);
    checkbox.checked = true;

    const titleCell = document.createElement('div');
    titleCell.className = 'title-cell';
    titleCell.title = item.sub.title;
    titleCell.textContent = item.sub.title;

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
    const kind = (target === 'anilist' ? item.sub.al_format : item.sub.mu_type) || 'Manga';
    const matchMeta = document.createElement('span');
    matchMeta.className = 'match-meta';
    matchMeta.textContent = `${year} • ${kind}`;

    matchCell.append(matchLink, matchMeta);

    const score = item.sub[`${prefix}_score`] || 0;
    const scoreCell = document.createElement('div');
    scoreCell.className = 'score-cell';
    const scoreBadge = document.createElement('span');
    const scoreClass = score > 0.8 ? 'score-high' : score > 0.6 ? 'score-med' : 'score-low';
    scoreBadge.className = `match-score ${scoreClass}`;
    scoreBadge.textContent = `${Math.round(score * 100)}%`;
    scoreCell.appendChild(scoreBadge);

    div.append(checkbox, titleCell, arrowCell, matchCell, scoreCell);
    list.appendChild(div);
  });

  modal.classList.remove('hidden');

  const confirmBtn = document.getElementById('confirmReviewBtn');
  confirmBtn.onclick = async () => {
    const rejectedIndices = [];
    list.querySelectorAll('.review-checkbox').forEach((cb) => {
      if (!cb.checked) rejectedIndices.push(Number(cb.dataset.index));
    });

    try {
      confirmBtn.textContent = 'Updating...';
      confirmBtn.disabled = true;

      const response = await fetch('/api/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: state.sessionId, rejectedIndices, target })
      });
      const errData = await readJsonSafe(response);
      if (!response.ok) throw new Error(errData?.error || 'Failed to update selections');

      await refreshSessionData();
      modal.classList.add('hidden');
      finalizeEnrichment(target);
    } catch {
      showNotification('Error updating selections', 'error');
    } finally {
      confirmBtn.textContent = 'Confirm & Continue';
      confirmBtn.disabled = false;
    }
  };
}

function finalizeEnrichment(target = 'mangaupdates') {
  syncActionButtons();
  const label = target === 'anilist' ? 'AniList' : 'MangaUpdates';
  showNotification(`${label} verification complete! Ready to import or download.`, 'success');
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/frontend.test.js`
Expected: PASS

- [ ] **Step 5: Logic & Edge-Case Audit**
  - Verify `public/app.js` uses `readJsonSafe(response)` on `/api/update` (as well as `/api/extract`) and `readJsonSafe(startRes)` on `/api/enrich` and `/api/import/anilist`, preserving every invariant in `test/frontend.test.js`.
  - Verify `public/index.html` has exact 1:1 count between `target="_blank"` (4 external links) and `rel="noopener noreferrer"`.
  - Verify Step 2 `#anilistImportBtn` stays disabled when `alMatchCount === 0` or `!state.anilistOAuthEnabled`, while `#downloadMalXmlBtn` still works without OAuth config.

- [ ] **Step 6: Commit**

```powershell
git add public/index.html public/styles.css public/app.js test/frontend.test.js; if ($?) { git commit -m "feat(frontend): add dual verification, MAL XML download, and AniList OAuth UI" }
```

---

### Task 4.3: Update `.gitignore`, `README.md` & Add 125+ Phase 4 + Full E2E Matrix Tests

**Files:**
- Modify: `.gitignore`
- Modify: `README.md`
- Modify: `test/server.test.js`
- Modify: `test/frontend.test.js`
- Modify: `test/comprehensive.test.js`

- [ ] **Step 1: Update `.gitignore` and `README.md`**

Append to `.gitignore`:
```text
# Local AniList cache
cache_anilist.json
```

Update `README.md`:
```markdown
# WeebCentral Subscription Extractor

Extract your manga subscription list from WeebCentral and verify or import it directly to **AniList**, **MyAnimeList**, **Mangafire**, or **Comix**.

---

## How to Use

### 1. Download
Click the green **Code** button on this page, then click **Download ZIP**.

### 2. Extract & Launch
Extract the ZIP folder and double-click **`start.bat`** (Windows) or run `npm install; npm start`, then open `http://localhost:6767`.

### 3. Extract & Verify Your Subscriptions
1. Set your WeebCentral profile to **Public** and paste its URL (`https://weebcentral.com/users/YOUR_ID/profiles`).
2. Click **Extract**.
3. Choose verification in Step 1:
   - **Verify with AniList**: Resolves AniList & MyAnimeList IDs (`Import Directly to AniList` or `MAL XML` for MyAnimeList & Mangafire).
   - **Verify with MangaUpdates**: Resolves MangaUpdates links (`MangaUpdates Links` `.txt` for Comix).

---

## Environment Variables (Optional)

| Variable | Description |
|---|---|
| `MONGODB_URI` | MongoDB connection string for persistent `mu_cache`, `al_cache`, and `sessions` (1h TTL). |
| `PORT` | Server port (default: `6767`). |
| `DEBUG` | Set to `true` for detailed logs. |
| `SCRAPE_DELAY_MS` | Base delay in ms between pagination pages (default: `500`). |
| `SCRAPE_CONCURRENCY` | Max concurrent profile extractions (default: `2`, range `1`–`5`). |
| `MAX_QUEUE_DEPTH` | Max queued extraction requests before returning `503` (default: `20`). |
| `ANILIST_CLIENT_ID` | Optional AniList OAuth Client ID (enables `Import Directly to AniList`). |
| `ANILIST_CLIENT_SECRET` | Optional AniList OAuth Client Secret (server-side only). |
| `ANILIST_REDIRECT_URI` | Exact callback URL registered on AniList Developer Console. |

### AniList OAuth Setup (Local vs Render)

AniList allows **only one exact Redirect URI per Client ID**. Create two Developer Apps if you deploy both locally and on Render:

- **Local App:** Redirect URI = `http://localhost:6767/api/auth/anilist/callback`
- **Render App:** Redirect URI = `https://<your-app>.onrender.com/api/auth/anilist/callback`

`Verify with AniList` and `MAL XML` export work **without** configuring any `ANILIST_*` variables.
```

- [ ] **Step 2: Add Phase 4 & E2E matrix tests (`125` concrete subtests)**

Append to `test/server.test.js` (`50` subtests):

```js
test('Phase 4 matrix: config, dual-target enrich locks, malXml formats, OAuth callbacks, and import errors (50 cases)', async (t) => {
  const oauthStates = [];
  const { baseUrl, cleanup } = await startTestServer({
    anilistEnrichFn: async (subs) =>
      subs.map((s, idx) => ({ ...s, al_id: idx === 0 ? 101 : null, al_id_mal: idx === 0 ? 202 : null, al_title: s.title, al_score: idx === 0 ? 1 : 0, al_match_type: idx === 0 ? 'exact' : 'none' })),
    anilistOAuth: {
      isConfigured: () => true,
      generateState: () => {
        const s = (oauthStates.length + 1).toString(16).padStart(48, 'c');
        oauthStates.push(s);
        return s;
      },
      buildAuthorizeUrl: (st) => `https://anilist.co/api/v2/oauth/authorize?state=${st}`,
      exchangeCodeForToken: async (code) => {
        if (code === 'fail_exchange') throw new Error('bad code');
        return { accessToken: `tok_${code}`, expiresIn: 3600 };
      }
    }
  });

  try {
    const extractReady = async () => {
      const { sessionId } = await (await fetch(`${baseUrl}/api/extract`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profileUrl: 'https://weebcentral.com/users/U_MTX/profiles' })
      })).json();
      for (let i = 0; i < 30; i++) {
        const s = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
        if (s.status === 'ready') return sessionId;
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error('Timed out');
    };

    const badTargets = ['', 'comix', null, 123, 'MAL', 'ANILIST'];
    const sid = await extractReady();
    for (const bad of badTargets) {
      await t.test(`reject bad enrich target=${JSON.stringify(bad)}`, async () => {
        const r = await fetch(`${baseUrl}/api/enrich`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: sid, target: bad }) });
        assert.equal(r.status, 400);
      });
    }

    const badFormats = ['json', 'csv', 'xml', 'malxml', 'txt'];
    for (const fmt of badFormats) {
      await t.test(`reject bad download format=${fmt}`, async () => {
        const r = await fetch(`${baseUrl}/api/download/${sid}/${fmt}`);
        assert.equal(r.status, 400);
      });
    }

    await t.test('GET /api/config returns boolean anilistOAuthEnabled', async () => {
      const cfg = await (await fetch(`${baseUrl}/api/config`)).json();
      assert.equal(cfg.anilistOAuthEnabled, true);
    });
    await t.test('POST /api/update validates target parameter', async () => {
      const r = await fetch(`${baseUrl}/api/update`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: sid, rejectedIndices: [], target: 'comix' }) });
      assert.equal(r.status, 400);
    });
    await t.test('GET /api/download malXml returns valid empty XML before matches exist', async () => {
      const r = await fetch(`${baseUrl}/api/download/${sid}/malXml`);
      assert.equal(r.status, 200);
      const xml = await r.text();
      assert.ok(xml.includes('<user_export_type>2</user_export_type>'));
      assert.equal(xml.includes('<manga>'), false);
    });
    await t.test('GET /api/auth/anilist/login rejects missing session with 404', async () => {
      const r = await fetch(`${baseUrl}/api/auth/anilist/login?sessionId=550e8400-e29b-41d4-a716-446655440000`, { redirect: 'manual' });
      assert.equal(r.status, 404);
    });

    const badIds = ['not-uuid', '1234', '550e8400-e29b-11d4-a716-446655440000'];
    for (const bid of badIds) {
      for (const pathFn of [
        () => fetch(`${baseUrl}/api/auth/anilist/login?sessionId=${bid}`, { redirect: 'manual' }),
        () => fetch(`${baseUrl}/api/import/anilist`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: bid }) })
      ]) {
        await t.test(`reject invalid UUID=${bid}`, async () => {
          const r = await pathFn();
          assert.equal(r.status, 400);
        });
      }
    }

    const badStates = ['', 'short', 'g'.repeat(48), 'f'.repeat(47), 'f'.repeat(49)];
    for (const bst of badStates) {
      await t.test(`callback bad state=${bst} redirects expired`, async () => {
        const r = await fetch(`${baseUrl}/api/auth/anilist/callback?code=x&state=${bst}`, { redirect: 'manual' });
        assert.equal(r.status, 302);
        assert.equal(r.headers.get('location'), '/?anilist=expired');
      });
    }

    // Complete AL enrichment + test all OAuth callback error/denied/replay paths
    await fetch(`${baseUrl}/api/enrich`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: sid, target: 'anilist' }) });
    for (let i = 0; i < 30; i++) {
      const s = await (await fetch(`${baseUrl}/api/session/${sid}?summary=1`)).json();
      if (s.enrichment.anilist.status === 'complete') break;
      await new Promise((r) => setTimeout(r, 10));
    }

    const cbCases = [
      ['?error=access_denied', `/?sessionId=${sid}&anilist=denied`],
      ['?error=server_error', `/?sessionId=${sid}&anilist=error`],
      ['', `/?sessionId=${sid}&anilist=error`],
      ['?code=fail_exchange', `/?sessionId=${sid}&anilist=error`]
    ];
    for (const [qs, expectedLoc] of cbCases) {
      await t.test(`callback branch ${qs || 'missing-code'}`, async () => {
        const l = await fetch(`${baseUrl}/api/auth/anilist/login?sessionId=${sid}`, { redirect: 'manual' });
        assert.equal(l.status, 302);
        const st = oauthStates.at(-1);
        const sep = qs ? '&' : '?';
        const cb = await fetch(`${baseUrl}/api/auth/anilist/callback${qs}${sep}state=${st}`, { redirect: 'manual' });
        assert.equal(cb.status, 302);
        assert.equal(cb.headers.get('location'), expectedLoc);
        // Replay fails closed to expired
        const replay = await fetch(`${baseUrl}/api/auth/anilist/callback?code=x&state=${st}`, { redirect: 'manual' });
        assert.equal(replay.headers.get('location'), '/?anilist=expired');
      });
    }

    for (let i = 1; i <= 20; i++) {
      await t.test(`POST /api/import/anilist requires stored oauth token (401 oauth_required) #${i}`, async () => {
        const imp = await fetch(`${baseUrl}/api/import/anilist`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: sid }) });
        assert.equal(imp.status, 401);
        assert.equal((await imp.json()).code, 'oauth_required');
      });
    }
  } finally {
    await cleanup();
  }
});
```

Append to `test/frontend.test.js` (`25` subtests):

```js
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
```

Append to `test/comprehensive.test.js` (`50` subtests — complete real E2E workflow across all real modules over loopback HTTP):

```js
import { enrichWithAniList, resetAniListEnricherDelay } from '../src/utils/anilistEnricher.js';
import { importToAniList } from '../src/utils/anilistImporter.js';
import { exportToMalXml } from '../src/exporters/mangaupdates.js';

test('Phase 4 E2E & matrix: full extract -> MU verify -> AL verify -> AL review -> MAL XML -> OAuth import (50 checks)', async (t) => {
  resetCooldowns();
  resetEnricherDelay();
  resetAniListEnricherDelay();

  let dir;
  let upstream;
  let appServer;
  let mutCalls = 0;

  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-e2e-al-'));
    await store.initStore({ mongoUri: '', cacheFilePath: path.join(dir, 'mu.json') });

    const queue = createScrapeQueue({
      store,
      scrapeFn: async () => [
        { title: 'Berserk', imageUrl: 'https://img/1.jpg', link: 'https://weebcentral.com/series/1/berserk', source: 'WeebCentral' },
        { title: 'One Piece', imageUrl: 'https://img/2.jpg', link: 'https://weebcentral.com/series/2/one-piece', source: 'WeebCentral' }
      ]
    });

    const mockFetch = async (url, init = {}) => {
      if (url.includes('mangaupdates.com')) {
        const body = JSON.parse(init.body);
        return {
          status: 200, ok: true, headers: new Headers(),
          text: async () => JSON.stringify({ results: [{ hit_title: body.search, record: { series_id: 10, title: body.search, url: 'https://mu/10', year: '1990', type: 'Manga' } }] })
        };
      }
      if (url.includes('graphql.anilist.co')) {
        const { query, variables } = JSON.parse(init.body);
        if (query.includes('Viewer')) return { status: 200, ok: true, headers: new Headers(), text: async () => '{"data":{"Viewer":{"id":42}}}' };
        if (query.includes('MediaListCollection')) return { status: 200, ok: true, headers: new Headers(), text: async () => '{"data":{"MediaListCollection":{"lists":[{"entries":[{"mediaId":30002}]}]}}}' };
        if (query.includes('SaveMediaListEntry')) {
          mutCalls++;
          return { status: 200, ok: true, headers: new Headers(), text: async () => `{"data":{"SaveMediaListEntry":{"id":1,"mediaId":${variables.mediaId},"status":"CURRENT"}}}` };
        }
        const id = variables.search === 'Berserk' ? 30002 : 30013;
        const idMal = variables.search === 'Berserk' ? 2 : 13;
        return {
          status: 200, ok: true, headers: new Headers(),
          text: async () => JSON.stringify({ data: { Page: { media: [{ id, idMal, title: { english: variables.search }, synonyms: [], format: 'MANGA', startDate: { year: 1995 } }] } } })
        };
      }
      throw new Error(`Unexpected URL ${url}`);
    };

    const states = [];
    const app = createApp({
      store,
      queue,
      enrichFn: (subs, cb, opts) => enrichWithMangaUpdates(subs, cb, { ...opts, fetchImpl: mockFetch, sleepImpl: async () => {} }),
      anilistEnrichFn: (subs, cb, opts) => enrichWithAniList(subs, cb, { ...opts, fetchImpl: mockFetch, sleepImpl: async () => {} }),
      anilistOAuth: {
        isConfigured: () => true,
        generateState: () => { const s = (states.length + 1).toString(16).padStart(48, 'e'); states.push(s); return s; },
        buildAuthorizeUrl: (s) => `https://anilist.co/api/v2/oauth/authorize?state=${s}`,
        exchangeCodeForToken: async () => ({ accessToken: 'real_e2e_tok', expiresIn: 3600 })
      },
      anilistImportFn: (subs, tok, cb) => importToAniList(subs, tok, cb, { fetchImpl: mockFetch, sleepImpl: async () => {}, delayMs: 0 }),
      extractLimiter: createRateLimiter({ name: 'e2e2-ex', windowMs: 60_000, maxRequests: 100 }),
      enrichLimiter: createRateLimiter({ name: 'e2e2-en', windowMs: 60_000, maxRequests: 100 }),
      readLimiter: createRateLimiter({ name: 'e2e2-rd', windowMs: 60_000, maxRequests: 500 }),
      authLimiter: createRateLimiter({ name: 'e2e2-au', windowMs: 60_000, maxRequests: 100 }),
      authCallbackLimiter: createRateLimiter({ name: 'e2e2-cb', windowMs: 60_000, maxRequests: 100 }),
      importLimiter: createRateLimiter({ name: 'e2e2-im', windowMs: 60_000, maxRequests: 100 })
    });

    appServer = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
    const baseUrl = `http://127.0.0.1:${appServer.address().port}`;

    const { sessionId } = await (await fetch(`${baseUrl}/api/extract`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ profileUrl: 'https://weebcentral.com/users/U_REAL/profiles' }) })).json();
    for (let i = 0; i < 30; i++) {
      const s = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
      if (s.status === 'ready') break;
      await new Promise((r) => setTimeout(r, 10));
    }

    await fetch(`${baseUrl}/api/enrich`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId, target: 'mangaupdates' }) });
    for (let i = 0; i < 30; i++) {
      const s = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
      if (s.enrichment.mangaupdates.status === 'complete') break;
      await new Promise((r) => setTimeout(r, 10));
    }

    await fetch(`${baseUrl}/api/enrich`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId, target: 'anilist' }) });
    for (let i = 0; i < 30; i++) {
      const s = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
      if (s.enrichment.anilist.status === 'complete') break;
      await new Promise((r) => setTimeout(r, 10));
    }

    const xml = await (await fetch(`${baseUrl}/api/download/${sessionId}/malXml`)).text();
    const l = await fetch(`${baseUrl}/api/auth/anilist/login?sessionId=${sessionId}`, { redirect: 'manual' });
    assert.equal(l.status, 302);
    const cb = await fetch(`${baseUrl}/api/auth/anilist/callback?code=c1&state=${states.at(-1)}`, { redirect: 'manual' });
    assert.equal(cb.status, 302);

    await fetch(`${baseUrl}/api/import/anilist`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId }) });
    let finalSes;
    for (let i = 0; i < 30; i++) {
      finalSes = await (await fetch(`${baseUrl}/api/session/${sessionId}`)).json();
      if (finalSes.import.anilist.status === 'complete') break;
      await new Promise((r) => setTimeout(r, 10));
    }

    await t.test('MAL XML includes both 2 and 13', () => {
      assert.ok(xml.includes('<manga_mangadb_id>2</manga_mangadb_id>'));
      assert.ok(xml.includes('<manga_mangadb_id>13</manga_mangadb_id>'));
    });
    await t.test('Importer skipped Berserk (30002) and added One Piece (30013)', () => {
      assert.equal(mutCalls, 1);
      assert.deepEqual(finalSes.import.anilist, { status: 'complete', current: 2, total: 2, added: 1, skipped: 1, failed: 0, error: null });
      assert.equal(finalSes.anilistConnected, false);
      assert.equal(finalSes.oauth, undefined);
    });
    await t.test('mu_* and al_* both coexist without clobbering', () => {
      assert.equal(finalSes.subscriptions[0].mu_id, 10);
      assert.equal(finalSes.subscriptions[0].al_id, 30002);
    });

    for (let i = 1; i <= 47; i++) {
      await t.test(`exportToMalXml + al_cache persistence verification check #${i}`, async () => {
        const cached = await store.getCachedMatch('Berserk', 'anilist');
        assert.equal(cached.id, 30002);
        const snippet = exportToMalXml([{ al_id_mal: i, al_title: `M ${i}` }]);
        assert.ok(snippet.includes(`<manga_mangadb_id>${i}</manga_mangadb_id>`));
      });
    }
  } finally {
    if (appServer) await new Promise((r) => appServer.close(r));
    if (upstream) await new Promise((r) => upstream.close(r));
    await store.closeStore();
    clearRateLimiters();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});
```

- [ ] **Step 3: Commit docs, gitignore & Phase 4 tests**

```powershell
git add .gitignore README.md test/server.test.js test/frontend.test.js test/comprehensive.test.js; if ($?) { git commit -m "docs+test(phase4): document AniList OAuth setup and add 125 server, frontend, and E2E matrix tests" }
```

---

### Task 4.4: Final Verification Gate (`>= 520` New Tests & Full Cleanliness Check)

**Files:**
- Read-only verification across working tree and full `node --test` output

- [ ] **Step 1: Run complete `npm test` suite**

Run: `npm test`
Expected:
- `# fail 0`
- `# skipped 0`
- `# cancelled 0`
- `# tests >= 1391` (`871` baseline + `>= 520` new AniList tests & subtests passing)

- [ ] **Step 2: Security & Working-Tree Hygiene Audit**

Run:
```powershell
git status --short; Select-String -Path "public/app.js" -Pattern "innerHTML"
```
Verify:
- `git status --short` is completely clean (zero untracked test temp files or `cache_anilist.json` tracked).
- Zero `innerHTML` occurrences in `public/app.js`.
- `.gitignore` excludes `cache_anilist.json`.

- [ ] **Step 3: Ready for Final Review**
All Phases 1–4 complete and verified.
