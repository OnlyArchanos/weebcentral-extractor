/**
 * Base operational error carrying HTTP status and structured code.
 */
export class AppError extends Error {
  constructor(message, { code = 'internal_error', httpStatus = 500, retryAfterSeconds = null } = {}) {
    super(message);
    this.name = this.constructor.name;
    this.code = code;
    this.httpStatus = httpStatus;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export class ValidationError extends AppError {
  constructor(message) {
    super(message, { code: 'validation_error', httpStatus: 400 });
  }
}

export class ProfileNotFoundError extends AppError {
  constructor(message = 'WeebCentral profile not found. Check the URL and try again.') {
    super(message, { code: 'profile_not_found', httpStatus: 404 });
  }
}

export class PrivateProfileError extends AppError {
  constructor(
    message = 'This WeebCentral profile or its subscriptions are Private. Set your profile to Public and try again.'
  ) {
    super(message, { code: 'private_profile', httpStatus: 403 });
  }
}

export class UpstreamBlockedError extends AppError {
  constructor(upstream, status, message) {
    super(
      message || `${upstream} blocked the request (HTTP ${status}). Please try again later.`,
      { code: 'upstream_blocked', httpStatus: 502 }
    );
    this.upstream = upstream;
    this.status = status;
  }
}

export class RateLimitError extends AppError {
  constructor(upstream, retryAfterSeconds = 60, message) {
    const parsed = Number(retryAfterSeconds);
    const waitSec = Number.isFinite(parsed) && parsed !== 0 ? Math.max(1, Math.ceil(parsed)) : 60;
    super(
      message || `${upstream} is rate-limiting requests. Please retry in ${waitSec}s.`,
      { code: 'rate_limited', httpStatus: 429, retryAfterSeconds: waitSec }
    );
    this.upstream = upstream;
  }
}

export class UpstreamHttpError extends AppError {
  constructor(upstream, status, message) {
    super(
      message || `${upstream} returned an unexpected error (HTTP ${status}).`,
      { code: 'upstream_http_error', httpStatus: 502 }
    );
    this.upstream = upstream;
    this.status = status;
  }
}

export class OAuthExpiredError extends AppError {
  constructor(
    message = 'Your AniList authorization expired or was revoked. Please reconnect and try again.'
  ) {
    super(
      message || 'Your AniList authorization expired or was revoked. Please reconnect and try again.',
      { code: 'oauth_expired', httpStatus: 401 }
    );
  }
}
