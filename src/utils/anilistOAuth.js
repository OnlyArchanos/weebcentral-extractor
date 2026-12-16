import crypto from 'crypto';
import { ValidationError, UpstreamHttpError } from './errors.js';

const AUTHORIZE_URL = 'https://anilist.co/api/v2/oauth/authorize';
const TOKEN_URL = 'https://anilist.co/api/v2/oauth/token';

/** Return whether all required AniList OAuth env vars are set. */
export function isAniListOAuthConfigured(env = process.env) {
  return Boolean(
    env?.ANILIST_CLIENT_ID &&
    env?.ANILIST_CLIENT_SECRET &&
    env?.ANILIST_REDIRECT_URI
  );
}

/** Generate a cryptographically random 48-character hex CSRF state token. */
export function generateOAuthState() {
  return crypto.randomBytes(24).toString('hex');
}

/** Build the AniList OAuth 2.0 authorization URL with CSRF `state`. */
export function buildAuthorizeUrl(state, env = process.env) {
  if (!isAniListOAuthConfigured(env)) {
    throw new ValidationError('AniList OAuth is not configured on the server.');
  }
  if (!state || typeof state !== 'string') {
    throw new ValidationError('Invalid OAuth state parameter.');
  }

  const params = new URLSearchParams({
    client_id: env.ANILIST_CLIENT_ID,
    redirect_uri: env.ANILIST_REDIRECT_URI,
    response_type: 'code',
    state
  });
  return `${AUTHORIZE_URL}?${params.toString()}`;
}

/** Exchange an authorization code for a short-lived AniList user access token. */
export async function exchangeCodeForToken(
  code,
  { fetchImpl = globalThis.fetch, env = process.env, timeoutMs = 15_000 } = {}
) {
  if (!isAniListOAuthConfigured(env)) {
    throw new ValidationError('AniList OAuth is not configured on the server.');
  }
  if (!code || typeof code !== 'string') {
    throw new ValidationError('Missing AniList authorization code.');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let res;
  let text = '';
  try {
    res = await fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        client_id: env.ANILIST_CLIENT_ID,
        client_secret: env.ANILIST_CLIENT_SECRET,
        redirect_uri: env.ANILIST_REDIRECT_URI,
        code
      }),
      signal: controller.signal
    });
    text = await res.text();
  } catch (err) {
    throw new UpstreamHttpError('anilist', 0, `AniList token exchange failed: ${err?.message ?? err}`);
  } finally {
    clearTimeout(timer);
  }

  let data = {};
  try {
    data = JSON.parse(text);
  } catch {
    data = {};
  }

  if (!res.ok || !data?.access_token) {
    const detail = data?.error_description || data?.message || `HTTP ${res.status}`;
    throw new UpstreamHttpError(
      'anilist',
      res.status || 502,
      `AniList OAuth token exchange rejected (${detail}).`
    );
  }

  return {
    accessToken: data.access_token,
    expiresIn: data.expires_in ?? null
  };
}
