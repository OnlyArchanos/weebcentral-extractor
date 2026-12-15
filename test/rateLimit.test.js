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

test('Phase 1 matrix: 20 isolated client IPs enforce exact quota independently', async (t) => {
  const mw = createRateLimiter({ name: 'matrix', windowMs: 60_000, maxRequests: 3 });
  for (let i = 1; i <= 20; i++) {
    await t.test(`IP 192.168.1.${i}`, () => {
      const ip = `192.168.1.${i}`;
      assert.equal(invoke(mw, ip).nextCalled, true);
      assert.equal(invoke(mw, ip).nextCalled, true);
      assert.equal(invoke(mw, ip).nextCalled, true);
      assert.equal(invoke(mw, ip).statusCode, 429);
    });
  }
});

test('Phase 1 matrix: proxy/socket fallback and quota/header contract across limits', async (t) => {
  const ipResolutionCases = [
    ['ip precedes socket', { ip: '10.1.0.1', socket: { remoteAddress: '10.1.0.2' } }, { ip: '10.1.0.2' }],
    ['ipv4-mapped ipv6 socket', { socket: { remoteAddress: '::ffff:127.0.0.1' } }, { ip: '::ffff:127.0.0.2' }],
    ['ipv6 socket', { socket: { remoteAddress: '2001:db8::1' } }, { ip: '2001:db8::2' }],
    ['empty ip falls back to socket', { ip: '', socket: { remoteAddress: '172.16.0.5' } }, { ip: '172.16.0.6' }],
    ['missing ip and socket uses unknown', {}, { ip: '172.16.0.7' }],
    ['empty socket uses unknown', { socket: {} }, { ip: '172.16.0.8' }]
  ];
  for (const [label, req, peerReq] of ipResolutionCases) {
    await t.test(`IP resolution (${label})`, () => {
      const mw = createRateLimiter({ name: `ip-${label}`, windowMs: 60_000, maxRequests: 1 });
      assert.equal(invoke(mw, req).nextCalled, true);
      assert.equal(invoke(mw, req).statusCode, 429);
      assert.equal(invoke(mw, peerReq).nextCalled, true);
    });
  }

  for (const maxRequests of [1, 2, 3, 4, 5, 6]) {
    await t.test(`quota/header contract maxRequests=${maxRequests}`, () => {
      const mw = createRateLimiter({ name: `quota-${maxRequests}`, windowMs: 30_000, maxRequests });
      const isolated = createRateLimiter({ name: `other-${maxRequests}`, windowMs: 30_000, maxRequests: 1 });
      for (let i = 0; i < maxRequests; i++) {
        assert.equal(invoke(mw, '203.0.113.10').nextCalled, true);
      }
      const blocked = invoke(mw, '203.0.113.10');
      assert.equal(blocked.nextCalled, false);
      assert.equal(blocked.statusCode, 429);
      const retryHeader = Number(blocked.headers['retry-after']);
      assert.ok(Number.isInteger(retryHeader) && retryHeader >= 1 && retryHeader <= 30);
      assert.equal(blocked.body.code, 'rate_limited');
      assert.equal(blocked.body.retryAfterSeconds, retryHeader);
      assert.equal(invoke(isolated, '203.0.113.10').nextCalled, true);
    });
  }
});
