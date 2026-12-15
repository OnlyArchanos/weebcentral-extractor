import test from 'node:test';
import assert from 'node:assert/strict';
import { createRateLimiter, clearRateLimiters, stopRateLimiterTimers } from '../src/middleware/rateLimit.js';

function invoke(mw, reqOrIp = '1.2.3.4') {
  const req = typeof reqOrIp === 'string' ? { ip: reqOrIp } : reqOrIp;
  let nextCalled = false;
  let statusCode = 200;
  let body = null;
  const headers = {};
  mw(
    req,
    {
      setHeader: (k, v) => { headers[k.toLowerCase()] = v; },
      status: (c) => { statusCode = c; return { json: (b) => { body = b; } }; }
    },
    () => { nextCalled = true; }
  );
  return { nextCalled, statusCode, body, headers };
}

test.after(() => stopRateLimiterTimers());
test.beforeEach(() => clearRateLimiters());

test('createRateLimiter enforces maxRequests, sets Retry-After, isolates IPs/names, and resets after window', async () => {
  const mwA = createRateLimiter({ name: 'a', windowMs: 40, maxRequests: 2 });
  const mwB = createRateLimiter({ name: 'b', windowMs: 40, maxRequests: 1 });

  assert.equal(invoke(mwA, '10.0.0.1').nextCalled, true);
  assert.equal(invoke(mwA, '10.0.0.1').nextCalled, true);
  const blocked = invoke(mwA, '10.0.0.1');
  assert.equal(blocked.nextCalled, false);
  assert.equal(blocked.statusCode, 429);
  assert.ok(Number(blocked.headers['retry-after']) >= 1);
  assert.equal(blocked.body.code, 'rate_limited');

  assert.equal(invoke(mwA, '10.0.0.2').nextCalled, true);
  assert.equal(invoke(mwB, '10.0.0.1').nextCalled, true);

  await new Promise((r) => setTimeout(r, 55));
  assert.equal(invoke(mwA, '10.0.0.1').nextCalled, true);
});

test('createRateLimiter falls back to socket remoteAddress or unknown and clearRateLimiters resets buckets', () => {
  const mw = createRateLimiter({ name: 'fallback', windowMs: 60_000, maxRequests: 1 });

  assert.equal(invoke(mw, { socket: { remoteAddress: '192.168.1.5' } }).nextCalled, true);
  const blockedSocket = invoke(mw, { socket: { remoteAddress: '192.168.1.5' } });
  assert.equal(blockedSocket.nextCalled, false);
  assert.equal(blockedSocket.statusCode, 429);
  assert.equal(typeof blockedSocket.body.error, 'string');
  assert.ok(blockedSocket.body.retryAfterSeconds >= 1);

  assert.equal(invoke(mw, {}).nextCalled, true);
  assert.equal(invoke(mw, {}).statusCode, 429);

  clearRateLimiters();
  assert.equal(invoke(mw, { socket: { remoteAddress: '192.168.1.5' } }).nextCalled, true);
  assert.equal(invoke(mw, {}).nextCalled, true);
});
