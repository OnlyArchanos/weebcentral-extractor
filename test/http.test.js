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

test('extractHtmlTitle normalizes whitespace and case and handles missing titles', () => {
  assert.equal(extractHtmlTitle('<html><head><TITLE>  My Manga List \n</TITLE></head></html>'), 'my manga list');
  assert.equal(extractHtmlTitle('<html><body>no title</body></html>'), '');
});

test('fetchWithRetry trips cooldown when short 429 retries are exhausted and throws UpstreamHttpError on 502 exhaustion', async () => {
  let calls = 0;
  await assert.rejects(
    () =>
      fetchWithRetry('https://api.mangaupdates.com/v1/series/search', {
        upstream: 'mangaupdates',
        maxRetries: 1,
        sleepImpl: async () => {},
        fetchImpl: async () => {
          calls++;
          return mockRes({ status: 429, headers: { 'retry-after': '2' } });
        }
      }),
    RateLimitError
  );
  assert.equal(calls, 2);
  assert.ok(getCooldownRemainingMs('mangaupdates') > 0);

  await assert.rejects(
    () =>
      fetchWithRetry('https://weebcentral.com/bad-gateway', {
        upstream: 'weebcentral',
        maxRetries: 1,
        baseDelayMs: 1,
        sleepImpl: async () => {},
        fetchImpl: async () => mockRes({ status: 502, text: 'Bad Gateway' })
      }),
    (err) => err instanceof UpstreamHttpError && err.status === 502
  );
});
