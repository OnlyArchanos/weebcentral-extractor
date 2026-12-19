import * as defaultStore from './store.js';
import { fetchWithRetry, defaultDelay } from './http.js';
import { calculateSimilarity, normalizeAlphanumeric } from './similarity.js';
import { RateLimitError, UpstreamBlockedError } from './errors.js';
import log, { divider } from './logger.js';

const ANILIST_GRAPHQL_URL = 'https://graphql.anilist.co';
const ANILIST_DELAY_MS = 2_100;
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
    let bestWasPrimaryExact = false;
    let synonymOnlyExactCount = 0;

    for (const media of mediaList) {
      if (!media || !Number.isInteger(media.id) || media.id <= 0) continue;

      const primaryCandidates = [
        media.title?.english,
        media.title?.romaji,
        media.title?.native
      ].filter((c) => typeof c === 'string' && c.trim());

      const synonymCandidates = (Array.isArray(media.synonyms) ? media.synonyms : [])
        .filter((c) => typeof c === 'string' && c.trim());

      const candidates = [...primaryCandidates, ...synonymCandidates];

      const isPrimaryExact =
        Boolean(normalizedSearch) &&
        primaryCandidates.some((candidate) => normalizeAlphanumeric(candidate) === normalizedSearch);
      const isSynonymExact =
        !isPrimaryExact &&
        Boolean(normalizedSearch) &&
        synonymCandidates.some((candidate) => normalizeAlphanumeric(candidate) === normalizedSearch);
      const isExactBase = isPrimaryExact || isSynonymExact;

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
      const isTie = bestMatch !== null && score === highestScore;
      const isMalTieBreak = isTie && Boolean(media.idMal) && !bestMatch.idMal;
      const isPrimaryTieBreak =
        isTie &&
        Boolean(media.idMal) === Boolean(bestMatch.idMal) &&
        isPrimaryExact &&
        !bestWasPrimaryExact;

      if (isBetterScore) {
        highestScore = score;
        bestMatch = media;
        bestWasExactBase = isExactBase;
        bestWasPrimaryExact = isPrimaryExact;
        synonymOnlyExactCount = isSynonymExact ? 1 : 0;
      } else if (isTie) {
        if (isSynonymExact) {
          synonymOnlyExactCount++;
        }
        if (isMalTieBreak || isPrimaryTieBreak) {
          bestMatch = media;
          bestWasExactBase = isExactBase;
          bestWasPrimaryExact = isPrimaryExact;
        }
      }
    }

    if (!bestMatch || highestScore < 0.4) {
      log.warn(`No good AniList match for "${title}"`);
      return null;
    }

    const isAmbiguousSynonymMatch =
      bestWasExactBase && !bestWasPrimaryExact && synonymOnlyExactCount >= 2;
    const clampedScore = isAmbiguousSynonymMatch
      ? Math.min(0.85, Math.max(0, highestScore))
      : Math.min(1.0, Math.max(0, highestScore));
    const matchType = bestWasExactBase && !isAmbiguousSynonymMatch && clampedScore >= 0.99 ? 'exact' : 'fuzzy';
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
