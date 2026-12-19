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
  if (!raw || typeof raw !== 'string') return 'Manga';
  if (MEDIA_KIND_LABELS[raw]) return MEDIA_KIND_LABELS[raw];
  return raw
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}
