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
  const { fetchImpl = globalThis.fetch, sleepImpl = defaultDelay, delayMs = 2_100 } = options;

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

    const isAniListAuthError = (err) =>
      err?.status === 401 ||
      ((err?.status === 400 || err?.status == null) && /invalid token/i.test(String(err?.message ?? '')));
    if (Array.isArray(data?.errors) && data.errors.some(isAniListAuthError)) {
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
  const collection = listRes.data?.data?.MediaListCollection;
  if (!listRes.res.ok || listRes.data?.errors?.length || !collection || !Array.isArray(collection.lists)) {
    throw new UpstreamHttpError('anilist', listRes.res.status || 502, 'Could not read existing AniList manga list.');
  }

  const existingIds = new Set();
  const lists = collection.lists;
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
