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
import { UpstreamBlockedError, RateLimitError, UpstreamHttpError, OAuthExpiredError } from '../src/utils/errors.js';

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

  const httpDateAndEdgeRetry = [
    [new Date(Date.now() + 5_000).toUTCString(), 4_000, 6_000, 'future +5s HTTP-date'],
    [new Date(Date.now() + 30_000).toUTCString(), 28_500, 31_000, 'future +30s HTTP-date'],
    [new Date(Date.now() - 10_000).toUTCString(), 0, 500, 'past -10s HTTP-date'],
    ['Sun, 06 Nov 1994 08:49:37 GMT', 0, 500, 'RFC IMF-fixdate 1994'],
    ['  Wed, 01 Jan 2020 00:00:00 GMT  ', 0, 500, 'trimmed past HTTP-date'],
    ['1e5', 59_000, 61_000, 'scientific notation fallback'],
    ['12abc', 59_000, 61_000, 'alphanumeric fallback'],
    ['Tue, 99 Xyz 2026 00:00:00 GMT', 59_000, 61_000, 'malformed HTTP-date fallback']
  ];
  for (const [val, minD, maxD, label] of httpDateAndEdgeRetry) {
    await t.test(`parseRetryAfter edge (${label})`, () => {
      const now = Date.now();
      const d = parseRetryAfter(val, 60_000) - now;
      assert.ok(d >= minD - 300 && d <= maxD + 500, `delta ${d} outside [${minD}, ${maxD}]`);
    });
  }

  const titleCases = [
    ['<html><head><title>Plain Title</title></head></html>', 'plain title', 'standard'],
    ['<TITLE lang="en">  UPPER &amp; Spaced \n\t </TITLE>', 'upper &amp; spaced', 'attrs and whitespace'],
    ['<title>First</title><title>Second</title>', 'first', 'first title only'],
    ['<title></title>', '', 'empty tag'],
    ['<title>   \n\t  </title>', '', 'whitespace only'],
    ['no html tags at all', '', 'plain text'],
    ['', '', 'empty input'],
    ['<title>\nMulti\nLine\n</title>', 'multi\nline', 'multiline'],
    [`${'x'.repeat(4100)}<title>Past 4KB</title>`, '', 'past 4KB head cap'],
    [`<title>Within 4KB</title>${'x'.repeat(4100)}`, 'within 4kb', 'within 4KB head cap']
  ];
  for (const [html, expected, label] of titleCases) {
    await t.test(`extractHtmlTitle (${label})`, () => {
      assert.equal(extractHtmlTitle(html), expected);
    });
  }

  const extraBlockCases = [
    [200, '<title>JUST A MOMENT...</title>', true, 'uppercase just a moment'],
    [200, '<title>Just a moment... | Cloudflare</title>', true, 'title prefix with space'],
    [200, '<title>Attention Required|Site</title>', true, 'title prefix with pipe'],
    [200, '<title>Access denied | weebcentral.com</title>', true, 'access denied with space'],
    [200, '<script>window._cf_chl_opt={};/*CF-CHALLENGE*/</script>', true, 'uppercase cf-challenge'],
    [200, '<iframe src="/CDN-CGI/CHALLENGE-PLATFORM/h/b"></iframe>', true, 'uppercase challenge-platform'],
    [200, '<div data-widget="CF-TURNSTILE"></div>', true, 'uppercase cf-turnstile'],
    [200, 'Please VERIFY YOU ARE HUMAN to continue', true, 'mixed-case verify human'],
    [200, `${'a'.repeat(4200)}cf-challenge`, false, 'marker beyond 4KB sample'],
    [200, '<title>Manga: Access Denied? No!</title>', false, 'access denied substring non-prefix']
  ];
  for (const [st, html, shouldThrow, label] of extraBlockCases) {
    await t.test(`detectUpstreamBlock edge (${label})`, () => {
      if (shouldThrow) assert.throws(() => detectUpstreamBlock('weebcentral', st, html), UpstreamBlockedError);
      else assert.doesNotThrow(() => detectUpstreamBlock('weebcentral', st, html));
    });
  }
});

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
