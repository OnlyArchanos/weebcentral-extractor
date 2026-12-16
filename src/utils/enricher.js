import * as defaultStore from './store.js';
import { fetchWithRetry, defaultDelay } from './http.js';
import { RateLimitError, UpstreamBlockedError } from './errors.js';
import log, { divider } from './logger.js';

import { calculateSimilarity, normalizeAlphanumeric } from './similarity.js';
export { calculateSimilarity };

/**
 * Format a MangaUpdates series record for cache and session storage.
 */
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

/**
 * Reset the internal MangaUpdates request pacing delay and timestamp (useful for tests).
 */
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

/**
 * Search MangaUpdates for a title, using the store cache first and applying retry/rate-limit handling.
 * Propagates RateLimitError and UpstreamBlockedError so callers can abort enrichment cleanly.
 * @param {string} title
 * @param {Object} [options]
 * @returns {Promise<Object|null>}
 */
export async function fetchBestMangaUpdatesMatch(title, options = {}) {
  const { store = defaultStore, fetchImpl, sleepImpl = defaultDelay } = options;

  const cached = await store.getCachedMatch(title, 'mangaupdates');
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
    await store.setCachedMatch(title, finalResult, 'mangaupdates');
    return finalResult;
  } catch (error) {
    if (error instanceof RateLimitError || error instanceof UpstreamBlockedError) {
      throw error;
    }
    log.error(`MU fetch failed for "${title}": ${error.message}`);
    return null;
  }
}

/**
 * Enrich a list of subscriptions with MangaUpdates metadata using bounded concurrency.
 * @param {Array<Object>} subscriptions
 * @param {Function|null} [onProgress]
 * @param {Object} [options]
 * @returns {Promise<Array<Object>>}
 */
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
