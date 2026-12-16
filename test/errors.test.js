import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AppError,
  ValidationError,
  ProfileNotFoundError,
  PrivateProfileError,
  UpstreamBlockedError,
  RateLimitError,
  UpstreamHttpError,
  OAuthExpiredError
} from '../src/utils/errors.js';

test('error taxonomy sets prototype chain, codes, HTTP statuses, and sanitized Retry-After', () => {
  const cases = [
    [new ValidationError('bad url'), ValidationError, 'validation_error', 400, null],
    [new ProfileNotFoundError(), ProfileNotFoundError, 'profile_not_found', 404, null],
    [new PrivateProfileError(), PrivateProfileError, 'private_profile', 403, null],
    [new UpstreamBlockedError('weebcentral', 403), UpstreamBlockedError, 'upstream_blocked', 502, null],
    [new RateLimitError('mangaupdates', 45), RateLimitError, 'rate_limited', 429, 45],
    [new RateLimitError('weebcentral', 0), RateLimitError, 'rate_limited', 429, 60],
    [new RateLimitError('weebcentral', -10), RateLimitError, 'rate_limited', 429, 1],
    [new RateLimitError('weebcentral', Number.NaN), RateLimitError, 'rate_limited', 429, 60],
    [new UpstreamHttpError('weebcentral', 503), UpstreamHttpError, 'upstream_http_error', 502, null],
    [new OAuthExpiredError(), OAuthExpiredError, 'oauth_expired', 401, null]
  ];

  for (const [err, Cls, code, httpStatus, retryAfter] of cases) {
    assert.ok(err instanceof Error);
    assert.ok(err instanceof AppError);
    assert.ok(err instanceof Cls);
    assert.equal(err.name, Cls.name);
    assert.equal(err.code, code);
    assert.equal(err.httpStatus, httpStatus);
    assert.equal(err.retryAfterSeconds, retryAfter);
    assert.ok(typeof err.message === 'string' && err.message.length > 0);
  }
});

test('OAuthExpiredError sets 401 status, oauth_expired code, and preserves custom/default message', () => {
  const def = new OAuthExpiredError();
  assert.ok(def instanceof Error);
  assert.ok(def instanceof AppError);
  assert.ok(def instanceof OAuthExpiredError);
  assert.equal(def.name, 'OAuthExpiredError');
  assert.equal(def.code, 'oauth_expired');
  assert.equal(def.httpStatus, 401);
  assert.equal(def.retryAfterSeconds, null);
  assert.match(def.message, /expired or was revoked/i);

  const custom = new OAuthExpiredError('Token missing');
  assert.equal(custom.message, 'Token missing');
  assert.equal(custom.httpStatus, 401);

  const emptyFallback = new OAuthExpiredError('');
  assert.ok(emptyFallback.message.length > 0);
  assert.match(emptyFallback.message, /expired or was revoked/i);
});

test('RateLimitError sanitizes fractional, non-positive, and non-finite Retry-After values', () => {
  assert.equal(new RateLimitError('x', 0.2).retryAfterSeconds, 1);
  assert.equal(new RateLimitError('x', 0).retryAfterSeconds, 60);
  assert.equal(new RateLimitError('x', -0).retryAfterSeconds, 60);
  assert.equal(new RateLimitError('x', -10).retryAfterSeconds, 1);
  assert.equal(new RateLimitError('x', Number.NaN).retryAfterSeconds, 60);
  assert.equal(new RateLimitError('x', Number.POSITIVE_INFINITY).retryAfterSeconds, 60);
  assert.equal(new RateLimitError('x', undefined).retryAfterSeconds, 60);
  assert.equal(new RateLimitError('x', null).retryAfterSeconds, 60);
  assert.equal(new RateLimitError('x', '12.3').retryAfterSeconds, 13);
});

test('AppError defaults and upstream metadata properties are preserved', () => {
  const base = new AppError('boom');
  assert.equal(base.name, 'AppError');
  assert.equal(base.code, 'internal_error');
  assert.equal(base.httpStatus, 500);
  assert.equal(base.retryAfterSeconds, null);

  const blocked = new UpstreamBlockedError('weebcentral', 403);
  assert.equal(blocked.httpStatus, 502);
  assert.equal(blocked.upstream, 'weebcentral');
  assert.equal(blocked.status, 403);

  const upstreamErr = new UpstreamHttpError('mangaupdates', 503, 'custom msg');
  assert.equal(upstreamErr.httpStatus, 502);
  assert.equal(upstreamErr.upstream, 'mangaupdates');
  assert.equal(upstreamErr.status, 503);
  assert.equal(upstreamErr.message, 'custom msg');

  const rateLimited = new RateLimitError('mangaupdates', 30);
  assert.equal(rateLimited.upstream, 'mangaupdates');
});

test('Phase 1 matrix: OAuthExpiredError custom/default messages and serialization (10 cases)', async (t) => {
  const inputs = [
    undefined, '', 'expired', 'revoked', 'invalid grant',
    'bad bearer', 'session ended', '401 Unauthorized', 'token timeout', 'retry login'
  ];
  for (const msg of inputs) {
    await t.test(`OAuthExpiredError(${JSON.stringify(msg)})`, () => {
      const err = new OAuthExpiredError(msg);
      assert.equal(err.name, 'OAuthExpiredError');
      assert.equal(err.code, 'oauth_expired');
      assert.equal(err.httpStatus, 401);
      assert.equal(err.retryAfterSeconds, null);
      assert.ok(err.message.length > 0);
      assert.ok(err instanceof AppError);
    });
  }
});
