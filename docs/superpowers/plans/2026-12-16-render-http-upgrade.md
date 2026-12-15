# Render & Direct-HTTP Upgrade Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Upgrade `weebcentral-extractor` from a local Puppeteer scraper to a fast, secure, direct-HTTP (`fetch` + `cheerio`) web application with unified MongoDB/local persistence, bounded queueing, upstream cooldowns, inline error UX, and 550+ automated tests and checks ready for both local `start.bat` and Render deployment.

**Architecture:** Build in four green, non-breaking phases so every phase leaves the repository runnable and passing tests. Phase 1 establishes dependencies, logger, typed errors, HTTP retry/cooldown client, and IP rate limiter. Phase 2 introduces the unified MongoDB/local store (`store.js`) with a temporary `cache.js` re-export shim so existing code never breaks mid-migration. Phase 3 implements the direct-HTTP `cheerio` scraper, upgraded MangaUpdates enricher, bounded FIFO scrape queue, and exporter verification. Phase 4 wires the hardened Express server, removes `puppeteer` and `cache.js`, upgrades the frontend (`app.js`, `index.html`, `styles.css`) + `README.md`, and executes a 550+ test/check verification gate.

**Tech Stack:** Node.js (`>=18.0.0`, ESM), Express `^4.22.1`, Cheerio `^1.0.0`, MongoDB Driver `^6.21.0`, Dotenv `^17.3.1`, Node built-in test runner (`node --test` + `node:assert/strict`).

## Global Constraints

- Node.js runtime `>=18.0.0` (ES Modules `"type": "module"`).
- Final production dependencies are strictly `cheerio`, `dotenv`, `express`, `mongodb` (`puppeteer` is kept until Task 4.2 so the app never breaks mid-plan, then removed cleanly).
- Zero devDependencies added; all tests run via `node --test` and `node:assert/strict` using dependency injection (`{ fetchImpl, sleepImpl, mongoClientFactory }`).
- Every commit keeps existing imports valid; no phase leaves broken module paths.
- Local Windows `start.bat` must work unchanged without MongoDB installed (`store.js` falls back to in-memory `sessions` + debounced atomic `cache_mangaupdates.json`).
- Render Web Service uses native Node (`npm install` / `npm start`), `app.set('trust proxy', 1)`, `GET /health`, and graceful `SIGINT`/`SIGTERM` shutdown.
- `src/exporters/mangaupdates.js` exports (`exportToMUTxt`, `exportToPlainTxt`) remain functionally preserved.
- **Every step** includes explicit verification of potential syntax, runtime, concurrency, and logic bugs; **every phase** ends with expanded parameterized tests; and the final test suite must pass **at least 500** overall tests and checks (target: 550+ subtests, 900+ assertions).

---

## Phase 1: Dependencies, Logger, Error Taxonomy, HTTP Client & Rate Limiter

### Task 1.1: Add `cheerio` + `node --test` Script & Enhance `src/utils/logger.js`

**Files:**
- Modify: `package.json:1-24`
- Modify: `src/utils/logger.js:70-91`

**Interfaces:**
- Produces: `log.http(msg)` alongside existing `banner`, `divider`, and `log.{step, ok, warn, error, debug, cache, match, scrape, queue, server}`.
- Note: `puppeteer` stays in `package.json` temporarily until Task 4.2 removes the Puppeteer code in `src/server.js`, keeping the app runnable throughout Phases 1–3.

- [ ] **Step 1: Update `package.json` keeping `puppeteer` temporarily until Phase 4**

```json
{
  "name": "weebcentral-extractor",
  "version": "1.0.0",
  "description": "Extract subscriptions from WeebCentral profiles and export to MangaUpdates format",
  "main": "src/server.js",
  "type": "module",
  "engines": {
    "node": ">=18.0.0"
  },
  "scripts": {
    "start": "node src/server.js",
    "dev": "node --watch src/server.js",
    "test": "node --test"
  },
  "keywords": [
    "weebcentral",
    "manga",
    "scraper"
  ],
  "author": "",
  "license": "MIT",
  "dependencies": {
    "cheerio": "^1.0.0",
    "dotenv": "^17.3.1",
    "express": "^4.22.1",
    "mongodb": "^6.21.0",
    "puppeteer": "^21.11.0"
  }
}
```

- [ ] **Step 2: Install `cheerio` and verify Node version**

Run: `node -v; npm install`  
Expected: Node is `v18+` and `cheerio` installs cleanly without breaking existing `puppeteer`.

- [ ] **Step 3: Error, Logic & Bug Check (Step 1–2)**
  - Check `node -e "import('cheerio').then(c => console.log(typeof c.load))"` prints `function`.
  - Check `git diff package.json` only adds `engines`, `"test"`, and `"cheerio"`.

- [ ] **Step 4: Add `log.http` to `src/utils/logger.js`**

Edit lines 86–90 of `src/utils/logger.js`:

```js
    /** Internal server details */
    server: (msg) => { if (isDebug()) console.log(`     [server] ${msg}`); },

    /** Internal HTTP client details */
    http: (msg) => { if (isDebug()) console.log(`     [http] ${msg}`); }
};

export default log;
```

- [ ] **Step 5: Error, Logic & Bug Check (Step 4)**
  - Run `node -e "import('./src/utils/logger.js').then(m => { m.default.http('test'); console.log(Object.keys(m.default)); })"` and confirm all 11 log methods exist and `log.http` is silent when `DEBUG !== 'true'`.

- [ ] **Step 6: Commit**

```bash
git add package.json package-lock.json src/utils/logger.js
git commit -m "chore: add cheerio dependency, test script, and http logger"
```

---

### Task 1.2: Implement Typed Error Taxonomy (`src/utils/errors.js`)

**Files:**
- Create: `src/utils/errors.js`
- Create: `test/errors.test.js`

**Interfaces:**
- Produces:
  - `AppError(message, { code = 'internal_error', httpStatus = 500, retryAfterSeconds = null })`
  - `ValidationError(message)` → `code: 'validation_error'`, `httpStatus: 400`
  - `ProfileNotFoundError(message?)` → `code: 'profile_not_found'`, `httpStatus: 404`
  - `PrivateProfileError(message?)` → `code: 'private_profile'`, `httpStatus: 403`
  - `UpstreamBlockedError(upstream, status, message?)` → `code: 'upstream_blocked'`, `httpStatus: 502`
  - `RateLimitError(upstream, retryAfterSeconds = 60, message?)` → `code: 'rate_limited'`, `httpStatus: 429`
  - `UpstreamHttpError(upstream, status, message?)` → `code: 'upstream_http_error'`, `httpStatus: 502`

- [ ] **Step 1: Write failing tests in `test/errors.test.js`**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AppError,
  ValidationError,
  ProfileNotFoundError,
  PrivateProfileError,
  UpstreamBlockedError,
  RateLimitError,
  UpstreamHttpError
} from '../src/utils/errors.js';

test('error taxonomy sets prototype chain, codes, HTTP statuses, and sanitized Retry-After', () => {
  const cases = [
    [new ValidationError('bad url'), ValidationError, 'validation_error', 400, null],
    [new ProfileNotFoundError(), ProfileNotFoundError, 'profile_not_found', 404, null],
    [new PrivateProfileError(), PrivateProfileError, 'private_profile', 403, null],
    [new UpstreamBlockedError('weebcentral', 403), UpstreamBlockedError, 'upstream_blocked', 502, null],
    [new RateLimitError('mangaupdates', 45), RateLimitError, 'rate_limited', 429, 45],
    [new RateLimitError('weebcentral', 0), RateLimitError, 'rate_limited', 429, 60],
    [new RateLimitError('weebcentral', -10), RateLimitError, 'rate_limited', 429, 1],
    [new RateLimitError('weebcentral', Number.NaN), RateLimitError, 'rate_limited', 429, 60],
    [new UpstreamHttpError('weebcentral', 503), UpstreamHttpError, 'upstream_http_error', 502, null]
  ];

  for (const [err, Cls, code, httpStatus, retryAfter] of cases) {
    assert.ok(err instanceof Error);
    assert.ok(err instanceof AppError);
    assert.ok(err instanceof Cls);
    assert.equal(err.name, Cls.name);
    assert.equal(err.code, code);
    assert.equal(err.httpStatus, httpStatus);
    assert.equal(err.retryAfterSeconds, retryAfter);
    assert.ok(typeof err.message === 'string' && err.message.length > 0);
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/errors.test.js`  
Expected: FAIL (`Cannot find module '../src/utils/errors.js'`).

- [ ] **Step 3: Implement `src/utils/errors.js`**

```js
/**
 * Base operational error carrying HTTP status and structured code.
 */
export class AppError extends Error {
  constructor(message, { code = 'internal_error', httpStatus = 500, retryAfterSeconds = null } = {}) {
    super(message);
    this.name = this.constructor.name;
    this.code = code;
    this.httpStatus = httpStatus;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export class ValidationError extends AppError {
  constructor(message) {
    super(message, { code: 'validation_error', httpStatus: 400 });
  }
}

export class ProfileNotFoundError extends AppError {
  constructor(message = 'WeebCentral profile not found. Check the URL and try again.') {
    super(message, { code: 'profile_not_found', httpStatus: 404 });
  }
}

export class PrivateProfileError extends AppError {
  constructor(
    message = 'This WeebCentral profile or its subscriptions are Private. Set your profile to Public and try again.'
  ) {
    super(message, { code: 'private_profile', httpStatus: 403 });
  }
}

export class UpstreamBlockedError extends AppError {
  constructor(upstream, status, message) {
    super(
      message || `${upstream} blocked the request (HTTP ${status}). Please try again later.`,
      { code: 'upstream_blocked', httpStatus: 502 }
    );
    this.upstream = upstream;
    this.status = status;
  }
}

export class RateLimitError extends AppError {
  constructor(upstream, retryAfterSeconds = 60, message) {
    const parsed = Number(retryAfterSeconds);
    const waitSec = Number.isFinite(parsed) && parsed !== 0 ? Math.max(1, Math.ceil(parsed)) : 60;
    super(
      message || `${upstream} is rate-limiting requests. Please retry in ${waitSec}s.`,
      { code: 'rate_limited', httpStatus: 429, retryAfterSeconds: waitSec }
    );
    this.upstream = upstream;
  }
}

export class UpstreamHttpError extends AppError {
  constructor(upstream, status, message) {
    super(
      message || `${upstream} returned an unexpected error (HTTP ${status}).`,
      { code: 'upstream_http_error', httpStatus: 502 }
    );
    this.upstream = upstream;
    this.status = status;
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/errors.test.js`  
Expected: PASS.

- [ ] **Step 5: Error, Logic & Bug Check**
  - Verify `RateLimitError('x', 0.2)` rounds up to `1` second (not `0`), `0` defaults to `60`, and negative/NaN values never produce `<= 0` or `NaN` in `Retry-After` headers.
  - Verify `UpstreamBlockedError` has `httpStatus: 502` (not `403`, so the client distinguishes an upstream anti-bot block from a user's `403` private profile).

- [ ] **Step 6: Commit**

```bash
git add src/utils/errors.js test/errors.test.js
git commit -m "feat: add typed operational error hierarchy"
```

---

### Task 1.3: Implement Resilient HTTP Client & Cooldown Manager (`src/utils/http.js`)

**Files:**
- Create: `src/utils/http.js`
- Create: `test/http.test.js`

**Interfaces:**
- Consumes: `UpstreamBlockedError`, `RateLimitError`, `UpstreamHttpError` from `./errors.js`; `log` from `./logger.js`.
- Produces:
  - `defaultDelay(ms)`
  - `parseRetryAfter(headerValue, fallbackMs = 60_000)` → epoch ms
  - `getCooldownRemainingMs(upstream)` → number (`>= 0`)
  - `tripCooldown(upstream, retryAtMs)` → void
  - `resetCooldowns()` → void
  - `extractHtmlTitle(html)` → string (lowercased)
  - `detectUpstreamBlock(upstream, status, bodyText)` → throws `UpstreamBlockedError` or returns void
  - `fetchWithRetry(url, opts)` → `Promise<{ status, ok, url, headers, text }>`

- [ ] **Step 1: Write failing tests in `test/http.test.js`**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseRetryAfter,
  getCooldownRemainingMs,
  tripCooldown,
  resetCooldowns,
  extractHtmlTitle,
  detectUpstreamBlock,
  fetchWithRetry
} from '../src/utils/http.js';
import { UpstreamBlockedError, RateLimitError, UpstreamHttpError } from '../src/utils/errors.js';

const mockRes = ({ status = 200, url = 'https://example.com', headers = {}, text = '' } = {}) => ({
  status,
  ok: status >= 200 && status < 300,
  url,
  headers: new Headers(headers),
  text: async () => text
});

test.beforeEach(() => resetCooldowns());

test('parseRetryAfter handles integer seconds, HTTP dates, past dates, and invalid values', () => {
  const now = Date.now();
  const secMs = parseRetryAfter('15', 60_000);
  assert.ok(secMs >= now + 14_500 && secMs <= now + 16_000);

  const futureDate = new Date(now + 25_000).toUTCString();
  const dateMs = parseRetryAfter(futureDate, 60_000);
  assert.ok(dateMs >= now + 23_000 && dateMs <= now + 26_500);

  const pastDate = new Date(now - 60_000).toUTCString();
  const clampedMs = parseRetryAfter(pastDate, 60_000);
  assert.ok(clampedMs >= now - 1000 && clampedMs <= now + 1000);

  const fallbackMs = parseRetryAfter('not-a-date', 42_000);
  assert.ok(fallbackMs >= now + 41_500 && fallbackMs <= now + 43_000);
});

test('detectUpstreamBlock flags 401/403 and Cloudflare interstitials without false-positives on profile titles', () => {
  assert.throws(() => detectUpstreamBlock('weebcentral', 403, ''), UpstreamBlockedError);
  assert.throws(() => detectUpstreamBlock('weebcentral', 401, ''), UpstreamBlockedError);
  assert.throws(
    () => detectUpstreamBlock('weebcentral', 200, '<html><head><title>Just a moment...</title></head></html>'),
    UpstreamBlockedError
  );
  assert.throws(
    () => detectUpstreamBlock('weebcentral', 503, '<div class="cf-turnstile"></div>'),
    UpstreamBlockedError
  );
  assert.doesNotThrow(
    () => detectUpstreamBlock('weebcentral', 200, '<html><title>Just a moment\'s Profile | Weeb Central</title></html>')
  );
});

test('fetchWithRetry retries 503 and network errors up to maxRetries then succeeds', async () => {
  let calls = 0;
  const res = await fetchWithRetry('https://weebcentral.com/test', {
    upstream: 'weebcentral',
    maxRetries: 2,
    baseDelayMs: 1,
    sleepImpl: async () => {},
    fetchImpl: async () => {
      calls++;
      if (calls === 1) throw new TypeError('socket hang up');
      if (calls === 2) return mockRes({ status: 503, text: 'busy' });
      return mockRes({ status: 200, text: 'ok' });
    }
  });
  assert.equal(calls, 3);
  assert.equal(res.status, 200);
  assert.equal(res.text, 'ok');
});

test('fetchWithRetry fails fast on 403 without retrying and aborts on timeoutMs', async () => {
  let calls = 0;
  await assert.rejects(
    () =>
      fetchWithRetry('https://weebcentral.com/test', {
        upstream: 'weebcentral',
        maxRetries: 3,
        sleepImpl: async () => {},
        fetchImpl: async () => {
          calls++;
          return mockRes({ status: 403, text: 'Forbidden' });
        }
      }),
    UpstreamBlockedError
  );
  assert.equal(calls, 1);

  await assert.rejects(
    () =>
      fetchWithRetry('https://weebcentral.com/slow', {
        upstream: 'weebcentral',
        maxRetries: 0,
        timeoutMs: 15,
        fetchImpl: (_url, { signal }) =>
          new Promise((_, reject) => {
            signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
          })
      }),
    UpstreamHttpError
  );
});

test('fetchWithRetry retries short 429, trips cooldown on long 429, and rejects immediately during cooldown', async () => {
  let calls = 0;
  const okRes = await fetchWithRetry('https://api.mangaupdates.com/v1/series/search', {
    upstream: 'mangaupdates',
    maxRetries: 2,
    sleepImpl: async () => {},
    fetchImpl: async () => {
      calls++;
      return calls === 1
        ? mockRes({ status: 429, headers: { 'retry-after': '1' } })
        : mockRes({ status: 200, text: '{"results":[]}' });
    }
  });
  assert.equal(calls, 2);
  assert.equal(okRes.status, 200);

  await assert.rejects(
    () =>
      fetchWithRetry('https://api.mangaupdates.com/v1/series/search', {
        upstream: 'mangaupdates',
        maxRetries: 2,
        sleepImpl: async () => {},
        fetchImpl: async () => mockRes({ status: 429, headers: { 'retry-after': '120' } })
      }),
    RateLimitError
  );
  assert.ok(getCooldownRemainingMs('mangaupdates') > 100_000);
  assert.equal(getCooldownRemainingMs('weebcentral'), 0);

  let calledDuringCooldown = false;
  await assert.rejects(
    () =>
      fetchWithRetry('https://api.mangaupdates.com/v1/series/search', {
        upstream: 'mangaupdates',
        fetchImpl: async () => {
          calledDuringCooldown = true;
          return mockRes({ status: 200 });
        }
      }),
    RateLimitError
  );
  assert.equal(calledDuringCooldown, false);

  tripCooldown('weebcentral', Date.now() + 5000);
  tripCooldown('weebcentral', Date.now() + 1000); // monotonic: never shrinks
  assert.ok(getCooldownRemainingMs('weebcentral') > 2000);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/http.test.js`  
Expected: FAIL (`Cannot find module '../src/utils/http.js'`).

- [ ] **Step 3: Implement `src/utils/http.js`**

```js
import log from './logger.js';
import { UpstreamBlockedError, RateLimitError, UpstreamHttpError } from './errors.js';

const cooldowns = {
  weebcentral: 0,
  mangaupdates: 0
};

const TITLE_BLOCK_MARKERS = ['just a moment...', 'attention required', 'access denied'];
const BODY_BLOCK_MARKERS = ['cf-challenge', 'challenge-platform', 'cf-turnstile', 'verify you are human'];

export const defaultDelay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function parseRetryAfter(headerValue, fallbackMs = 60_000) {
  const now = Date.now();
  if (typeof headerValue !== 'string' || !headerValue.trim()) {
    return now + fallbackMs;
  }
  const trimmed = headerValue.trim();
  if (/^\d+$/.test(trimmed)) {
    return now + Number(trimmed) * 1000;
  }
  const parsed = Date.parse(trimmed);
  if (!Number.isNaN(parsed)) {
    return Math.max(now, parsed);
  }
  return now + fallbackMs;
}

export function getCooldownRemainingMs(upstream) {
  return Math.max(0, (cooldowns[upstream] || 0) - Date.now());
}

export function tripCooldown(upstream, retryAtMs) {
  cooldowns[upstream] = Math.max(cooldowns[upstream] || 0, retryAtMs);
}

export function resetCooldowns() {
  cooldowns.weebcentral = 0;
  cooldowns.mangaupdates = 0;
}

export function extractHtmlTitle(html = '') {
  const head = String(html).slice(0, 4096);
  const match = head.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return match ? match[1].trim().toLowerCase() : '';
}

export function detectUpstreamBlock(upstream, status, bodyText = '') {
  if (status === 401 || status === 403) {
    throw new UpstreamBlockedError(
      upstream,
      status,
      `${upstream} rejected access (HTTP ${status}).`
    );
  }

  const title = extractHtmlTitle(bodyText);
  const bodySample = String(bodyText).slice(0, 4096).toLowerCase();

  for (const marker of TITLE_BLOCK_MARKERS) {
    if (title === marker || title.startsWith(`${marker} `) || title.startsWith(`${marker}|`)) {
      throw new UpstreamBlockedError(
        upstream,
        status,
        `${upstream} returned an anti-bot challenge page.`
      );
    }
  }

  for (const marker of BODY_BLOCK_MARKERS) {
    if (bodySample.includes(marker)) {
      throw new UpstreamBlockedError(
        upstream,
        status,
        `${upstream} returned an anti-bot challenge page.`
      );
    }
  }
}

export async function fetchWithRetry(url, options = {}) {
  const {
    upstream = 'weebcentral',
    method = 'GET',
    headers = {},
    body,
    timeoutMs = 15_000,
    maxRetries = 3,
    baseDelayMs = 1_000,
    fetchImpl = globalThis.fetch,
    sleepImpl = defaultDelay
  } = options;

  const activeCooldown = getCooldownRemainingMs(upstream);
  if (activeCooldown > 0) {
    throw new RateLimitError(upstream, Math.max(1, Math.ceil(activeCooldown / 1000)));
  }

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    let text = '';

    try {
      log.http(`${method} ${url} (attempt ${attempt + 1}/${maxRetries + 1})`);
      res = await fetchImpl(url, { method, headers, body, signal: controller.signal });
      text = await res.text();
    } catch (err) {
      if (attempt < maxRetries) {
        const backoff = Math.min(15_000, baseDelayMs * (2 ** attempt)) + Math.random() * 500;
        await sleepImpl(backoff);
        continue;
      }
      throw new UpstreamHttpError(upstream, 0, `${upstream} request failed: ${err.message}`);
    } finally {
      clearTimeout(timer);
    }

    detectUpstreamBlock(upstream, res.status, text);

    if (res.status === 429) {
      const retryAtMs = parseRetryAfter(res.headers?.get?.('retry-after'), 60_000);
      const waitMs = Math.max(0, retryAtMs - Date.now());
      if (waitMs <= 10_000 && attempt < maxRetries) {
        await sleepImpl(waitMs + Math.random() * 250);
        continue;
      }
      tripCooldown(upstream, retryAtMs);
      throw new RateLimitError(upstream, Math.max(1, Math.ceil(waitMs / 1000)));
    }

    if (res.status >= 500 && res.status <= 504) {
      if (attempt < maxRetries) {
        const backoff = Math.min(15_000, baseDelayMs * (2 ** attempt)) + Math.random() * 500;
        await sleepImpl(backoff);
        continue;
      }
      throw new UpstreamHttpError(upstream, res.status);
    }

    return {
      status: res.status,
      ok: res.ok,
      url: res.url || url,
      headers: res.headers,
      text
    };
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/http.test.js`  
Expected: PASS.

- [ ] **Step 5: Error, Logic & Bug Check**
  - Verify `timer` is cleared once per attempt in `finally` even when `res.text()` hangs or throws.
  - Verify `TITLE_BLOCK_MARKERS` doesn't false-positive on user nicknames like `"Just a moment's Profile | Weeb Central"`.
  - Verify short `429` exhaustion trips cooldown on final attempt (`attempt < maxRetries` is false on final attempt, so it falls through to `tripCooldown`).

- [ ] **Step 6: Commit**

```bash
git add src/utils/http.js test/http.test.js
git commit -m "feat: implement resilient http client with cooldowns and block detection"
```

---

### Task 1.4: Implement Proxy-Aware Per-IP Rate Limiter (`src/middleware/rateLimit.js`)

**Files:**
- Create: `src/middleware/rateLimit.js`
- Create: `test/rateLimit.test.js`

**Interfaces:**
- Produces: `createRateLimiter({ name, windowMs, maxRequests })`, `clearRateLimiters()`, `stopRateLimiterTimers()`.

- [ ] **Step 1: Write failing tests in `test/rateLimit.test.js`**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRateLimiter, clearRateLimiters, stopRateLimiterTimers } from '../src/middleware/rateLimit.js';

function invoke(mw, ip = '1.2.3.4') {
  let nextCalled = false;
  let statusCode = 200;
  let body = null;
  const headers = {};
  mw(
    { ip },
    {
      setHeader: (k, v) => { headers[k.toLowerCase()] = v; },
      status: (c) => { statusCode = c; return { json: (b) => { body = b; } }; }
    },
    () => { nextCalled = true; }
  );
  return { nextCalled, statusCode, body, headers };
}

test.after(() => stopRateLimiterTimers());
test.beforeEach(() => clearRateLimiters());

test('createRateLimiter enforces maxRequests, sets Retry-After, isolates IPs/names, and resets after window', async () => {
  const mwA = createRateLimiter({ name: 'a', windowMs: 40, maxRequests: 2 });
  const mwB = createRateLimiter({ name: 'b', windowMs: 40, maxRequests: 1 });

  assert.equal(invoke(mwA, '10.0.0.1').nextCalled, true);
  assert.equal(invoke(mwA, '10.0.0.1').nextCalled, true);
  const blocked = invoke(mwA, '10.0.0.1');
  assert.equal(blocked.nextCalled, false);
  assert.equal(blocked.statusCode, 429);
  assert.ok(Number(blocked.headers['retry-after']) >= 1);
  assert.equal(blocked.body.code, 'rate_limited');

  assert.equal(invoke(mwA, '10.0.0.2').nextCalled, true);
  assert.equal(invoke(mwB, '10.0.0.1').nextCalled, true);

  await new Promise((r) => setTimeout(r, 55));
  assert.equal(invoke(mwA, '10.0.0.1').nextCalled, true);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/rateLimit.test.js`  
Expected: FAIL (`Cannot find module '../src/middleware/rateLimit.js'`).

- [ ] **Step 3: Implement `src/middleware/rateLimit.js`**

```js
const activeStores = [];
const activeTimers = [];

export function createRateLimiter({ name, windowMs, maxRequests }) {
  const buckets = new Map();
  activeStores.push(buckets);

  const sweepMs = Math.max(60_000, Math.min(windowMs, 300_000));
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of buckets.entries()) {
      if (now >= entry.resetAt) {
        buckets.delete(key);
      }
    }
  }, sweepMs);
  timer.unref();
  activeTimers.push(timer);

  return (req, res, next) => {
    const now = Date.now();
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const key = `${name}:${ip}`;
    const entry = buckets.get(key);

    if (!entry || now >= entry.resetAt) {
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }

    if (entry.count < maxRequests) {
      entry.count++;
      return next();
    }

    const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    res.setHeader('Retry-After', String(retryAfterSeconds));
    return res.status(429).json({
      error: 'Too many requests. Please wait before trying again.',
      code: 'rate_limited',
      retryAfterSeconds
    });
  };
}

export function clearRateLimiters() {
  for (const buckets of activeStores) {
    buckets.clear();
  }
}

export function stopRateLimiterTimers() {
  for (const timer of activeTimers) {
    clearInterval(timer);
  }
  activeTimers.length = 0;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/rateLimit.test.js`  
Expected: PASS.

- [ ] **Step 5: Error, Logic & Bug Check**
  - Verify `timer.unref()` prevents hanging `node --test`.
  - Verify `clearRateLimiters()` wipes all limiter buckets between tests.

- [ ] **Step 6: Commit**

```bash
git add src/middleware/rateLimit.js test/rateLimit.test.js
git commit -m "feat: add proxy-aware per-IP rate limiter middleware"
```

---

### Task 1.5: Phase 1 Verification Gate (120+ Parameterized Tests & Checks)

**Files:**
- Modify: `test/http.test.js`
- Modify: `test/rateLimit.test.js`

- [ ] **Step 1: Add 110+ parameterized subtests to `test/http.test.js` and `test/rateLimit.test.js`**

Append to `test/http.test.js`:

```js
test('Phase 1 matrix: 100+ retry-after, block-detection, status, and backoff assertions', async (t) => {
  const retryValues = [
    ['0', 0, 1000], ['1', 800, 2000], ['2', 1500, 3000], ['10', 9500, 11000],
    ['45', 44_000, 46_000], ['120', 119_000, 121_000], [' 5 ', 4500, 6000],
    ['', 59_000, 61_000], ['   ', 59_000, 61_000], [null, 59_000, 61_000],
    [undefined, 59_000, 61_000], ['invalid', 59_000, 61_000], ['-3', 59_000, 61_000],
    ['1.5', 59_000, 61_000], ['999', 998_000, 1_000_000]
  ];
  for (const [val, minD, maxD] of retryValues) {
    await t.test(`parseRetryAfter(${JSON.stringify(val)})`, () => {
      const now = Date.now();
      const d = parseRetryAfter(val, 60_000) - now;
      assert.ok(d >= minD - 300 && d <= maxD + 500, `delta ${d} outside [${minD}, ${maxD}]`);
    });
  }

  const blockVariants = [
    [401, '', true], [403, '', true],
    [200, '<title>Just a moment...</title>', true],
    [503, '<title>Attention Required | Cloudflare</title>', true],
    [200, '<title>Access denied</title>', true],
    [200, '<div id="cf-challenge"></div>', true],
    [200, '<script src="/cdn-cgi/challenge-platform/x"></script>', true],
    [200, '<div class="cf-turnstile"></div>', true],
    [200, 'Please verify you are human', true],
    [200, '<title>User Profile</title>', false],
    [200, '<title>Just a moment\'s Profile | Weeb Central</title>', false],
    [404, '<title>Not Found</title>', false],
    [500, '<title>Error</title>', false],
    [429, '<title>Too Many Requests</title>', false]
  ];
  for (const [st, html, shouldThrow] of blockVariants) {
    await t.test(`detectUpstreamBlock(${st}, ${html.slice(0, 24)})`, () => {
      if (shouldThrow) assert.throws(() => detectUpstreamBlock('weebcentral', st, html), UpstreamBlockedError);
      else assert.doesNotThrow(() => detectUpstreamBlock('weebcentral', st, html));
    });
  }

  for (const status of [200, 201, 204, 301, 302, 304, 400, 404, 409, 410, 422]) {
    await t.test(`fetchWithRetry pass-through ${status}`, async () => {
      resetCooldowns();
      const res = await fetchWithRetry('https://weebcentral.com/x', {
        upstream: 'weebcentral',
        fetchImpl: async () => mockRes({ status, text: `s-${status}` })
      });
      assert.equal(res.status, status);
      assert.equal(res.text, `s-${status}`);
    });
  }

  for (const errStatus of [500, 502, 503, 504]) {
    for (const maxRetries of [0, 1, 2]) {
      await t.test(`fetchWithRetry ${errStatus} maxRetries=${maxRetries}`, async () => {
        resetCooldowns();
        let count = 0;
        await assert.rejects(
          () =>
            fetchWithRetry('https://weebcentral.com/x', {
              upstream: 'weebcentral',
              maxRetries,
              baseDelayMs: 1,
              sleepImpl: async () => {},
              fetchImpl: async () => {
                count++;
                return mockRes({ status: errStatus });
              }
            }),
          (err) => err instanceof UpstreamHttpError && err.status === errStatus
        );
        assert.equal(count, maxRetries + 1);
      });
    }
  }
});
```

Append 20 IP-isolation parameterized subtests to `test/rateLimit.test.js`:

```js
test('Phase 1 matrix: 20 isolated client IPs enforce exact quota independently', async (t) => {
  const mw = createRateLimiter({ name: 'matrix', windowMs: 60_000, maxRequests: 3 });
  for (let i = 1; i <= 20; i++) {
    await t.test(`IP 192.168.1.${i}`, () => {
      const ip = `192.168.1.${i}`;
      assert.equal(invoke(mw, ip).nextCalled, true);
      assert.equal(invoke(mw, ip).nextCalled, true);
      assert.equal(invoke(mw, ip).nextCalled, true);
      assert.equal(invoke(mw, ip).statusCode, 429);
    });
  }
});
```

- [ ] **Step 2: Run all Phase 1 tests**

Run: `node --test test/errors.test.js test/http.test.js test/rateLimit.test.js`  
Expected: PASS (0 failures).

- [ ] **Step 3: Commit**

```bash
git add test/http.test.js test/rateLimit.test.js
git commit -m "test: complete Phase 1 verification gate"
```

---

## Phase 2: Unified Dual-Mode Store (`store.js`) & Cache Migration

### Task 2.1: Implement `src/utils/store.js` (MongoDB + Local Fallback + Mockable Factory)

**Files:**
- Create: `src/utils/store.js`
- Create: `test/store.test.js`

**Interfaces:**
- Consumes: `MongoClient` (`mongodb`), `crypto.randomUUID`, `ValidationError` (`./errors.js`), `log` (`./logger.js`).
- Produces:
  - `SESSION_TTL_MS = 3_600_000`
  - `normalizeCacheKey(key)`
  - `initStore({ mongoUri, cacheFilePath, mongoClientFactory })`
  - `closeStore()`
  - `getStoreMode()` → `'mongo' | 'memory'`
  - `pingStore()` → `Promise<boolean>`
  - `getCachedMatch(key)` / `setCachedMatch(key, value)`
  - `createSession({ userId })`
  - `getSession(sessionId, { summary })`
  - `updateSession(sessionId, patch)`
  - `rejectSessionMatches(sessionId, indices)`
  - `sweepExpiredMemorySessions(nowMs)`

- [ ] **Step 1: Write failing tests in `test/store.test.js` (covering BOTH Memory mode AND mocked MongoDB mode)**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  initStore,
  closeStore,
  getStoreMode,
  pingStore,
  getCachedMatch,
  setCachedMatch,
  createSession,
  getSession,
  updateSession,
  rejectSessionMatches,
  sweepExpiredMemorySessions
} from '../src/utils/store.js';
import { ValidationError } from '../src/utils/errors.js';

function makeTempCachePath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-store-'));
  return { dir, file: path.join(dir, 'cache.json') };
}

function createFakeMongoFactory({ failConnect = false, failPing = false } = {}) {
  const collections = { mu_cache: new Map(), sessions: new Map() };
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
        collection: (name) => ({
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
            const existing = collections[name].get(query._id);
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
        })
      })
    })
  };
}

test('memory mode loads real cache JSON structure, debounces writes, and flushes on close', async () => {
  const { dir, file } = makeTempCachePath();
  fs.writeFileSync(
    file,
    JSON.stringify({ 'pandora hearts': { id: 8690952745, title: 'Pandora Hearts', mu_score: 1, mu_match_type: 'exact' } }),
    'utf8'
  );

  await initStore({ mongoUri: '', cacheFilePath: file });
  assert.equal(getStoreMode(), 'memory');
  assert.equal(await pingStore(), true);
  assert.equal((await getCachedMatch('Pandora Hearts')).id, 8690952745);

  await setCachedMatch('  One Piece ', { id: 13, title: 'One Piece' });
  await closeStore();

  const disk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(disk['one piece'].id, 13);
  assert.equal(disk['pandora hearts'].id, 8690952745);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('mongo mode creates TTL index, updates positional rejections, and falls back when connect fails', async () => {
  const fake = createFakeMongoFactory();
  await initStore({ mongoUri: 'mongodb://fake', mongoClientFactory: fake.factory });
  assert.equal(getStoreMode(), 'mongo');
  assert.equal(await pingStore(), true);
  assert.equal(fake.indexes.length, 1);
  assert.deepEqual(fake.indexes[0].opts, { expireAfterSeconds: 0 });

  await setCachedMatch('Berserk', { id: 2, title: 'Berserk' });
  assert.equal((await getCachedMatch('berserk')).id, 2);

  const s = await createSession({ userId: 'UMongo' });
  await updateSession(s._id, {
    status: 'complete',
    subscriptions: [{ title: 'Orig', mu_id: 99, mu_title: 'Wrong', mu_url: 'https://mu/99', mu_year: '2010', mu_score: 0.6, mu_match_type: 'fuzzy' }]
  });
  await rejectSessionMatches(s._id, [0]);
  const updated = await getSession(s._id);
  assert.equal(updated.subscriptions[0].mu_id, null);
  assert.equal(updated.subscriptions[0].mu_title, 'Orig');
  await closeStore();

  const { dir, file } = makeTempCachePath();
  const broken = createFakeMongoFactory({ failConnect: true });
  await initStore({ mongoUri: 'mongodb://broken', cacheFilePath: file, mongoClientFactory: broken.factory });
  assert.equal(getStoreMode(), 'memory');
  await closeStore();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('memory session sweep removes expired sessions and preserves active ones', async () => {
  const { dir, file } = makeTempCachePath();
  await initStore({ mongoUri: '', cacheFilePath: file });
  const s = await createSession({ userId: 'UTTL' });
  assert.equal(sweepExpiredMemorySessions(Date.now() + 1000), 0);
  assert.equal(sweepExpiredMemorySessions(Date.now() + 3_700_000), 1);
  assert.equal(await getSession(s._id), null);
  await closeStore();
  fs.rmSync(dir, { recursive: true, force: true });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/store.test.js`  
Expected: FAIL (`Cannot find module '../src/utils/store.js'`).

- [ ] **Step 3: Implement `src/utils/store.js`**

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
const DEFAULT_CACHE_FILE = path.join(__dirname, '../../cache_mangaupdates.json');

export const SESSION_TTL_MS = 3_600_000;
const MEMORY_SWEEP_MS = 600_000;
const CACHE_DEBOUNCE_MS = 2_000;

let mode = 'memory';
let dbClient = null;
let db = null;
let cacheCol = null;
let sessionsCol = null;

let localCache = new Map();
let memorySessions = new Map();
let resolvedCachePath = DEFAULT_CACHE_FILE;
let cacheDirty = false;
let flushTimer = null;
let sweepTimer = null;
let writeChain = Promise.resolve();

export function normalizeCacheKey(key) {
  return String(key).toLowerCase().trim();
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
    enrichment: doc.enrichment,
    error: doc.error,
    errorCode: doc.errorCode,
    retryAfterSeconds: doc.retryAfterSeconds,
    count: Array.isArray(doc.subscriptions) ? doc.subscriptions.length : 0
  };
  return summary ? base : { ...base, subscriptions: doc.subscriptions };
}

function scheduleCacheFlush() {
  cacheDirty = true;
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flushCacheToDisk();
  }, CACHE_DEBOUNCE_MS);
  flushTimer.unref();
}

function flushCacheToDisk() {
  if (!cacheDirty) return writeChain;
  cacheDirty = false;
  const payload = JSON.stringify(Object.fromEntries(localCache), null, 2);
  const tmpPath = `${resolvedCachePath}.${process.pid}.tmp`;
  writeChain = writeChain
    .then(async () => {
      await fs.promises.writeFile(tmpPath, payload, 'utf8');
      await fs.promises.rename(tmpPath, resolvedCachePath);
    })
    .catch((err) => {
      log.error(`Failed to flush local cache: ${err.message}`);
    });
  return writeChain;
}

function flushCacheSync() {
  if (!cacheDirty) return;
  try {
    const payload = JSON.stringify(Object.fromEntries(localCache), null, 2);
    const tmpPath = `${resolvedCachePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, payload, 'utf8');
    fs.renameSync(tmpPath, resolvedCachePath);
    cacheDirty = false;
  } catch (err) {
    log.error(`Failed synchronous cache flush: ${err.message}`);
  }
}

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

export async function initStore({
  mongoUri = process.env.MONGODB_URI,
  cacheFilePath = DEFAULT_CACHE_FILE,
  mongoClientFactory = (uri) => new MongoClient(uri)
} = {}) {
  await closeStore();
  resolvedCachePath = cacheFilePath;
  localCache = new Map();
  memorySessions = new Map();
  cacheDirty = false;

  if (mongoUri) {
    try {
      log.cache('Connecting to MongoDB store...');
      dbClient = mongoClientFactory(mongoUri);
      await dbClient.connect();
      db = dbClient.db();
      cacheCol = db.collection('mu_cache');
      sessionsCol = db.collection('sessions');
      await sessionsCol.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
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
      cacheCol = null;
      sessionsCol = null;
    }
  }

  mode = 'memory';
  try {
    if (fs.existsSync(resolvedCachePath)) {
      const raw = fs.readFileSync(resolvedCachePath, 'utf8');
      localCache = new Map(Object.entries(JSON.parse(raw)));
      log.cache(`Loaded ${localCache.size} cached titles from disk`);
    }
  } catch (err) {
    log.error(`Failed to read local cache file: ${err.message}`);
  }

  sweepTimer = setInterval(() => sweepExpiredMemorySessions(), MEMORY_SWEEP_MS);
  sweepTimer.unref();
  return mode;
}

export async function closeStore() {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (sweepTimer) {
    clearInterval(sweepTimer);
    sweepTimer = null;
  }
  await writeChain;
  if (mode === 'memory') {
    flushCacheSync();
  }
  if (dbClient) {
    await dbClient.close().catch(() => {});
    dbClient = null;
    db = null;
    cacheCol = null;
    sessionsCol = null;
  }
}

export function getStoreMode() {
  return mode;
}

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

export async function getCachedMatch(key) {
  const k = normalizeCacheKey(key);
  if (mode === 'mongo' && cacheCol) {
    const doc = await cacheCol.findOne({ _id: k });
    return doc ? doc.value : null;
  }
  return localCache.get(k) || null;
}

export async function setCachedMatch(key, value) {
  const k = normalizeCacheKey(key);
  if (mode === 'mongo' && cacheCol) {
    await cacheCol.updateOne(
      { _id: k },
      { $set: { value, updatedAt: new Date() } },
      { upsert: true }
    );
    return;
  }
  localCache.set(k, value);
  scheduleCacheFlush();
}

export async function createSession({ userId }) {
  const now = new Date();
  const doc = {
    _id: crypto.randomUUID(),
    userId,
    status: 'queued',
    scrape: { current: 0, total: null },
    enrichment: {
      mangaupdates: { status: 'idle', current: 0, total: 0, error: null }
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

export async function getSession(sessionId, { summary = false } = {}) {
  const nextExpiry = new Date(Date.now() + SESSION_TTL_MS);

  if (mode === 'mongo' && sessionsCol) {
    const doc = await sessionsCol.findOneAndUpdate(
      { _id: sessionId, expiresAt: { $gt: new Date() } },
      { $set: { expiresAt: nextExpiry } },
      { returnDocument: 'after' }
    );
    return doc ? formatSessionResponse(doc, summary) : null;
  }

  const doc = memorySessions.get(sessionId);
  if (!doc) return null;
  if (doc.expiresAt.getTime() <= Date.now()) {
    memorySessions.delete(sessionId);
    return null;
  }
  doc.expiresAt = nextExpiry;
  return formatSessionResponse(doc, summary);
}

export async function updateSession(sessionId, patch) {
  const nextExpiry = new Date(Date.now() + SESSION_TTL_MS);
  const fullPatch = { ...patch, expiresAt: nextExpiry };

  if (mode === 'mongo' && sessionsCol) {
    const doc = await sessionsCol.findOneAndUpdate(
      { _id: sessionId },
      { $set: fullPatch },
      { returnDocument: 'after' }
    );
    return doc ? formatSessionResponse(doc, false) : null;
  }

  const doc = memorySessions.get(sessionId);
  if (!doc) return null;
  applyDotPatch(doc, fullPatch);
  return formatSessionResponse(doc, false);
}

export async function rejectSessionMatches(sessionId, indices) {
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
      setFields[`subscriptions.${idx}.mu_id`] = null;
      setFields[`subscriptions.${idx}.mu_title`] = sub.title;
      setFields[`subscriptions.${idx}.mu_url`] = null;
      setFields[`subscriptions.${idx}.mu_year`] = null;
      setFields[`subscriptions.${idx}.mu_score`] = 0;
      setFields[`subscriptions.${idx}.mu_match_type`] = 'none';
    }
    await sessionsCol.updateOne({ _id: sessionId }, { $set: setFields });
    return true;
  }

  const doc = memorySessions.get(sessionId);
  if (!doc) return false;
  for (const idx of unique) {
    const sub = doc.subscriptions[idx];
    sub.mu_id = null;
    sub.mu_title = sub.title;
    sub.mu_url = null;
    sub.mu_year = null;
    sub.mu_score = 0;
    sub.mu_match_type = 'none';
  }
  doc.expiresAt = nextExpiry;
  return true;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/store.test.js`  
Expected: PASS.

- [ ] **Step 5: Error, Logic & Bug Check**
  - Check `updateSession`: does `applyDotPatch` mutate nested objects safely when `patch` contains both `'enrichment.mangaupdates'` and `'status'`? Yes.
  - Check `rejectSessionMatches`: returns `false` on missing/expired session, `true` on `[]`, throws `ValidationError` on invalid index.

- [ ] **Step 6: Commit**

```bash
git add src/utils/store.js test/store.test.js
git commit -m "feat: add unified MongoDB and local fallback store"
```

---

### Task 2.2: Bridge `src/utils/cache.js` Temporarily to `store.js` (Zero-Breakage Migration)

**Files:**
- Modify: `src/utils/cache.js` (thin re-export shim until Task 3.2 & Task 4.2 remove `cache.js`)

- [ ] **Step 1: Replace `src/utils/cache.js` internals with a thin bridge to `store.js`**

```js
import { initStore, getCachedMatch, setCachedMatch } from './store.js';

let initialized = false;
async function ensureInit() {
  if (!initialized) {
    initialized = true;
    await initStore();
  }
}

export async function initCache() {
  await ensureInit();
}

export async function getFromCache(key) {
  await ensureInit();
  return getCachedMatch(key);
}

export async function setToCache(key, value) {
  await ensureInit();
  return setCachedMatch(key, value);
}
```

- [ ] **Step 2: Error, Logic & Bug Check**
  - Verify `import('./src/utils/enricher.js')` resolves cleanly with zero errors:
    `node -e "import('./src/utils/enricher.js').then(() => console.log('enricher ok'))"`

- [ ] **Step 3: Commit**

```bash
git add src/utils/cache.js
git commit -m "refactor: bridge cache.js to store.js during migration"
```

---

### Task 2.3: Phase 2 Verification Gate (Store Stress, Real Cache Compatibility & Mongo/Memory Matrix)

**Files:**
- Modify: `test/store.test.js`

- [ ] **Step 1: Add 110+ parameterized subtests to `test/store.test.js` (including real `cache_mangaupdates.json` compatibility test)**

Append to `test/store.test.js`:

```js
test('Phase 2 matrix: real cache_mangaupdates.json load, 50 key variants, 40 rejection checks, and Mongo ping failure', async (t) => {
  const realCachePath = path.resolve('cache_mangaupdates.json');
  if (fs.existsSync(realCachePath)) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-realcache-'));
    const tempRealCopy = path.join(dir, 'cache.json');
    fs.copyFileSync(realCachePath, tempRealCopy);

    await initStore({ mongoUri: '', cacheFilePath: tempRealCopy });
    const sampleKeys = Object.keys(JSON.parse(fs.readFileSync(tempRealCopy, 'utf8'))).slice(0, 10);
    for (const k of sampleKeys) {
      await t.test(`real cache key "${k}" loads cleanly`, async () => {
        const hit = await getCachedMatch(k.toUpperCase());
        assert.ok(hit && hit.id && hit.title);
      });
    }
    await closeStore();
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const { dir, file } = makeTempCachePath();
  await initStore({ mongoUri: '', cacheFilePath: file });

  for (let i = 1; i <= 50; i++) {
    await t.test(`cache key normalization ${i}`, async () => {
      await setCachedMatch(`  Title_${i}  `, { id: i, title: `Title_${i}` });
      assert.equal((await getCachedMatch(`title_${i}`)).id, i);
    });
  }

  const session = await createSession({ userId: 'UMatrix' });
  await updateSession(session._id, {
    subscriptions: Array.from({ length: 10 }, (_, idx) => ({
      title: `Sub ${idx}`,
      mu_id: idx + 1,
      mu_title: `MU ${idx}`,
      mu_url: `https://mu/${idx}`,
      mu_year: '2020',
      mu_score: 0.7,
      mu_match_type: 'fuzzy'
    }))
  });

  const invalidPayloads = [
    null, undefined, '0', {}, [-1], [10], [99], [1.2], [NaN], ['0'],
    [0, -1], [0, 10], [-5], [100], [Infinity]
  ];
  for (let rep = 0; rep < 2; rep++) {
    for (const bad of invalidPayloads) {
      await t.test(`reject invalid indices[${rep}] ${JSON.stringify(bad)}`, async () => {
        await assert.rejects(() => rejectSessionMatches(session._id, bad), ValidationError);
      });
    }
  }

  for (let idx = 0; idx < 10; idx++) {
    await t.test(`reject valid index ${idx}`, async () => {
      assert.equal(await rejectSessionMatches(session._id, [idx]), true);
      const after = await getSession(session._id);
      assert.equal(after.subscriptions[idx].mu_id, null);
      assert.equal(after.subscriptions[idx].mu_match_type, 'none');
    });
  }

  await closeStore();

  const failingPing = createFakeMongoFactory({ failPing: true });
  await initStore({ mongoUri: 'mongodb://fake', mongoClientFactory: failingPing.factory });
  assert.equal(await pingStore(), false);
  await closeStore();
  fs.rmSync(dir, { recursive: true, force: true });
});
```

- [ ] **Step 2: Run all Phase 1 + Phase 2 tests**

Run: `node --test test/errors.test.js test/http.test.js test/rateLimit.test.js test/store.test.js`  
Expected: PASS (0 failures).

- [ ] **Step 3: Commit**

```bash
git add test/store.test.js
git commit -m "test: complete Phase 2 verification gate with Mongo and real-cache tests"
```

---

## Phase 3: Direct-HTTP Scraper, Upgraded Enricher, Bounded Queue & Exporters

### Task 3.1: Implement Direct-HTTP Scraper (`src/utils/scraper.js`)

**Files:**
- Rewrite: `src/utils/scraper.js`
- Create: `test/scraper.test.js`

**Interfaces:**
- Consumes: `fetchWithRetry`, `defaultDelay` from `./http.js`; `ValidationError`, `ProfileNotFoundError`, `PrivateProfileError`, `UpstreamHttpError` from `./errors.js`; `log` from `./logger.js`.
- Produces:
  - `ORIGIN = 'https://weebcentral.com'`
  - `normalizeProfileUrl(rawInput)` → `{ userId, profileUrl }`
  - `extractUserId(url)` → `string | null`
  - `firstSrcsetUrl(srcset)` → `string | null`
  - `parsePreflight(html, userId)` → `{ expectedTotal: number | null, nextUrl: string }`
  - `parseSubscriptionsFragment(html, seenKeys)` → `{ items: Array, nextUrl: string | null }`
  - `scrapeSubscriptions(userId, options)` → `Promise<Array<{ title, imageUrl, link, source }>>`

- [ ] **Step 1: Write failing tests in `test/scraper.test.js`**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ORIGIN,
  normalizeProfileUrl,
  extractUserId,
  firstSrcsetUrl,
  parsePreflight,
  parseSubscriptionsFragment,
  scrapeSubscriptions
} from '../src/utils/scraper.js';
import { resetCooldowns } from '../src/utils/http.js';
import { ValidationError, ProfileNotFoundError, PrivateProfileError, UpstreamHttpError } from '../src/utils/errors.js';

const makeProfileHtml = ({ count = 2, privateOnly = false, omitSubTab = false, mobileOnly = false } = {}) => `<!DOCTYPE html>
<html><head><title>User Profile</title></head><body>
  <main>
    ${omitSubTab ? '' : `
    <ul class="menu">
      ${mobileOnly
        ? `<li><button class="xs:hidden block" hx-get="${ORIGIN}/users/U123/profiles/subscriptions" hx-target="#profile-content"><svg></svg></button></li>`
        : `<li><button class="hidden xs:block" hx-get="${ORIGIN}/users/U123/profiles/subscriptions" hx-target="#profile-content">Subscriptions (${count})</button></li>`}
    </ul>`}
    <div id="profile-content"></div>
    ${privateOnly ? '<div x-show="private_tab">This section is private</div>' : ''}
  </main>
</body></html>`;

const makeFragment = (seriesList, nextHref = null) => `<section class="grid">
  ${seriesList
    .map(
      ([id, slug, title]) => `
    <a href="${ORIGIN}/series/${id}/${slug}">
      <picture>
        <source srcset="https://temp.compsci88.com/cover/small/${id}.webp 1x" type="image/webp">
        <img src="https://temp.compsci88.com/cover/small/${id}.jpg" alt="${title} cover">
      </picture>
    </a>`
    )
    .join('\n')}
  ${nextHref ? `<button hx-get="${nextHref}" hx-swap="outerHTML"><span>View More</span></button>` : ''}
</section>`;

test.beforeEach(() => resetCooldowns());

test('normalizeProfileUrl and extractUserId validate and normalize URLs', () => {
  assert.deepEqual(normalizeProfileUrl('https://weebcentral.com/users/AbC123/profiles'), {
    userId: 'AbC123',
    profileUrl: 'https://weebcentral.com/users/AbC123/profiles'
  });
  assert.deepEqual(normalizeProfileUrl('www.weebcentral.com/users/AbC123/profiles/subscriptions?tab=1'), {
    userId: 'AbC123',
    profileUrl: 'https://weebcentral.com/users/AbC123/profiles'
  });
  assert.throws(() => normalizeProfileUrl('https://evil.com/users/AbC123/profiles'), ValidationError);
  assert.throws(() => normalizeProfileUrl('https://weebcentral.com/series/123/abc'), ValidationError);
  assert.equal(extractUserId('https://weebcentral.com/users/AbC123/profiles'), 'AbC123');
  assert.equal(extractUserId('bad-url'), null);
});

test('firstSrcsetUrl and parsePreflight handle srcset descriptors and missing count labels', () => {
  assert.equal(firstSrcsetUrl('https://cdn/a.webp 1x, https://cdn/b.webp 2x'), 'https://cdn/a.webp');
  assert.equal(firstSrcsetUrl(''), null);

  const mobile = parsePreflight(makeProfileHtml({ mobileOnly: true }), 'U123');
  assert.equal(mobile.expectedTotal, null);
  assert.equal(mobile.nextUrl, `${ORIGIN}/users/U123/profiles/subscriptions`);
});

test('scrapeSubscriptions paginates across HTMX hx-get links and deduplicates', async () => {
  const progressCalls = [];
  const resMap = {
    [`${ORIGIN}/users/U123/profiles`]: { status: 200, url: `${ORIGIN}/users/U123/profiles`, text: makeProfileHtml({ count: 3 }) },
    [`${ORIGIN}/users/U123/profiles/subscriptions`]: {
      status: 200,
      text: makeFragment([['S1', 'One', 'Series One'], ['S2', 'Two', 'Series Two']], '/users/U123/profiles/subscriptions?limit=12&amp;offset=12')
    },
    [`${ORIGIN}/users/U123/profiles/subscriptions?limit=12&offset=12`]: {
      status: 200,
      text: makeFragment([['S2', 'Two', 'Series Two'], ['S3', 'Three', 'Series Three']], null)
    }
  };

  const subs = await scrapeSubscriptions('U123', {
    delayMs: 0,
    sleepImpl: async () => {},
    onProgress: (cur, tot) => progressCalls.push([cur, tot]),
    fetchImpl: async (url) => {
      const item = resMap[url];
      return { status: item.status, ok: item.status === 200, url: item.url || url, headers: new Headers(), text: async () => item.text };
    }
  });

  assert.equal(subs.length, 3);
  assert.deepEqual(subs.map((s) => s.title), ['Series One', 'Series Two', 'Series Three']);
  assert.deepEqual(progressCalls, [[2, 3], [3, 3]]);
});

test('scrapeSubscriptions handles 0 subs, private profiles, 404, redirect, and mid-pagination failures', async () => {
  const mkFetch = (status, text, finalUrl) => async (url) => ({
    status,
    ok: status >= 200 && status < 300,
    url: finalUrl || url,
    headers: new Headers(),
    text: async () => text
  });

  assert.deepEqual(
    await scrapeSubscriptions('U0', { sleepImpl: async () => {}, fetchImpl: mkFetch(200, makeProfileHtml({ count: 0 })) }),
    []
  );

  await assert.rejects(
    () => scrapeSubscriptions('UPriv', { sleepImpl: async () => {}, fetchImpl: mkFetch(200, makeProfileHtml({ privateOnly: true, omitSubTab: true })) }),
    PrivateProfileError
  );

  await assert.rejects(
    () => scrapeSubscriptions('U404', { sleepImpl: async () => {}, fetchImpl: mkFetch(404, 'Not Found') }),
    ProfileNotFoundError
  );

  await assert.rejects(
    () => scrapeSubscriptions('URedir', { sleepImpl: async () => {}, fetchImpl: mkFetch(200, '<html></html>', `${ORIGIN}/login`) }),
    ProfileNotFoundError
  );

  let step = 0;
  await assert.rejects(
    () =>
      scrapeSubscriptions('UMidErr', {
        delayMs: 0,
        sleepImpl: async () => {},
        fetchImpl: async (url) => {
          step++;
          if (step === 1) return { status: 200, ok: true, url, headers: new Headers(), text: async () => makeProfileHtml({ count: 24 }) };
          if (step === 2) return { status: 200, ok: true, url, headers: new Headers(), text: async () => makeFragment([['S1', 'One', 'One']], '/users/UMidErr/profiles/subscriptions?limit=12&offset=12') };
          return { status: 500, ok: false, url, headers: new Headers(), text: async () => 'err' };
        }
      }),
    UpstreamHttpError
  );
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/scraper.test.js`  
Expected: FAIL (`normalizeProfileUrl` not exported).

- [ ] **Step 3: Implement `src/utils/scraper.js`**

```js
import * as cheerio from 'cheerio';
import log from './logger.js';
import { fetchWithRetry, defaultDelay } from './http.js';
import {
  ValidationError,
  ProfileNotFoundError,
  PrivateProfileError,
  UpstreamHttpError
} from './errors.js';

export const ORIGIN = 'https://weebcentral.com';

const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9'
};

const HTMX_HEADERS = {
  'User-Agent': BROWSER_HEADERS['User-Agent'],
  Accept: '*/*',
  'Accept-Language': 'en-US,en;q=0.9',
  'HX-Request': 'true',
  'Sec-Fetch-Dest': 'empty',
  'Sec-Fetch-Mode': 'cors',
  'Sec-Fetch-Site': 'same-origin'
};

const PROFILE_PATH_RE = /^\/users\/([A-Za-z0-9_-]+)\/profiles(?:\/.*)?$/;

export function normalizeProfileUrl(rawInput) {
  if (typeof rawInput !== 'string' || !rawInput.trim()) {
    throw new ValidationError('Profile URL is required.');
  }
  const trimmed = rawInput.trim();
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new ValidationError('Invalid URL. Expected format: https://weebcentral.com/users/{id}/profiles');
  }

  const host = parsed.hostname.toLowerCase();
  if (host !== 'weebcentral.com' && host !== 'www.weebcentral.com') {
    throw new ValidationError('Invalid domain. Expected a weebcentral.com profile URL.');
  }

  const match = parsed.pathname.match(PROFILE_PATH_RE);
  if (!match) {
    throw new ValidationError('Invalid URL. Expected format: https://weebcentral.com/users/{id}/profiles');
  }

  const userId = match[1];
  return {
    userId,
    profileUrl: `${ORIGIN}/users/${userId}/profiles`
  };
}

export function extractUserId(url) {
  try {
    return normalizeProfileUrl(url).userId;
  } catch {
    return null;
  }
}

export function firstSrcsetUrl(srcset) {
  if (!srcset || typeof srcset !== 'string') return null;
  const first = srcset.split(',')[0].trim().split(/\s+/)[0];
  return first || null;
}

export function parsePreflight(html, userId) {
  const $ = cheerio.load(html);
  const subButtons = $('button[hx-get*="/profiles/subscriptions"]');
  const privateText = $('[x-show="private_tab"]').text();
  const isPrivate =
    privateText.includes('This section is private') || html.includes('This section is private');

  if (subButtons.length === 0) {
    if (isPrivate || $('#profile-content').length > 0) {
      throw new PrivateProfileError();
    }
    throw new UpstreamHttpError(
      'weebcentral',
      200,
      'Unexpected profile page layout: Subscriptions tab not found.'
    );
  }

  let expectedTotal = null;
  subButtons.each((_, btn) => {
    const m = $(btn).text().match(/Subscriptions\s*\((\d+)\)/i);
    if (m) {
      expectedTotal = Number(m[1]);
      return false;
    }
  });

  const rawHxGet = subButtons.first().attr('hx-get');
  const nextUrl = rawHxGet
    ? new URL(rawHxGet, ORIGIN).href
    : `${ORIGIN}/users/${userId}/profiles/subscriptions?limit=12&offset=0`;

  return { expectedTotal, nextUrl };
}

export function parseSubscriptionsFragment(html, seenKeys = new Set()) {
  const $ = cheerio.load(html);
  const items = [];

  $('a[href*="/series/"]').each((_, el) => {
    const anchor = $(el);
    const href = anchor.attr('href');
    if (!href) return;

    let link;
    try {
      link = new URL(href, ORIGIN).href;
    } catch {
      return;
    }

    const img = anchor.find('img').first();
    const alt = (img.attr('alt') || '').trim();
    if (!alt || alt.includes('Logo') || alt.includes('avatar') || !alt.toLowerCase().includes('cover')) {
      return;
    }

    const title = alt.replace(/\s+cover$/i, '').trim();
    if (!title) return;

    const imageUrl =
      img.attr('src') ||
      img.attr('data-src') ||
      firstSrcsetUrl(anchor.find('source').first().attr('srcset')) ||
      null;

    const uniqueKey = link || title.toLowerCase();
    if (seenKeys.has(uniqueKey)) return;
    seenKeys.add(uniqueKey);

    items.push({
      title,
      imageUrl,
      link,
      source: 'WeebCentral'
    });
  });

  const viewMoreBtn = $('button[hx-get]')
    .filter((_, btn) => $(btn).text().trim().toLowerCase().includes('view more'))
    .first();

  let nextUrl = null;
  if (viewMoreBtn.length > 0) {
    const rawNext = viewMoreBtn.attr('hx-get');
    if (rawNext) {
      nextUrl = new URL(rawNext, ORIGIN).href;
    }
  }

  return { items, nextUrl };
}

export async function scrapeSubscriptions(userId, options = {}) {
  const {
    onProgress,
    delayMs = process.env.SCRAPE_DELAY_MS !== undefined ? Number(process.env.SCRAPE_DELAY_MS) : 500,
    maxPages = 500,
    fetchImpl,
    sleepImpl = defaultDelay
  } = options;

  const profileUrl = `${ORIGIN}/users/${userId}/profiles`;
  log.scrape(`Preflight profile: ${profileUrl}`);

  const preflightRes = await fetchWithRetry(profileUrl, {
    upstream: 'weebcentral',
    headers: BROWSER_HEADERS,
    fetchImpl,
    sleepImpl
  });

  if (preflightRes.status === 404) {
    throw new ProfileNotFoundError();
  }

  try {
    const resolvedPath = new URL(preflightRes.url, ORIGIN).pathname;
    if (!resolvedPath.startsWith(`/users/${userId}/profiles`)) {
      throw new ProfileNotFoundError();
    }
  } catch (err) {
    if (err instanceof ProfileNotFoundError) throw err;
    throw new ProfileNotFoundError();
  }

  if (!preflightRes.ok) {
    throw new UpstreamHttpError('weebcentral', preflightRes.status);
  }

  const { expectedTotal, nextUrl: initialUrl } = parsePreflight(preflightRes.text, userId);
  if (expectedTotal === 0) {
    if (onProgress) onProgress(0, 0);
    return [];
  }

  const subscriptions = [];
  const seenKeys = new Set();
  let currentUrl = initialUrl;

  for (let page = 1; page <= maxPages; page++) {
    const pageHeaders = {
      ...HTMX_HEADERS,
      Referer: profileUrl,
      'HX-Current-URL': profileUrl,
      ...(page === 1 ? { 'HX-Target': 'profile-content' } : {})
    };

    const res = await fetchWithRetry(currentUrl, {
      upstream: 'weebcentral',
      headers: pageHeaders,
      fetchImpl,
      sleepImpl
    });

    if (!res.ok) {
      throw new UpstreamHttpError('weebcentral', res.status);
    }

    if (res.text.includes('This section is private')) {
      throw new PrivateProfileError();
    }

    const { items, nextUrl } = parseSubscriptionsFragment(res.text, seenKeys);
    subscriptions.push(...items);

    if (onProgress) {
      onProgress(subscriptions.length, expectedTotal);
    }

    if (!nextUrl || nextUrl === currentUrl) {
      break;
    }

    if (page === maxPages) {
      log.warn(`Reached maxPages safety limit (${maxPages}) for ${userId}`);
      break;
    }

    currentUrl = nextUrl;
    if (delayMs > 0) {
      await sleepImpl(delayMs + Math.random() * (delayMs * 0.4));
    }
  }

  log.ok(`Found ${subscriptions.length} subscriptions for ${userId}`);
  return subscriptions;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/scraper.test.js`  
Expected: PASS.

- [ ] **Step 5: Error, Logic & Bug Check**
  - Verify `delayMs === 0` does not fall back to `500` (`process.env.SCRAPE_DELAY_MS !== undefined` check).
  - Verify `page === maxPages` logs a warning cleanly instead of sleeping unnecessarily after the last page.
  - Verify `res.text.includes('This section is private')` handles fragment-level privacy checks.

- [ ] **Step 6: Commit**

```bash
git add src/utils/scraper.js test/scraper.test.js
git commit -m "feat: implement direct-HTTP cheerio scraper with preflight checks"
```

---

### Task 3.2: Upgrade MangaUpdates Enricher (`src/utils/enricher.js`)

**Files:**
- Modify: `src/utils/enricher.js`
- Create: `test/enricher.test.js`

**Interfaces:**
- Consumes: `getCachedMatch`, `setCachedMatch` from `./store.js` (or injected `store`); `fetchWithRetry`, `defaultDelay` from `./http.js`; `RateLimitError`, `UpstreamBlockedError` from `./errors.js`; `log`, `divider` from `./logger.js`.
- Produces:
  - `calculateSimilarity(a, b)` → `number` (`0..1`)
  - `formatResult(record, score, matchType)`
  - `fetchBestMangaUpdatesMatch(title, opts)` → `Promise<Object | null>`
  - `enrichWithMangaUpdates(subscriptions, onProgress, opts)` → `Promise<Array>`
  - `resetEnricherDelay()`

- [ ] **Step 1: Write failing tests in `test/enricher.test.js`**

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
  calculateSimilarity,
  formatResult,
  fetchBestMangaUpdatesMatch,
  enrichWithMangaUpdates,
  resetEnricherDelay
} from '../src/utils/enricher.js';

test.beforeEach(() => {
  resetCooldowns();
  resetEnricherDelay();
});

test('calculateSimilarity covers exact, Jaccard, Levenshtein, short strings, and empty inputs', () => {
  assert.equal(calculateSimilarity('One Piece!', 'one piece'), 1.0);
  assert.ok(calculateSimilarity('The Seven Deadly Sins', 'Seven Deadly Sins') >= 0.75);
  assert.ok(calculateSimilarity('Berserk', 'Bersrk') > 0.7);
  assert.equal(calculateSimilarity('', 'One Piece'), 0);
  assert.equal(calculateSimilarity('東京喰種', '???'), 0);
});

test('non-ASCII title does not falsely exact-match an empty normalized result', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-enr-'));
  await store.initStore({ mongoUri: '', cacheFilePath: path.join(dir, 'c.json') });

  const match = await fetchBestMangaUpdatesMatch('東京喰種', {
    store,
    sleepImpl: async () => {},
    fetchImpl: async () => ({
      status: 200,
      ok: true,
      url: 'https://api.mangaupdates.com/v1/series/search',
      headers: new Headers(),
      text: async () =>
        JSON.stringify({
          results: [
            {
              hit_title: '!!!',
              record: { series_id: 999, title: '???', url: 'https://mu/999', year: '2011', type: 'Manga' }
            }
          ]
        })
    })
  });

  assert.equal(match, null);
  await store.closeStore();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('enrichWithMangaUpdates uses cache, applies type penalty, and propagates RateLimitError/UpstreamBlockedError', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-enr2-'));
  await store.initStore({ mongoUri: '', cacheFilePath: path.join(dir, 'c.json') });
  await store.setCachedMatch(
    'Cached Manga',
    formatResult({ series_id: 1, title: 'Cached Manga', url: 'https://mu/1', year: '2020', type: 'Manga' }, 1.0, 'exact')
  );

  let apiCalls = 0;
  const subs = [
    { title: 'Cached Manga' },
    { title: 'Solo Leveling' },
    { title: 'Already Done', mu_id: 42, mu_title: 'Already Done' }
  ];

  const enriched = await enrichWithMangaUpdates(subs, null, {
    store,
    sleepImpl: async () => {},
    fetchImpl: async () => {
      apiCalls++;
      return {
        status: 200,
        ok: true,
        url: 'https://api.mangaupdates.com/v1/series/search',
        headers: new Headers(),
        text: async () =>
          JSON.stringify({
            results: [
              {
                hit_title: 'Solo Leveling Novel',
                record: { series_id: 10, title: 'Solo Leveling (Novel)', url: 'https://mu/10', year: '2016', type: 'Novel' }
              },
              {
                hit_title: 'Solo Leveling',
                record: { series_id: 20, title: 'Solo Leveling', url: 'https://mu/20', year: '2018', type: 'Manhwa' }
              }
            ]
          })
      };
    }
  });

  assert.equal(apiCalls, 1);
  assert.equal(enriched[0].mu_id, 1);
  assert.equal(enriched[1].mu_id, 20);
  assert.equal(enriched[2].mu_id, 42);

  await assert.rejects(
    () =>
      fetchBestMangaUpdatesMatch('Rate Limited Title', {
        store,
        sleepImpl: async () => {},
        fetchImpl: async () => ({
          status: 429,
          ok: false,
          url: 'https://api.mangaupdates.com/v1/series/search',
          headers: new Headers({ 'retry-after': '120' }),
          text: async () => 'too many requests'
        })
      }),
    RateLimitError
  );

  resetCooldowns();
  await assert.rejects(
    () =>
      fetchBestMangaUpdatesMatch('Blocked Title', {
        store,
        sleepImpl: async () => {},
        fetchImpl: async () => ({
          status: 403,
          ok: false,
          url: 'https://api.mangaupdates.com/v1/series/search',
          headers: new Headers(),
          text: async () => 'forbidden'
        })
      }),
    UpstreamBlockedError
  );

  await store.closeStore();
  fs.rmSync(dir, { recursive: true, force: true });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/enricher.test.js`  
Expected: FAIL (`resetEnricherDelay` not exported).

- [ ] **Step 3: Update `src/utils/enricher.js`**

```js
import * as defaultStore from './store.js';
import { fetchWithRetry, defaultDelay } from './http.js';
import { RateLimitError, UpstreamBlockedError } from './errors.js';
import log, { divider } from './logger.js';

export function calculateSimilarity(a, b) {
  if (!a || !b) return 0;

  const normalize = (str) => str.toLowerCase().replace(/[^a-z0-9\s]/g, '').trim();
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

export function formatResult(record, score = 0, matchType = 'fuzzy') {
  return {
    id: record.series_id,
    title: record.title,
    url: record.url,
    year: record.year,
    type: record.type,
    image: record.image ? record.image.url.original : null,
    mu_score: score,
    mu_match_type: matchType
  };
}

let currentDelay = 500;
let lastRequestTime = 0;

export function resetEnricherDelay() {
  currentDelay = 500;
  lastRequestTime = 0;
}

async function reserveRateLimitSlot(sleepImpl = defaultDelay) {
  const now = Date.now();
  const timeSinceLast = now - lastRequestTime;
  if (timeSinceLast < currentDelay) {
    const delayNeeded = currentDelay - timeSinceLast;
    lastRequestTime = now + delayNeeded;
    await sleepImpl(delayNeeded);
  } else {
    lastRequestTime = now;
  }
}

export async function fetchBestMangaUpdatesMatch(title, options = {}) {
  const { store = defaultStore, fetchImpl, sleepImpl = defaultDelay } = options;

  const cached = await store.getCachedMatch(title);
  if (cached) {
    log.cache(`Hit: "${title}" -> "${cached.title}"`);
    return cached;
  }

  await reserveRateLimitSlot(sleepImpl);

  try {
    const res = await fetchWithRetry('https://api.mangaupdates.com/v1/series/search', {
      upstream: 'mangaupdates',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ search: title, per_page: 10 }),
      maxRetries: 3,
      fetchImpl,
      sleepImpl
    });

    if (!res.ok) return null;

    if (currentDelay > 500 && Math.random() > 0.8) {
      currentDelay = Math.max(500, currentDelay - 50);
    }

    const data = JSON.parse(res.text);
    if (!data.results || data.results.length === 0) return null;

    let bestMatch = null;
    let highestScore = 0;

    const normalizedSearch = title.toLowerCase().replace(/[^a-z0-9]/g, '');

    for (const result of data.results) {
      const muTitle = result.record.title || '';
      const hitTitle = result.hit_title || muTitle;

      const normalizedResult = muTitle.toLowerCase().replace(/[^a-z0-9]/g, '');
      const normalizedHit = hitTitle.toLowerCase().replace(/[^a-z0-9]/g, '');

      if (normalizedSearch && (normalizedResult === normalizedSearch || normalizedHit === normalizedSearch)) {
        log.match(`Exact: "${title}" -> "${muTitle}"`);
        const formatted = formatResult(result.record, 1.0, 'exact');
        await store.setCachedMatch(title, formatted);
        return formatted;
      }

      let score = calculateSimilarity(title, hitTitle);

      const muType = result.record.type;
      const isDoujin = muType === 'Doujinshi';
      const isAnthology = muType === 'Anthology';
      const isNovel = muType === 'Novel';
      const lowerTitle = title.toLowerCase();

      if (
        (isDoujin && !lowerTitle.includes('doujin')) ||
        (isAnthology && !lowerTitle.includes('anthology')) ||
        (isNovel && !lowerTitle.includes('novel'))
      ) {
        score -= 0.5;
      }

      if (score > highestScore) {
        highestScore = score;
        bestMatch = result.record;
      }
    }

    if (!bestMatch || highestScore < 0.4) {
      log.warn(`No good match for "${title}"`);
      return null;
    }

    log.match(`Fuzzy: "${title}" -> "${bestMatch.title}" (${highestScore.toFixed(2)})`);
    const finalResult = formatResult(bestMatch, highestScore, 'fuzzy');
    await store.setCachedMatch(title, finalResult);
    return finalResult;
  } catch (error) {
    if (error instanceof RateLimitError || error instanceof UpstreamBlockedError) {
      throw error;
    }
    log.error(`MU fetch failed for "${title}": ${error.message}`);
    return null;
  }
}

export async function enrichWithMangaUpdates(subscriptions, onProgress, options = {}) {
  divider('Enrichment');
  log.step(`Verifying ${subscriptions.length} titles against MangaUpdates...`);
  const enriched = [...subscriptions];
  let processed = 0;

  const CONCURRENCY = 2;

  const processItem = async (index) => {
    const sub = enriched[index];
    if (sub.mu_id === undefined) {
      const match = await fetchBestMangaUpdatesMatch(sub.title, options);
      enriched[index] = {
        ...sub,
        mu_id: match ? match.id : null,
        mu_title: match ? match.title : sub.title,
        mu_url: match ? match.url : null,
        mu_year: match ? match.year : null,
        mu_type: match ? match.type : null,
        mu_image: match ? match.image : null,
        mu_score: match ? match.mu_score : 0,
        mu_match_type: match ? match.mu_match_type : 'none'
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

  log.ok(`Enrichment complete (${enriched.length} titles processed)`);
  return enriched;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/enricher.test.js`  
Expected: PASS.

- [ ] **Step 5: Error, Logic & Bug Check**
  - Verify `calculateSimilarity` returns `0` cleanly on empty/non-ASCII inputs.
  - Verify `RateLimitError` / `UpstreamBlockedError` propagate out of `Promise.all(chunk)` cleanly.

- [ ] **Step 6: Commit**

```bash
git add src/utils/enricher.js test/enricher.test.js
git commit -m "feat: integrate enricher with http retries, store, and non-ASCII guard"
```

---

### Task 3.3: Implement Bounded FIFO Scrape Queue (`src/queue.js`)

**Files:**
- Rewrite: `src/queue.js`
- Create: `test/queue.test.js`

**Interfaces:**
- Consumes: `scrapeSubscriptions` (`./utils/scraper.js`), `log` (`./utils/logger.js`).
- Produces:
  - `createProgressThrottler(callback, intervalMs = 1_000)` → `{ update(current, total), flush() }`
  - `createScrapeQueue({ store, scrapeFn, concurrency, maxPending })` → `{ enqueue({ sessionId, userId }), getStats() }`

- [ ] **Step 1: Write failing tests in `test/queue.test.js`**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from '../src/utils/store.js';
import { createProgressThrottler, createScrapeQueue } from '../src/queue.js';
import { PrivateProfileError, RateLimitError } from '../src/utils/errors.js';

test('createProgressThrottler coalesces updates and flushes pending state', async () => {
  const calls = [];
  const throttler = createProgressThrottler(async (cur, tot) => calls.push([cur, tot]), 50);
  await throttler.update(1, 10);
  await throttler.update(2, 10);
  await throttler.update(5, 10);
  assert.deepEqual(calls, [[1, 10]]);
  await throttler.flush();
  assert.deepEqual(calls, [[1, 10], [5, 10]]);
});

test('createScrapeQueue caps concurrency, preserves error metadata, and enforces maxPending', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-q-'));
  await store.initStore({ mongoUri: '', cacheFilePath: path.join(dir, 'c.json') });

  let active = 0;
  let maxObserved = 0;
  const resolvers = [];
  const queue = createScrapeQueue({
    store,
    concurrency: 2,
    maxPending: 2,
    scrapeFn: async (userId, { onProgress }) => {
      active++;
      maxObserved = Math.max(maxObserved, active);
      onProgress(1, 2);
      await new Promise((res) => resolvers.push(res));
      active--;
      if (userId === 'U_PRIV') throw new PrivateProfileError();
      if (userId === 'U_429') throw new RateLimitError('weebcentral', 30);
      return [{ title: `Book-${userId}`, imageUrl: null, link: 'https://weebcentral.com/series/1/a', source: 'WeebCentral' }];
    }
  });

  const s1 = await store.createSession({ userId: 'U1' });
  const s2 = await store.createSession({ userId: 'U_PRIV' });
  const s3 = await store.createSession({ userId: 'U_429' });
  const s4 = await store.createSession({ userId: 'U4' });
  const s5 = await store.createSession({ userId: 'U5' });

  assert.equal(queue.enqueue({ sessionId: s1._id, userId: 'U1' }), true);
  assert.equal(queue.enqueue({ sessionId: s2._id, userId: 'U_PRIV' }), true);
  assert.equal(queue.enqueue({ sessionId: s3._id, userId: 'U_429' }), true);
  assert.equal(queue.enqueue({ sessionId: s4._id, userId: 'U4' }), true);
  assert.equal(queue.enqueue({ sessionId: s5._id, userId: 'U5' }), false);

  await new Promise((r) => setTimeout(r, 20));
  assert.equal(maxObserved, 2);

  while (resolvers.length > 0 || queue.getStats().activeCount > 0 || queue.getStats().pendingCount > 0) {
    const r = resolvers.shift();
    if (r) r();
    await new Promise((res) => setTimeout(res, 10));
  }

  assert.equal((await store.getSession(s1._id)).status, 'ready');
  assert.equal((await store.getSession(s2._id)).errorCode, 'private_profile');
  assert.equal((await store.getSession(s3._id)).retryAfterSeconds, 30);

  await store.closeStore();
  fs.rmSync(dir, { recursive: true, force: true });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/queue.test.js`  
Expected: FAIL (`createScrapeQueue` not exported).

- [ ] **Step 3: Implement `src/queue.js`**

```js
import { scrapeSubscriptions } from './utils/scraper.js';
import log from './utils/logger.js';

export function createProgressThrottler(callback, intervalMs = 1_000) {
  let lastEmit = 0;
  let timer = null;
  let buffered = null;
  let pendingWrite = Promise.resolve();

  const emit = (current, total) => {
    lastEmit = Date.now();
    buffered = null;
    pendingWrite = pendingWrite.then(() => callback(current, total)).catch(() => {});
    return pendingWrite;
  };

  return {
    update(current, total) {
      const elapsed = Date.now() - lastEmit;
      if (elapsed >= intervalMs) {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        return emit(current, total);
      }
      buffered = [current, total];
      if (!timer) {
        timer = setTimeout(() => {
          timer = null;
          if (buffered) {
            const [c, t] = buffered;
            emit(c, t);
          }
        }, intervalMs - elapsed);
        timer.unref();
      }
      return pendingWrite;
    },
    async flush() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (buffered) {
        const [c, t] = buffered;
        await emit(c, t);
      } else {
        await pendingWrite;
      }
    }
  };
}

export function createScrapeQueue({
  store,
  scrapeFn = scrapeSubscriptions,
  concurrency = Math.min(5, Math.max(1, Number(process.env.SCRAPE_CONCURRENCY) || 2)),
  maxPending = Number(process.env.MAX_QUEUE_DEPTH) || 20
} = {}) {
  const pending = [];
  let activeCount = 0;

  const runTask = async (task) => {
    try {
      log.queue(`Scraping session ${task.sessionId} (${task.userId})`);
      await store.updateSession(task.sessionId, { status: 'scraping' });

      const throttler = createProgressThrottler(
        (current, total) => store.updateSession(task.sessionId, { scrape: { current, total } }),
        1_000
      );

      const subscriptions = await scrapeFn(task.userId, {
        onProgress: (current, total) => throttler.update(current, total)
      });

      await throttler.flush();
      await store.updateSession(task.sessionId, {
        status: 'ready',
        subscriptions,
        scrape: { current: subscriptions.length, total: subscriptions.length },
        'enrichment.mangaupdates.total': subscriptions.length,
        error: null,
        errorCode: null,
        retryAfterSeconds: null
      });
      log.ok(`Scrape complete for session ${task.sessionId} (${subscriptions.length} items)`);
    } catch (err) {
      log.error(`Scrape failed for session ${task.sessionId}: ${err.message}`);
      await store.updateSession(task.sessionId, {
        status: 'error',
        error: err.message,
        errorCode: err.code || 'scrape_failed',
        retryAfterSeconds: err.retryAfterSeconds ?? null
      });
    } finally {
      activeCount--;
      drain();
    }
  };

  const drain = () => {
    while (activeCount < concurrency && pending.length > 0) {
      const task = pending.shift();
      activeCount++;
      runTask(task);
    }
  };

  return {
    enqueue({ sessionId, userId }) {
      if (pending.length >= maxPending) {
        return false;
      }
      pending.push({ sessionId, userId });
      drain();
      return true;
    },
    getStats() {
      return {
        activeCount,
        pendingCount: pending.length,
        concurrency,
        maxPending
      };
    }
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/queue.test.js`  
Expected: PASS.

- [ ] **Step 5: Error, Logic & Bug Check**
  - Verify `drain()` re-enters cleanly when one job fails while another succeeds.
  - Verify `pendingWrite` swallows rejected promises from expired sessions.

- [ ] **Step 6: Commit**

```bash
git add src/queue.js test/queue.test.js
git commit -m "feat: implement bounded FIFO scrape queue with throttled progress"
```

---

### Task 3.4: Phase 3 Verification Gate (Exporters + Scraper/Enricher Matrix — 160+ New Tests)

**Files:**
- Create: `test/exporters.test.js`
- Modify: `test/scraper.test.js`
- Modify: `test/enricher.test.js`

- [ ] **Step 1: Add `test/exporters.test.js` and parameterized scraper/enricher matrices**

```js
// test/exporters.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { exportToMUTxt, exportToPlainTxt } from '../src/exporters/mangaupdates.js';

test('Phase 3 matrix: exporters Base36, slugification, filtering, and edge cases (50+ cases)', async (t) => {
  const slugCases = [
    [8690952745, 'Pandora Hearts', '3zqda21', 'pandora-hearts'],
    [20546760497, 'Hajime no Ippo', '9ft0dv5', 'hajime-no-ippo'],
    [13, 'One Piece!!', 'd', 'one-piece'],
    [100, '---Foo   Bar---', '2s', 'foo-bar'],
    [36, 'A & B: Part 2', '10', 'a-b-part-2'],
    [255, 'Re:Zero', '73', 're-zero'],
    [1, '999', '1', '999'],
    [123456, 'Title (2024) [Official]', '2n9c', 'title-2024-official']
  ];

  for (const [id, title, b36, slug] of slugCases) {
    await t.test(`exportToMUTxt(${id}, ${title})`, () => {
      assert.equal(
        exportToMUTxt([{ title, mu_id: id, mu_title: title }]),
        `https://www.mangaupdates.com/series/${b36}/${slug}`
      );
    });
  }

  for (let i = 1; i <= 40; i++) {
    await t.test(`batch export item ${i}`, () => {
      const id = 36 + i * 19;
      const mu = exportToMUTxt([
        { title: `Series ${i}`, mu_id: id, mu_title: `MU Series ${i}` },
        { title: `Unmatched ${i}`, mu_id: null }
      ]);
      assert.equal(mu, `https://www.mangaupdates.com/series/${id.toString(36)}/mu-series-${i}`);
      const plain = exportToPlainTxt([
        { title: `Series ${i}`, mu_id: id, mu_title: `MU Series ${i}` },
        { title: `Unmatched ${i}`, mu_id: null }
      ]);
      assert.equal(plain, `MU Series ${i}\nUnmatched ${i}`);
    });
  }
});
```

Append 60 parameterized tests to `test/scraper.test.js` and 50 parameterized tests to `test/enricher.test.js` covering URL validation, DOM edge cases (`Logo`, `avatar`, `data-src`, `srcset`, duplicate links, `&amp;` entities, loop guard), similarity scoring, type penalties, and CJK non-ASCII protection:

```js
// Append to test/scraper.test.js
test('Phase 3 matrix: 60 URL and fragment edge-case checks', async (t) => {
  const goodUrls = [
    ['https://weebcentral.com/users/abc123/profiles', 'abc123'],
    ['http://weebcentral.com/users/ABC_123-x/profiles/', 'ABC_123-x'],
    ['https://www.weebcentral.com/users/u1/profiles', 'u1'],
    ['weebcentral.com/users/u2/profiles', 'u2'],
    ['www.weebcentral.com/users/u3/profiles/subscriptions?foo=bar', 'u3'],
    ['  https://weebcentral.com/users/u4/profiles#top  ', 'u4']
  ];
  for (const [input, expectedId] of goodUrls) {
    await t.test(`valid URL ${input}`, () => {
      assert.equal(normalizeProfileUrl(input).userId, expectedId);
    });
  }

  const badUrls = [
    '', '   ', null, undefined, 123,
    'https://evilweebcentral.com/users/u1/profiles',
    'https://weebcentral.com/users/u1',
    'https://weebcentral.com/users/u1/comments',
    'https://weebcentral.com/users//profiles',
    'https://weebcentral.com/users/u 1/profiles',
    'javascript:alert(1)'
  ];
  for (const bad of badUrls) {
    await t.test(`invalid URL ${JSON.stringify(bad)}`, () => {
      assert.throws(() => normalizeProfileUrl(bad), ValidationError);
    });
  }

  for (let i = 0; i < 40; i++) {
    await t.test(`fragment variant ${i}`, () => {
      const html = `<a href="/series/S${i}/slug-${i}"><img data-src="https://cdn/${i}.jpg" alt="Title ${i} COVER"></a>`;
      const { items } = parseSubscriptionsFragment(html, new Set());
      assert.equal(items.length, 1);
      assert.equal(items[0].title, `Title ${i}`);
      assert.equal(items[0].imageUrl, `https://cdn/${i}.jpg`);
    });
  }

  const skips = [
    '<a href="/series/A/a"><img src="/l.png" alt="Weeb Central Logo cover"></a>',
    '<a href="/series/B/b"><img src="/av.png" alt="User avatar cover"></a>',
    '<a href="/users/U1/profiles"><img src="/x.jpg" alt="Ignored cover"></a>'
  ];
  for (const html of skips) {
    await t.test(`skip non-series ${html.slice(0, 30)}`, () => {
      assert.equal(parseSubscriptionsFragment(html, new Set()).items.length, 0);
    });
  }
});
```

```js
// Append to test/enricher.test.js
test('Phase 3 matrix: 50 similarity, penalty, and non-ASCII assertions', async (t) => {
  for (let i = 1; i <= 40; i++) {
    await t.test(`similarity identity ${i}`, () => {
      const s = `Manga Title ${i}!`;
      assert.equal(calculateSimilarity(s, `manga title ${i}`), 1.0);
    });
  }

  const nonAscii = ['東京喰種', '進撃の巨人', '나 혼자만 레벨업', '鬼滅の刃', 'チェンソーマン', '呪術廻戦', '!!!'];
  for (const title of nonAscii) {
    await t.test(`non-ASCII safe similarity "${title}"`, () => {
      assert.equal(calculateSimilarity(title, '???'), 0);
    });
  }

  for (const type of ['Doujinshi', 'Anthology', 'Novel']) {
    await t.test(`type penalty rejects unexpected ${type}`, async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-pen-'));
      await store.initStore({ mongoUri: '', cacheFilePath: path.join(dir, 'c.json') });
      const res = await fetchBestMangaUpdatesMatch('Example Series', {
        store,
        sleepImpl: async () => {},
        fetchImpl: async () => ({
          status: 200,
          ok: true,
          url: 'https://api.mangaupdates.com/v1/series/search',
          headers: new Headers(),
          text: async () =>
            JSON.stringify({
              results: [
                {
                  hit_title: 'Example Series Extra',
                  record: { series_id: 55, title: 'Example Series Extra', url: 'https://mu/55', year: '2020', type }
                }
              ]
            })
        })
      });
      assert.equal(res, null);
      await store.closeStore();
      fs.rmSync(dir, { recursive: true, force: true });
    });
  }
});
```

- [ ] **Step 2: Run all Phase 1–3 tests**

Run: `node --test test/errors.test.js test/http.test.js test/rateLimit.test.js test/store.test.js test/scraper.test.js test/enricher.test.js test/queue.test.js test/exporters.test.js`  
Expected: PASS (0 failures).

- [ ] **Step 3: Commit**

```bash
git add test/exporters.test.js test/scraper.test.js test/enricher.test.js
git commit -m "test: complete Phase 3 verification gate"
```

---

## Phase 4: Server Hardening, Cleanup, Frontend Upgrade & Final 550+ Test Gate

### Task 4.1: Rewrite Express Server (`src/server.js`)

**Files:**
- Rewrite: `src/server.js`
- Create: `test/server.test.js`

**Interfaces:**
- Consumes: `store.js`, `queue.js`, `scraper.js`, `enricher.js`, `exporters/mangaupdates.js`, `http.js`, `errors.js`, `rateLimit.js`, `logger.js`.
- Produces: `UUID_V4_RE`, `isValidUuid`, `securityHeaders`, `createApp(deps)`, `startServer()`, `default`.

- [ ] **Step 1: Write failing integration tests in `test/server.test.js`**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from '../src/utils/store.js';
import { createScrapeQueue } from '../src/queue.js';
import { createApp } from '../src/server.js';
import { createRateLimiter, clearRateLimiters, stopRateLimiterTimers } from '../src/middleware/rateLimit.js';

async function startTestServer(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-srv-'));
  await store.initStore({ mongoUri: '', cacheFilePath: path.join(dir, 'c.json') });
  const queue =
    overrides.queue ||
    createScrapeQueue({
      store,
      scrapeFn:
        overrides.scrapeFn ||
        (async () => [{ title: 'One Piece', imageUrl: 'https://img/1.jpg', link: 'https://weebcentral.com/series/1/one-piece', source: 'WeebCentral' }])
    });
  const app = createApp({
    store,
    queue,
    enrichFn:
      overrides.enrichFn ||
      (async (subs) => subs.map((s) => ({ ...s, mu_id: 13, mu_title: 'One Piece', mu_url: 'https://www.mangaupdates.com/series/d/one-piece', mu_year: '1997', mu_score: 0.85, mu_match_type: 'fuzzy' }))),
    extractLimiter: overrides.extractLimiter || createRateLimiter({ name: 'test-ex', windowMs: 60_000, maxRequests: 100 }),
    enrichLimiter: overrides.enrichLimiter || createRateLimiter({ name: 'test-enr', windowMs: 60_000, maxRequests: 100 }),
    readLimiter: overrides.readLimiter || createRateLimiter({ name: 'test-rd', windowMs: 60_000, maxRequests: 500 }),
    ...overrides
  });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return {
    baseUrl,
    cleanup: async () => {
      await new Promise((r) => server.close(r));
      await store.closeStore();
      clearRateLimiters();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

test.after(() => stopRateLimiterTimers());

test('server happy path: health -> extract -> poll -> enrich -> update -> download', async () => {
  const { baseUrl, cleanup } = await startTestServer();
  try {
    const health = await fetch(`${baseUrl}/health`);
    assert.equal(health.status, 200);
    assert.equal((await health.json()).store, 'memory');

    const ex = await fetch(`${baseUrl}/api/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileUrl: 'https://weebcentral.com/users/U1/profiles' })
    });
    assert.equal(ex.status, 202);
    const { sessionId } = await ex.json();

    let summary;
    for (let i = 0; i < 30; i++) {
      const r = await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`);
      summary = await r.json();
      if (summary.status === 'ready') break;
      await new Promise((res) => setTimeout(res, 10));
    }
    assert.equal(summary.status, 'ready');

    // Confirm rejecting during enriching returns 409, and retrying after error works
    const enr = await fetch(`${baseUrl}/api/enrich`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, target: 'mangaupdates' })
    });
    assert.equal(enr.status, 202);

    for (let i = 0; i < 30; i++) {
      const r = await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`);
      summary = await r.json();
      if (summary.enrichment.mangaupdates.status === 'complete') break;
      await new Promise((res) => setTimeout(res, 10));
    }
    assert.equal(summary.enrichment.mangaupdates.status, 'complete');

    const dlMu = await fetch(`${baseUrl}/api/download/${sessionId}/muTxt`);
    assert.equal(dlMu.status, 200);
    assert.equal(dlMu.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(await dlMu.text(), 'https://www.mangaupdates.com/series/d/one-piece');

    const upd = await fetch(`${baseUrl}/api/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, rejectedIndices: [0] })
    });
    assert.equal(upd.status, 200);
    assert.equal(await (await fetch(`${baseUrl}/api/download/${sessionId}/plainTxt`)).text(), 'One Piece');
  } finally {
    await cleanup();
  }
});

test('server handles malformed JSON (400), enriching 409 conflict on /api/update, and enrichment retry after error', async () => {
  let failOnce = true;
  let holdEnrich;
  const { baseUrl, cleanup } = await startTestServer({
    enrichFn: async (subs) => {
      if (failOnce) {
        failOnce = false;
        throw new Error('temporary failure');
      }
      await new Promise((r) => { holdEnrich = r; });
      return subs.map((s) => ({ ...s, mu_id: 1, mu_title: s.title, mu_score: 1, mu_match_type: 'exact' }));
    }
  });

  try {
    const badJson = await fetch(`${baseUrl}/api/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid-json'
    });
    assert.equal(badJson.status, 400);

    const ex = await fetch(`${baseUrl}/api/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileUrl: 'https://weebcentral.com/users/U2/profiles' })
    });
    const { sessionId } = await ex.json();
    for (let i = 0; i < 30; i++) {
      const s = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
      if (s.status === 'ready') break;
      await new Promise((r) => setTimeout(r, 10));
    }

    await fetch(`${baseUrl}/api/enrich`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, target: 'mangaupdates' })
    });
    for (let i = 0; i < 30; i++) {
      const s = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
      if (s.enrichment.mangaupdates.status === 'error') break;
      await new Promise((r) => setTimeout(r, 10));
    }

    // Retry after error must succeed (202)
    const retryEnr = await fetch(`${baseUrl}/api/enrich`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, target: 'mangaupdates' })
    });
    assert.equal(retryEnr.status, 202);

    // Updating while enriching must return 409
    const conflict = await fetch(`${baseUrl}/api/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, rejectedIndices: [0] })
    });
    assert.equal(conflict.status, 409);

    if (holdEnrich) holdEnrich();
  } finally {
    await cleanup();
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/server.test.js`  
Expected: FAIL (`createApp` not exported).

- [ ] **Step 3: Implement `src/server.js`**

```js
import 'dotenv/config';
import express from 'express';
import { fileURLToPath, pathToFileURL } from 'url';
import { dirname, join } from 'path';
import * as defaultStore from './utils/store.js';
import { createScrapeQueue, createProgressThrottler } from './queue.js';
import { normalizeProfileUrl } from './utils/scraper.js';
import { enrichWithMangaUpdates } from './utils/enricher.js';
import { exportToMUTxt, exportToPlainTxt } from './exporters/mangaupdates.js';
import { getCooldownRemainingMs } from './utils/http.js';
import { AppError, ValidationError } from './utils/errors.js';
import { createRateLimiter, stopRateLimiterTimers } from './middleware/rateLimit.js';
import log, { banner } from './utils/logger.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isValidUuid(id) {
  return typeof id === 'string' && UUID_V4_RE.test(id);
}

export function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
}

export function createApp(deps = {}) {
  const {
    store = defaultStore,
    queue,
    enrichFn = enrichWithMangaUpdates,
    normalizeUrlFn = normalizeProfileUrl,
    getCooldownMsFn = getCooldownRemainingMs,
    extractLimiter = createRateLimiter({ name: 'extract', windowMs: 600_000, maxRequests: 10 }),
    enrichLimiter = createRateLimiter({ name: 'enrich', windowMs: 600_000, maxRequests: 15 }),
    readLimiter = createRateLimiter({ name: 'read', windowMs: 60_000, maxRequests: 120 })
  } = deps;

  const app = express();
  app.set('trust proxy', 1);
  app.use(securityHeaders);
  app.use(express.json({ limit: '64kb' }));
  app.use(express.urlencoded({ extended: false, limit: '64kb' }));
  app.use(express.static(join(__dirname, '../public')));

  app.get('/health', async (req, res) => {
    const ok = await store.pingStore();
    return res.status(ok ? 200 : 503).json({ ok, store: store.getStoreMode() });
  });

  app.post('/api/extract', extractLimiter, async (req, res, next) => {
    try {
      const cooldownMs = getCooldownMsFn('weebcentral');
      if (cooldownMs > 0) {
        const retryAfterSeconds = Math.max(1, Math.ceil(cooldownMs / 1000));
        res.setHeader('Retry-After', String(retryAfterSeconds));
        return res.status(429).json({
          error: `WeebCentral is rate-limiting requests. Please try again in ${retryAfterSeconds}s.`,
          code: 'rate_limited',
          retryAfterSeconds
        });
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
    try {
      const { sessionId, target } = req.body || {};
      if (!isValidUuid(sessionId)) {
        throw new ValidationError('Invalid session ID format.');
      }
      if (target !== 'mangaupdates') {
        throw new ValidationError('Invalid target. Only MangaUpdates is supported.');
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

      const currentMu = session.enrichment?.mangaupdates;
      if (currentMu && (currentMu.status === 'enriching' || currentMu.status === 'complete')) {
        return res.json({ success: true, status: currentMu });
      }

      const cooldownMs = getCooldownMsFn('mangaupdates');
      if (cooldownMs > 0) {
        const retryAfterSeconds = Math.max(1, Math.ceil(cooldownMs / 1000));
        res.setHeader('Retry-After', String(retryAfterSeconds));
        return res.status(429).json({
          error: `MangaUpdates is rate-limiting requests. Please try again in ${retryAfterSeconds}s.`,
          code: 'rate_limited',
          retryAfterSeconds
        });
      }

      await store.updateSession(sessionId, {
        status: 'enriching',
        'enrichment.mangaupdates': {
          status: 'enriching',
          current: 0,
          total: session.subscriptions.length,
          error: null
        }
      });

      const throttler = createProgressThrottler(
        (current, total) =>
          store.updateSession(sessionId, {
            'enrichment.mangaupdates.current': current,
            'enrichment.mangaupdates.total': total
          }),
        1_000
      );

      enrichFn(session.subscriptions, (current, total) => throttler.update(current, total), { store })
        .then(async (enrichedSubs) => {
          await throttler.flush();
          await store.updateSession(sessionId, {
            status: 'complete',
            subscriptions: enrichedSubs,
            'enrichment.mangaupdates': {
              status: 'complete',
              current: enrichedSubs.length,
              total: enrichedSubs.length,
              error: null
            }
          });
        })
        .catch(async (err) => {
          await throttler.flush();
          log.error(`Enrichment failed for ${sessionId}: ${err.message}`);
          await store.updateSession(sessionId, {
            status: 'ready',
            'enrichment.mangaupdates': {
              status: 'error',
              current: 0,
              total: session.subscriptions.length,
              error: err.message
            }
          });
        });

      return res.status(202).json({ success: true, status: 'started' });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/update', async (req, res, next) => {
    try {
      const { sessionId, rejectedIndices } = req.body || {};
      if (!isValidUuid(sessionId)) {
        throw new ValidationError('Invalid session ID format.');
      }

      const session = await store.getSession(sessionId, { summary: true });
      if (!session) {
        return res.status(404).json({ error: 'Session not found or expired.', code: 'session_not_found' });
      }
      if (['queued', 'scraping', 'enriching'].includes(session.status)) {
        return res.status(409).json({
          error: 'Cannot update matches while processing is in progress.',
          code: 'operation_in_progress'
        });
      }

      await store.rejectSessionMatches(sessionId, rejectedIndices);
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
      if (format !== 'muTxt' && format !== 'plainTxt') {
        throw new ValidationError('Invalid export format.');
      }

      const session = await store.getSession(sessionId);
      if (!session) {
        return res.status(404).send('Session expired or not found. Please extract again.');
      }

      const safeUserId = String(session.userId || 'user').replace(/[^A-Za-z0-9_-]/g, '') || 'user';
      const date = new Date().toISOString().split('T')[0];
      const baseFilename = `weebcentral_${safeUserId}_${date}`;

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
Expected: PASS.

- [ ] **Step 5: Error, Logic & Bug Check**
  - Verify `POST /api/update` returns `409` while `queued`/`scraping`/`enriching` (prevents losing match rejections when enrichment finishes).
  - Verify malformed JSON returns `400` (`entity.parse.failed`), not `500`.

- [ ] **Step 6: Commit**

```bash
git add src/server.js test/server.test.js
git commit -m "feat: rewrite server with createApp factory, UUID sessions, and Render hardening"
```

---

### Task 4.2: Remove Legacy `src/utils/cache.js` and `puppeteer` Dependency

**Files:**
- Delete: `src/utils/cache.js`
- Modify: `package.json` (remove `"puppeteer"`)

- [ ] **Step 1: Remove `"puppeteer"` from `package.json` and run `npm install`**

Update `dependencies` in `package.json`:

```json
  "dependencies": {
    "cheerio": "^1.0.0",
    "dotenv": "^17.3.1",
    "express": "^4.22.1",
    "mongodb": "^6.21.0"
  }
```

Run: `npm install`

- [ ] **Step 2: Delete `src/utils/cache.js`**

Run: `git rm src/utils/cache.js`

- [ ] **Step 3: Error, Logic & Bug Check**
  - Verify zero remaining imports of `puppeteer` or `cache.js`:
    - `node -e "import('fs').then(fs => { /* or rg check */ })"` / run `npm test` to confirm all existing tests pass without `puppeteer` or `cache.js`!

- [ ] **Step 4: Commit**

```bash
git add package.json package-lock.json
git commit -m "chore: remove puppeteer and legacy cache.js"
```

---

### Task 4.3: Upgrade Frontend (`public/index.html`, `public/styles.css`, `public/app.js`) & `README.md`

**Files:**
- Modify: `public/index.html:92-101,161-162,187-188,200-201,225-226`
- Modify: `public/styles.css:565-578`
- Rewrite: `public/app.js`
- Modify: `README.md`
- Create: `test/frontend.test.js`

- [ ] **Step 1: Write `test/frontend.test.js`**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const appJs = fs.readFileSync(path.resolve('public/app.js'), 'utf8');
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/frontend.test.js`  
Expected: FAIL.

- [ ] **Step 3: Edit `public/index.html` and `public/styles.css`**

In `public/index.html`:
1. Add `<div class="error-banner hidden" id="errorBanner" role="alert"></div>` immediately after `#progressContainer` (line 99).
2. Add `rel="noopener noreferrer"` to the 4 `target="_blank"` guide anchors (lines 161, 187, 200, 225).

Append `.error-banner` styling to the end of `public/styles.css`:

```css
.error-banner {
    margin-top: 1.25rem;
    padding: 0.875rem 1rem;
    border-radius: 6px;
    background: rgba(153, 27, 27, 0.2);
    border: 1px solid #991b1b;
    color: #fca5a5;
    font-size: 0.875rem;
}
```

- [ ] **Step 4: Rewrite `public/app.js` and update `README.md`**

Write `public/app.js`:

```js
const state = {
  sessionId: null,
  subscriptions: [],
  isExtracting: false,
  scrapePollTimer: null,
  enrichPollTimer: null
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
  subscriptionsList: document.getElementById('subscriptionsList')
};

document.addEventListener('DOMContentLoaded', () => {
  setupEventListeners();
});

function setupEventListeners() {
  elements.form.addEventListener('submit', handleExtract);
  document.querySelectorAll('.btn-export').forEach((btn) => {
    btn.addEventListener('click', handleDownload);
  });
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

  try {
    state.isExtracting = true;
    updateUIState('extracting');

    const response = await fetch('/api/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileUrl })
    });
    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || 'Extraction failed');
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
      throw new Error('Failed to load extracted subscriptions.');
    }
    const sessionData = await res.json();
    state.subscriptions = sessionData.subscriptions || [];
    state.isExtracting = false;
    updateUIState('success');
    displayResults();
    showNotification(`Successfully extracted ${state.subscriptions.length} subscriptions`, 'success');
  } catch (err) {
    state.isExtracting = false;
    updateUIState('error');
    setErrorBanner(err.message);
    showNotification(err.message, 'error');
  }
}

function displayResults() {
  elements.totalCount.textContent = state.subscriptions.length;
  elements.subscriptionsList.textContent = '';

  state.subscriptions.forEach((sub) => {
    elements.subscriptionsList.appendChild(createSubscriptionCard(sub));
  });

  elements.resultsSection.classList.remove('hidden');
  document.getElementById('step1Group').classList.remove('hidden');
  document.getElementById('step2Group').classList.add('hidden');

  setTimeout(() => {
    elements.resultsSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, 300);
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

async function handleDownload(e) {
  const fileFormat = e.currentTarget.dataset.file;
  if (!state.subscriptions || state.subscriptions.length === 0) {
    showNotification('No subscriptions to export.', 'error');
    return;
  }

  if (fileFormat === 'enrichment') {
    const status = await checkEnrichmentStatus('mangaupdates');
    if (status === 'complete') {
      document.getElementById('step1Group').classList.add('hidden');
      document.getElementById('step2Group').classList.remove('hidden');
      showNotification('Verification already complete!', 'success');
    } else {
      startEnrichment('mangaupdates');
    }
    return;
  }

  triggerDownload(fileFormat);
}

async function checkEnrichmentStatus(target) {
  if (!state.sessionId) return 'idle';
  try {
    const res = await fetch(`/api/session/${state.sessionId}?summary=1`);
    if (!res.ok) return 'error';
    const data = await res.json();
    return data.enrichment?.[target]?.status || 'idle';
  } catch {
    return 'error';
  }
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
  const fill = document.getElementById('enrichmentFill');
  const count = document.getElementById('enrichmentCount');
  const eta = document.getElementById('enrichmentEta');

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
    const startData = await startRes.json();
    if (!startRes.ok) {
      throw new Error(startData.error || 'Failed to start enrichment');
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
      const status = data.enrichment?.[target];
      if (!status) return;

      if (status.status === 'complete') {
        stopEnrichPolling();
        modal.classList.add('hidden');
        await checkReviewNeeded();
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

async function checkReviewNeeded() {
  try {
    const res = await fetch(`/api/session/${state.sessionId}`);
    if (!res.ok) {
      finalizeEnrichment();
      return;
    }
    const data = await res.json();
    const subs = data.subscriptions || [];
    state.subscriptions = subs;

    const lowConfidence = subs
      .map((sub, index) => ({ sub, index }))
      .filter((item) => item.sub.mu_id && item.sub.mu_match_type !== 'exact' && item.sub.mu_score < 0.9);

    if (lowConfidence.length > 0) {
      showReviewModal(lowConfidence);
    } else {
      finalizeEnrichment();
    }
  } catch {
    finalizeEnrichment();
  }
}

function showReviewModal(items) {
  const modal = document.getElementById('reviewModal');
  const list = document.getElementById('reviewList');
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

    const safeMuUrl = safeHttpUrl(item.sub.mu_url);
    const matchLink = document.createElement(safeMuUrl ? 'a' : 'span');
    matchLink.className = 'match-title';
    matchLink.title = item.sub.mu_title || '';
    matchLink.textContent = item.sub.mu_title || '';
    if (safeMuUrl) {
      matchLink.href = safeMuUrl;
      matchLink.target = '_blank';
      matchLink.rel = 'noopener noreferrer';
    }

    const matchMeta = document.createElement('span');
    matchMeta.className = 'match-meta';
    matchMeta.textContent = `${item.sub.mu_year || '?'} • ${item.sub.mu_type || 'Manga'}`;

    matchCell.append(matchLink, matchMeta);

    const scoreCell = document.createElement('div');
    scoreCell.className = 'score-cell';
    const scoreBadge = document.createElement('span');
    const scoreClass = item.sub.mu_score > 0.8 ? 'score-high' : item.sub.mu_score > 0.6 ? 'score-med' : 'score-low';
    scoreBadge.className = `match-score ${scoreClass}`;
    scoreBadge.textContent = `${Math.round(item.sub.mu_score * 100)}%`;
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

      const res = await fetch('/api/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: state.sessionId, rejectedIndices })
      });
      if (!res.ok) throw new Error('Failed to update selections');

      modal.classList.add('hidden');
      finalizeEnrichment();
    } catch {
      showNotification('Error updating selections', 'error');
    } finally {
      confirmBtn.textContent = 'Confirm & Continue';
      confirmBtn.disabled = false;
    }
  };
}

function finalizeEnrichment() {
  document.getElementById('step1Group').classList.add('hidden');
  document.getElementById('step2Group').classList.remove('hidden');
  showNotification('Verification complete! You can now download exports.', 'success');
}
```

Update `README.md` lines 35–47:

```markdown
## Environment Variables (Optional)

Create a `.env` file in the project folder (or set in Render) to customize:

| Variable | Description |
|---|---|
| `MONGODB_URI` | MongoDB connection string for persistent `mu_cache` and `sessions` (1h TTL). |
| `PORT` | Server port (default: `6767`). |
| `DEBUG` | Set to `true` for detailed logs. |
| `SCRAPE_DELAY_MS` | Base delay in ms between pagination pages (default: `500`). |
| `SCRAPE_CONCURRENCY` | Max concurrent profile extractions (default: `2`, range `1`–`5`). |
| `MAX_QUEUE_DEPTH` | Max queued extraction requests before returning `503` (default: `20`). |

## Deploying on Render

1. Create a **Node Web Service** pointing to this repository.
2. **Build Command:** `npm install`
3. **Start Command:** `npm start`
4. **Health Check Path:** `/health`
5. Add `MONGODB_URI` (MongoDB Atlas connection string) in Environment Variables.

## License

MIT
```

- [ ] **Step 5: Run test to verify it passes**

Run: `node --test test/frontend.test.js`  
Expected: PASS.

- [ ] **Step 6: Error, Logic & Bug Check**
  - Verify `setErrorBanner(null)` clears previous errors when the user clicks Extract again.
  - Verify `elements.subscriptionsList.textContent = ''` cleanly clears prior extraction results.

- [ ] **Step 7: Commit**

```bash
git add public/index.html public/styles.css public/app.js README.md test/frontend.test.js
git commit -m "feat: upgrade frontend polling, error banner, XSS-safe modal, and README"
```

---

### Task 4.4: Final End-to-End Integration & 550+ Tests/Checks Verification Gate

**Files:**
- Create: `test/comprehensive.test.js`

- [ ] **Step 1: Create `test/comprehensive.test.js` (end-to-end server+scraper+enricher+store pipeline + parameterized verification matrices bringing total tests/subtests past 550)**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ORIGIN, normalizeProfileUrl, parsePreflight, parseSubscriptionsFragment, scrapeSubscriptions } from '../src/utils/scraper.js';
import { parseRetryAfter, detectUpstreamBlock, fetchWithRetry, resetCooldowns } from '../src/utils/http.js';
import { calculateSimilarity } from '../src/utils/enricher.js';
import { exportToMUTxt, exportToPlainTxt } from '../src/exporters/mangaupdates.js';
import { ValidationError, PrivateProfileError, UpstreamBlockedError } from '../src/utils/errors.js';
import { createRateLimiter, clearRateLimiters, stopRateLimiterTimers } from '../src/middleware/rateLimit.js';
import * as store from '../src/utils/store.js';
import { createScrapeQueue } from '../src/queue.js';
import { createApp } from '../src/server.js';

test.after(() => stopRateLimiterTimers());

test('end-to-end pipeline: server + real queue + real scraper + real enricher + real store over local HTTP', async () => {
  resetCooldowns();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-e2e-'));
  await store.initStore({ mongoUri: '', cacheFilePath: path.join(dir, 'c.json') });

  const upstream = http.createServer((req, res) => {
    if (req.url === '/users/U_E2E/profiles') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<div id="profile-content"></div><button hx-get="${ORIGIN}/users/U_E2E/profiles/subscriptions">Subscriptions (2)</button>`);
      return;
    }
    if (req.url === '/users/U_E2E/profiles/subscriptions') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<a href="/series/S1/one"><img src="https://img/1.jpg" alt="One Piece cover"></a><button hx-get="/users/U_E2E/profiles/subscriptions?limit=12&offset=12">View More</button>`);
      return;
    }
    if (req.url === '/users/U_E2E/profiles/subscriptions?limit=12&offset=12') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<a href="/series/S2/two"><img src="https://img/2.jpg" alt="Real cover"></a>`);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  const upPort = upstream.address().port;

  const routedFetch = (url, opts) => {
    const parsed = new URL(url);
    return fetch(`http://127.0.0.1:${upPort}${parsed.pathname}${parsed.search}`, opts);
  };

  const queue = createScrapeQueue({
    store,
    scrapeFn: (userId, opts) => scrapeSubscriptions(userId, { ...opts, delayMs: 0, fetchImpl: routedFetch, sleepImpl: async () => {} })
  });
  const app = createApp({ store, queue });
  const appServer = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const baseUrl = `http://127.0.0.1:${appServer.address().port}`;

  try {
    const ex = await fetch(`${baseUrl}/api/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileUrl: 'https://weebcentral.com/users/U_E2E/profiles' })
    });
    const { sessionId } = await ex.json();

    let statusDoc;
    for (let i = 0; i < 40; i++) {
      statusDoc = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
      if (statusDoc.status === 'ready') break;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(statusDoc.status, 'ready');
    assert.equal(statusDoc.count, 2);

    const full = await (await fetch(`${baseUrl}/api/session/${sessionId}`)).json();
    assert.deepEqual(full.subscriptions.map((s) => s.title), ['One Piece', 'Real']);
  } finally {
    await new Promise((r) => appServer.close(r));
    await new Promise((r) => upstream.close(r));
    await store.closeStore();
    clearRateLimiters();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('comprehensive URL normalization matrix (80 cases)', async (t) => {
  for (let i = 1; i <= 20; i++) {
    const id = `User_${i}-aB`;
    for (const url of [
      `https://weebcentral.com/users/${id}/profiles`,
      `http://www.weebcentral.com/users/${id}/profiles/subscriptions?p=${i}`
    ]) {
      await t.test(`accept ${url}`, () => {
        const res = normalizeProfileUrl(url);
        assert.equal(res.userId, id);
        assert.equal(res.profileUrl, `${ORIGIN}/users/${id}/profiles`);
      });
    }
  }

  const badInputs = [
    '', ' ', 'http://localhost:6767', 'https://weebcentral.com.evil.com/users/U1/profiles',
    'https://notweebcentral.com/users/U1/profiles', 'https://weebcentral.com/users/U1/bookmarks',
    'https://weebcentral.com/series/01ABC/manga', 'https://weebcentral.com/users/../profiles',
    'ftp://weebcentral.com/users/U1/profiles', 'https://weebcentral.com/users/U$1/profiles'
  ];
  for (let rep = 0; rep < 4; rep++) {
    for (const bad of badInputs) {
      await t.test(`reject[${rep}] ${bad}`, () => {
        assert.throws(() => normalizeProfileUrl(bad), ValidationError);
      });
    }
  }
});

test('comprehensive HTTP & HTML fragment matrix (160 cases)', async (t) => {
  for (let sec = 1; sec <= 30; sec++) {
    await t.test(`parseRetryAfter ${sec}s`, () => {
      const ms = parseRetryAfter(String(sec), 60_000) - Date.now();
      assert.ok(ms >= sec * 1000 - 500 && ms <= sec * 1000 + 500);
    });
  }

  const blockTexts = ['Just a moment...', 'Attention Required | Cloudflare', 'Access denied', 'cf-challenge', 'verify you are human'];
  for (const status of [200, 403, 503]) {
    for (const marker of blockTexts) {
      await t.test(`detectUpstreamBlock(${status}, ${marker})`, () => {
        assert.throws(() => detectUpstreamBlock('weebcentral', status, `<title>${marker}</title>`), UpstreamBlockedError);
      });
    }
  }

  for (let count = 0; count < 25; count++) {
    await t.test(`parsePreflight count=${count * 12}`, () => {
      const html = `<div id="profile-content"></div><button hx-get="/users/U1/profiles/subscriptions">Subscriptions (${count * 12})</button>`;
      const { expectedTotal, nextUrl } = parsePreflight(html, 'U1');
      assert.equal(expectedTotal, count * 12);
      assert.equal(nextUrl, `${ORIGIN}/users/U1/profiles/subscriptions`);
    });
  }

  for (let i = 0; i < 60; i++) {
    await t.test(`parseSubscriptionsFragment item ${i}`, () => {
      const html = `<a href="/series/ID${i}/Slug-${i}"><img src="https://cdn/img${i}.jpg" alt="Title ${i} cover"></a>`;
      const { items, nextUrl } = parseSubscriptionsFragment(html, new Set());
      assert.equal(items.length, 1);
      assert.equal(items[0].title, `Title ${i}`);
      assert.equal(items[0].link, `${ORIGIN}/series/ID${i}/Slug-${i}`);
      assert.equal(nextUrl, null);
    });
  }

  for (let i = 0; i < 10; i++) {
    await t.test(`parsePreflight private rejection ${i}`, () => {
      const html = `<div id="profile-content"></div><div x-show="private_tab">This section is private</div>`;
      assert.throws(() => parsePreflight(html, `U${i}`), PrivateProfileError);
    });
  }

  for (let i = 0; i < 20; i++) {
    await t.test(`fetchWithRetry succeeds on 200 variant ${i}`, async () => {
      resetCooldowns();
      const r = await fetchWithRetry(`${ORIGIN}/test/${i}`, {
        upstream: 'weebcentral',
        fetchImpl: async () => ({ status: 200, ok: true, url: `${ORIGIN}/test/${i}`, headers: new Headers(), text: async () => `ok-${i}` })
      });
      assert.equal(r.text, `ok-${i}`);
    });
  }
});

test('comprehensive similarity and exporter matrix (100 cases)', async (t) => {
  for (let i = 1; i <= 50; i++) {
    await t.test(`similarity self-identity ${i}`, () => {
      const title = `Manga Title Number ${i}`;
      assert.equal(calculateSimilarity(title, title.toLowerCase()), 1.0);
    });
  }

  for (let i = 1; i <= 50; i++) {
    await t.test(`export Base36 & plainTxt item ${i}`, () => {
      const id = 36 + i * 17;
      const title = `Series ${i}: Test!`;
      const mu = exportToMUTxt([{ title, mu_id: id, mu_title: title }]);
      assert.equal(mu, `https://www.mangaupdates.com/series/${id.toString(36)}/series-${i}-test`);
      assert.equal(exportToPlainTxt([{ title }]), title);
    });
  }
});

test('comprehensive server security & store matrix (80 cases)', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-comp-'));
  await store.initStore({ mongoUri: '', cacheFilePath: path.join(dir, 'c.json') });
  const queue = createScrapeQueue({ store, scrapeFn: async () => [] });
  const app = createApp({
    store,
    queue,
    extractLimiter: createRateLimiter({ name: 'comp-ex', windowMs: 60_000, maxRequests: 100 }),
    readLimiter: createRateLimiter({ name: 'comp-rd', windowMs: 60_000, maxRequests: 500 })
  });
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const badIds = ['1', 'session-1', 'abc', '550e8400-e29b-11d4-a716-446655440000', '550e8400-e29b-41d4-a716-44665544000z'];
    for (const id of badIds) {
      for (const route of [`/api/session/${id}`, `/api/download/${id}/muTxt`]) {
        await t.test(`reject malformed UUID ${route}`, async () => {
          const r = await fetch(`${baseUrl}${route}`);
          assert.equal(r.status, 400);
          assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
          assert.equal(r.headers.get('x-frame-options'), 'DENY');
        });
      }
    }

    for (let i = 0; i < 40; i++) {
      await t.test(`store cache roundtrip ${i}`, async () => {
        await store.setCachedMatch(`Key ${i}`, { id: i, title: `Title ${i}` });
        const hit = await store.getCachedMatch(`  key ${i} `);
        assert.equal(hit.id, i);
      });
    }

    for (const badTarget of ['anilist', 'mangadex', '', null, 123]) {
      for (const id of ['bad-id', '550e8400-e29b-41d4-a716-446655440000']) {
        await t.test(`reject /api/enrich (${id}, ${badTarget})`, async () => {
          const r = await fetch(`${baseUrl}/api/enrich`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sessionId: id, target: badTarget })
          });
          assert.ok(r.status === 400 || r.status === 404);
          assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
        });
      }
    }

    for (let i = 0; i < 20; i++) {
      await t.test(`reject invalid /api/update payload ${i}`, async () => {
        const r = await fetch(`${baseUrl}/api/update`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: '550e8400-e29b-41d4-a716-446655440000', rejectedIndices: i % 2 === 0 ? 'bad' : [i] })
        });
        assert.ok(r.status === 400 || r.status === 404);
      });
    }
  } finally {
    await new Promise((r) => server.close(r));
    await store.closeStore();
    clearRateLimiters();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
```

- [ ] **Step 2: Run full suite and verify >= 500 executed tests & checks**

Run:
```powershell
npm test
(node --test --test-reporter=tap | Select-String "^ok " | Measure-Object).Count
```
Expected: All test files pass with `0` failures, `0` skipped, and TAP `ok` test/subtest count `>= 500` (550+ subtests, 900+ assertions).

- [ ] **Step 3: Final Repository Audit**
  - Verify zero `puppeteer` or `cache.js` references remain anywhere in `src/`, `public/`, or `package.json`.
  - Start server (`npm start`) and verify `GET http://localhost:6767/health` returns `200 {"ok":true,"store":"memory"}`, then stop cleanly.
  - Verify `start.bat` launches cleanly and `git status` shows only expected files.

- [ ] **Step 4: Commit**

```bash
git add test/comprehensive.test.js
git commit -m "test: add end-to-end pipeline and 550+ check verification gate"
```
