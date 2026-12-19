export const PAGE_SIZE = 60;
export const REVIEW_SCORE_THRESHOLD = 0.9;
export const PROFILE_PATH_RE = /^\/users\/([A-Za-z0-9_-]+)\/profiles(?:\/.*)?$/;
export const VALID_TARGETS = Object.freeze(['anilist', 'mangaupdates']);
export const VALID_FILTERS = Object.freeze(['all', 'matched', 'review', 'unmatched', 'mal']);
export const VALID_SORTS = Object.freeze(['original', 'az', 'za', 'score-asc']);

const MEDIA_KIND_LABELS = Object.freeze({
  MANGA: 'Manga',
  ONE_SHOT: 'One Shot',
  NOVEL: 'Novel',
  MANHWA: 'Manhwa',
  MANHUA: 'Manhua'
});

/** Validate a WeebCentral profile URL client-side before calling `/api/extract`. */
export function isValidProfileUrlInput(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { ok: false, userId: null, normalizedUrl: null, reason: 'Profile URL is required.' };
  }
  const trimmed = raw.trim();
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return {
      ok: false,
      userId: null,
      normalizedUrl: null,
      reason: 'Enter a valid URL like https://weebcentral.com/users/{id}/profiles.'
    };
  }

  const host = parsed.hostname.toLowerCase();
  if (host !== 'weebcentral.com' && host !== 'www.weebcentral.com') {
    return { ok: false, userId: null, normalizedUrl: null, reason: 'URL must be on weebcentral.com.' };
  }

  const match = parsed.pathname.match(PROFILE_PATH_RE);
  if (!match) {
    return {
      ok: false,
      userId: null,
      normalizedUrl: null,
      reason: 'Expected format: https://weebcentral.com/users/{id}/profiles.'
    };
  }

  const userId = match[1];
  return {
    ok: true,
    userId,
    normalizedUrl: `https://weebcentral.com/users/${userId}/profiles`,
    reason: null
  };
}

/** Return the first ASCII alphanumeric monogram letter uppercased, or '?'. */
export function getCoverMonogram(title) {
  const match = String(title ?? '').trim().match(/[A-Za-z0-9]/);
  return match ? match[0].toUpperCase() : '?';
}

/** Truncate long WeebCentral user IDs for compact header badges. */
export function truncateUserId(userId) {
  if (!userId || typeof userId !== 'string') return '';
  if (userId.length <= 16) return userId;
  return `${userId.slice(0, 8)}…${userId.slice(-4)}`;
}

/** Format AniList/MangaUpdates media formats cleanly for display. */
export function formatMediaKind(raw) {
  if (!raw || typeof raw !== 'string' || !raw.trim()) return 'Manga';
  if (MEDIA_KIND_LABELS[raw]) return MEDIA_KIND_LABELS[raw];
  return raw
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Classify a subscription's match state for a verification target. */
export function getSubscriptionMatchState(sub, target) {
  if (!VALID_TARGETS.includes(target)) return 'pending';
  const p = target === 'anilist' ? 'al' : 'mu';
  const id = sub?.[`${p}_id`];

  if (id === undefined) return 'pending';
  if (!Number.isInteger(id) || id <= 0) return 'unmatched';

  const matchType = sub?.[`${p}_match_type`];
  const rawScore = sub?.[`${p}_score`];
  const score = typeof rawScore === 'number' && Number.isFinite(rawScore) ? rawScore : 0;

  if (matchType !== 'exact' && score < REVIEW_SCORE_THRESHOLD) {
    return 'review';
  }
  return 'matched';
}

/** Keep current view target if verified, otherwise prefer AniList then MangaUpdates. */
export function resolveActiveViewTarget(enrichment, currentTarget) {
  const alDone = enrichment?.anilist?.status === 'complete';
  const muDone = enrichment?.mangaupdates?.status === 'complete';

  if (currentTarget === 'anilist' && alDone) return 'anilist';
  if (currentTarget === 'mangaupdates' && muDone) return 'mangaupdates';
  if (alDone) return 'anilist';
  if (muDone) return 'mangaupdates';
  return null;
}

/** Aggregate library counts over the full subscription array. */
export function computeLibraryStats(subscriptions = [], enrichment = {}, viewTarget = null) {
  const list = Array.isArray(subscriptions) ? subscriptions : [];
  const alComplete = enrichment?.anilist?.status === 'complete';
  const muComplete = enrichment?.mangaupdates?.status === 'complete';
  const activeTarget = resolveActiveViewTarget(enrichment, viewTarget);

  const uniqueMalIds = new Set();
  let alMatchedIds = 0;
  let alMalEntries = 0;
  let muMatchedIds = 0;
  let activeMatched = 0;
  let activeReview = 0;
  let activeUnmatched = 0;

  for (const sub of list) {
    if (Number.isInteger(sub?.al_id) && sub.al_id > 0) alMatchedIds++;
    if (Number.isInteger(sub?.al_id_mal) && sub.al_id_mal > 0) {
      alMalEntries++;
      uniqueMalIds.add(sub.al_id_mal);
    }
    if (Number.isInteger(sub?.mu_id) && sub.mu_id > 0) muMatchedIds++;

    if (activeTarget) {
      const state = getSubscriptionMatchState(sub, activeTarget);
      if (state === 'matched') activeMatched++;
      else if (state === 'review') activeReview++;
      else if (state === 'unmatched') activeUnmatched++;
    }
  }

  return {
    total: list.length,
    alComplete,
    muComplete,
    alMatchedIds,
    alMalUnique: uniqueMalIds.size,
    alMalEntries,
    muMatchedIds,
    activeTarget,
    activeMatched,
    activeReview,
    activeUnmatched
  };
}

/** Filter and sort subscriptions without mutating input, preserving original indices. */
export function filterAndSortSubscriptions(subscriptions = [], opts = {}) {
  const list = Array.isArray(subscriptions) ? subscriptions : [];
  const q = String(opts?.query ?? '').trim().toLowerCase();
  const filter = VALID_FILTERS.includes(opts?.filter) ? opts.filter : 'all';
  const sort = VALID_SORTS.includes(opts?.sort) ? opts.sort : 'original';
  const viewTarget = VALID_TARGETS.includes(opts?.viewTarget) ? opts.viewTarget : null;

  let rows = list.map((sub, index) => ({ sub, index }));

  if (q.length > 0) {
    rows = rows.filter(({ sub }) => {
      const t1 = String(sub?.title ?? '').toLowerCase();
      const t2 = String(sub?.al_title ?? '').toLowerCase();
      const t3 = String(sub?.mu_title ?? '').toLowerCase();
      return t1.includes(q) || t2.includes(q) || t3.includes(q);
    });
  }

  if (filter === 'mal') {
    rows = rows.filter(({ sub }) => Number.isInteger(sub?.al_id_mal) && sub.al_id_mal > 0);
  } else if (filter !== 'all' && viewTarget) {
    rows = rows.filter(({ sub }) => getSubscriptionMatchState(sub, viewTarget) === filter);
  }

  if (sort === 'az') {
    rows.sort(
      (a, b) =>
        String(a.sub?.title ?? '').localeCompare(String(b.sub?.title ?? ''), undefined, {
          sensitivity: 'base'
        }) || a.index - b.index
    );
  } else if (sort === 'za') {
    rows.sort(
      (a, b) =>
        String(b.sub?.title ?? '').localeCompare(String(a.sub?.title ?? ''), undefined, {
          sensitivity: 'base'
        }) || a.index - b.index
    );
  } else if (sort === 'score-asc' && viewTarget) {
    const p = viewTarget === 'anilist' ? 'al' : 'mu';
    const keyOf = (sub) => {
      const st = getSubscriptionMatchState(sub, viewTarget);
      if (st === 'matched' || st === 'review') {
        const s = sub?.[`${p}_score`];
        return typeof s === 'number' && Number.isFinite(s) ? s : 0;
      }
      return Infinity;
    };
    rows.sort((a, b) => keyOf(a.sub) - keyOf(b.sub) || a.index - b.index);
  } else {
    rows.sort((a, b) => a.index - b.index);
  }

  return rows;
}

const ETA_WINDOW_SIZE = 6;

/** Append a strictly advancing progress sample, retaining the last 6 samples. */
export function updateEtaSamples(samples, nowMs, current) {
  const list = Array.isArray(samples) ? samples : [];
  if (!Number.isFinite(nowMs) || !Number.isFinite(current) || nowMs < 0 || current < 0) {
    return list.slice(-ETA_WINDOW_SIZE);
  }
  if (list.length > 0 && current <= list[list.length - 1].c) {
    return list.slice(-ETA_WINDOW_SIZE);
  }
  return [...list, { t: nowMs, c: current }].slice(-ETA_WINDOW_SIZE);
}

/** Compute smoothed remaining seconds from rolling progress samples, or null if insufficient. */
export function computeSmoothedEta(samples, current, total) {
  if (!Array.isArray(samples) || samples.length < 3) return null;
  if (!Number.isInteger(total) || total <= 0 || current >= total) return null;
  const first = samples[0];
  const last = samples[samples.length - 1];
  const dtSec = (last.t - first.t) / 1000;
  const dc = last.c - first.c;
  if (dtSec <= 0 || dc <= 0) return null;
  return Math.max(0, Math.ceil((total - current) / (dc / dtSec)));
}

/** Format ETA seconds into a calm, rounded human-readable label. */
export function formatEta(seconds) {
  if (seconds === null || !Number.isFinite(seconds)) return 'Estimating...';
  if (seconds <= 0) return 'Almost done...';
  if (seconds < 15) return '< 15s left';
  if (seconds < 60) return `~${Math.ceil(seconds / 5) * 5}s left`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return s > 0 ? `~${m}m ${s}s left` : `~${m}m left`;
}
