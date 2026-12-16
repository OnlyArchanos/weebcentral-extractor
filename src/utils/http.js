import log from './logger.js';
import { UpstreamBlockedError, RateLimitError, UpstreamHttpError, OAuthExpiredError } from './errors.js';

const cooldowns = {
  weebcentral: 0,
  mangaupdates: 0,
  anilist: 0
};

const TITLE_BLOCK_MARKERS = ['just a moment...', 'attention required', 'access denied'];
const BODY_BLOCK_MARKERS = ['cf-challenge', 'challenge-platform', 'cf-turnstile', 'verify you are human'];

/** Sleep for the given number of milliseconds. */
export const defaultDelay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Parse an HTTP Retry-After header (seconds or HTTP-date) into an epoch timestamp in ms.
 */
export function parseRetryAfter(headerValue, fallbackMs = 60_000) {
  const now = Date.now();
  if (typeof headerValue !== 'string' || !headerValue.trim()) {
    return now + fallbackMs;
  }
  const trimmed = headerValue.trim();
  if (/^\d+$/.test(trimmed)) {
    return now + Number(trimmed) * 1000;
  }
  if (!/[a-z]/i.test(trimmed)) {
    return now + fallbackMs;
  }
  const parsed = Date.parse(trimmed);
  if (!Number.isNaN(parsed)) {
    return Math.max(now, parsed);
  }
  return now + fallbackMs;
}

/** Return remaining cooldown duration in milliseconds for an upstream (`>= 0`). */
export function getCooldownRemainingMs(upstream) {
  return Math.max(0, (cooldowns[upstream] || 0) - Date.now());
}

/** Monotonically extend the cooldown timestamp for an upstream. */
export function tripCooldown(upstream, retryAtMs) {
  cooldowns[upstream] = Math.max(cooldowns[upstream] || 0, retryAtMs);
}

/** Reset all upstream cooldowns to 0. */
export function resetCooldowns() {
  for (const key of Object.keys(cooldowns)) {
    cooldowns[key] = 0;
  }
}

/** Extract and lowercase the HTML `<title>` from the leading 4 KB of a response body. */
export function extractHtmlTitle(html = '') {
  const head = String(html).slice(0, 4096);
  const match = head.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return match ? match[1].trim().toLowerCase() : '';
}

/**
 * Inspect status code and response snippet for access denials or anti-bot interstitials.
 * Throws UpstreamBlockedError when detected.
 */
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

/**
 * Fetch a URL with per-attempt AbortController timeout, exponential backoff retries,
 * anti-bot block detection, and per-upstream rate-limit cooldown tracking.
 */
export async function fetchWithRetry(url, options = {}) {
  const {
    upstream = 'weebcentral',
    method = 'GET',
    headers = {},
    body,
    timeoutMs = 15_000,
    maxRetries = 3,
    baseDelayMs = 1_000,
    treat401AsAuthError = false,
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

    let failed = false;
    let fetchError;

    try {
      log.http(`${method} ${url} (attempt ${attempt + 1}/${maxRetries + 1})`);
      res = await fetchImpl(url, { method, headers, body, signal: controller.signal });
      text = await res.text();
    } catch (err) {
      failed = true;
      fetchError = err;
    } finally {
      clearTimeout(timer);
    }

    if (failed) {
      if (attempt < maxRetries) {
        const backoff = Math.min(15_000, baseDelayMs * (2 ** attempt)) + Math.random() * 500;
        await sleepImpl(backoff);
        continue;
      }
      throw new UpstreamHttpError(upstream, 0, `${upstream} request failed: ${fetchError?.message ?? fetchError}`);
    }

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
