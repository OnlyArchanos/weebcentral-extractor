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

/** Validate and normalize a WeebCentral profile URL into `{ userId, profileUrl }`. */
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

/** Extract the user ID from a WeebCentral profile URL, or return null if invalid. */
export function extractUserId(url) {
  try {
    return normalizeProfileUrl(url).userId;
  } catch {
    return null;
  }
}

/** Extract the first URL from an HTML `srcset` attribute string. */
export function firstSrcsetUrl(srcset) {
  if (!srcset || typeof srcset !== 'string') return null;
  const first = srcset.split(',')[0].trim().split(/\s+/)[0];
  return first || null;
}

/** Resolve a URL against `ORIGIN`, rejecting malformed or off-origin URLs. */
function resolveSameOriginUrl(raw, context = 'URL') {
  let parsed;
  try {
    parsed = new URL(raw, ORIGIN);
  } catch {
    throw new UpstreamHttpError('weebcentral', 200, `Malformed ${context} from WeebCentral.`);
  }
  if (parsed.origin !== ORIGIN) {
    throw new UpstreamHttpError('weebcentral', 200, `Unexpected off-origin ${context} from WeebCentral.`);
  }
  return parsed.href;
}

/** Parse the profile preflight HTML for subscription count and initial HTMX fragment URL. */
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
    ? resolveSameOriginUrl(rawHxGet, 'hx-get URL')
    : `${ORIGIN}/users/${userId}/profiles/subscriptions?limit=12&offset=0`;

  return { expectedTotal, nextUrl };
}

/** Parse an HTMX subscriptions HTML fragment into deduplicated items and the next page URL. */
export function parseSubscriptionsFragment(html, seenKeys = new Set()) {
  const $ = cheerio.load(html);
  const items = [];

  $('a[href*="/series/"]').each((_, el) => {
    const anchor = $(el);
    const href = anchor.attr('href');
    if (!href) return;

    let link;
    try {
      link = resolveSameOriginUrl(href, 'series URL');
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
      nextUrl = resolveSameOriginUrl(rawNext, 'hx-get URL');
    }
  }

  return { items, nextUrl };
}

/** Scrape all public subscriptions for a WeebCentral user ID via direct HTTP + HTMX pagination. */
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
    const resolved = new URL(preflightRes.url, ORIGIN);
    if (resolved.origin !== ORIGIN || !resolved.pathname.startsWith(`/users/${userId}/profiles`)) {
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
  const visitedUrls = new Set([initialUrl]);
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

    if (!nextUrl || visitedUrls.has(nextUrl)) {
      break;
    }
    visitedUrls.add(nextUrl);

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
