import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isAniListOAuthConfigured,
  generateOAuthState,
  buildAuthorizeUrl,
  exchangeCodeForToken
} from '../src/utils/anilistOAuth.js';
import { ValidationError, UpstreamHttpError } from '../src/utils/errors.js';

const ENV = {
  ANILIST_CLIENT_ID: 'client-123',
  ANILIST_CLIENT_SECRET: 'secret-xyz',
  ANILIST_REDIRECT_URI: 'https://app.example.com/api/auth/anilist/callback'
};

test('isAniListOAuthConfigured requires all three env vars', () => {
  assert.equal(isAniListOAuthConfigured(ENV), true);
  assert.equal(isAniListOAuthConfigured({ ...ENV, ANILIST_CLIENT_SECRET: '' }), false);
  assert.equal(isAniListOAuthConfigured({}), false);
});

test('generateOAuthState produces unique 48-char hex and buildAuthorizeUrl encodes params', () => {
  const s1 = generateOAuthState();
  const s2 = generateOAuthState();
  assert.match(s1, /^[0-9a-f]{48}$/);
  assert.notEqual(s1, s2);

  const url = new URL(buildAuthorizeUrl(s1, ENV));
  assert.equal(url.origin + url.pathname, 'https://anilist.co/api/v2/oauth/authorize');
  assert.equal(url.searchParams.get('client_id'), 'client-123');
  assert.equal(url.searchParams.get('redirect_uri'), ENV.ANILIST_REDIRECT_URI);
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('state'), s1);

  assert.throws(() => buildAuthorizeUrl(s1, {}), ValidationError);
  assert.throws(() => buildAuthorizeUrl('', ENV), ValidationError);
});

test('exchangeCodeForToken handles success, error statuses, invalid JSON, and network failure', async () => {
  const res = await exchangeCodeForToken('auth_code_1', {
    env: ENV,
    fetchImpl: async (url, init) => {
      assert.equal(url, 'https://anilist.co/api/v2/oauth/token');
      const body = JSON.parse(init.body);
      assert.equal(body.grant_type, 'authorization_code');
      assert.equal(body.client_id, ENV.ANILIST_CLIENT_ID);
      assert.equal(body.client_secret, ENV.ANILIST_CLIENT_SECRET);
      assert.equal(body.redirect_uri, ENV.ANILIST_REDIRECT_URI);
      assert.equal(body.code, 'auth_code_1');
      return { ok: true, status: 200, text: async () => JSON.stringify({ access_token: 'tok_abc', expires_in: 31536000 }) };
    }
  });
  assert.deepEqual(res, { accessToken: 'tok_abc', expiresIn: 31536000 });

  await assert.rejects(
    () => exchangeCodeForToken('bad', { env: ENV, fetchImpl: async () => ({ ok: false, status: 400, text: async () => '{"error":"invalid_grant"}' }) }),
    UpstreamHttpError
  );
  await assert.rejects(
    () => exchangeCodeForToken('missing_tok', { env: ENV, fetchImpl: async () => ({ ok: true, status: 200, text: async () => '{}' }) }),
    UpstreamHttpError
  );
  await assert.rejects(
    () => exchangeCodeForToken('net_err', { env: ENV, fetchImpl: async () => { throw new Error('ECONNRESET'); } }),
    UpstreamHttpError
  );
});

test('Phase 3 matrix: OAuth config matrix, URL encoding, CSRF entropy & error responses (30 cases)', async (t) => {
  const cfgCases = [
    [{}, false],
    [{ ANILIST_CLIENT_ID: '1' }, false],
    [{ ANILIST_CLIENT_ID: '1', ANILIST_CLIENT_SECRET: '2' }, false],
    [{ ANILIST_CLIENT_ID: '1', ANILIST_CLIENT_SECRET: '2', ANILIST_REDIRECT_URI: '' }, false],
    [ENV, true]
  ];
  for (let i = 0; i < cfgCases.length; i++) {
    await t.test(`config check #${i}`, () => {
      assert.equal(isAniListOAuthConfigured(cfgCases[i][0]), cfgCases[i][1]);
    });
  }

  const seen = new Set();
  for (let i = 1; i <= 10; i++) {
    await t.test(`48-char CSRF state unique #${i}`, () => {
      const st = generateOAuthState();
      assert.match(st, /^[0-9a-f]{48}$/);
      assert.equal(seen.has(st), false);
      seen.add(st);
    });
  }

  for (const status of [400, 401, 403, 404, 500, 502, 503]) {
    await t.test(`exchangeCodeForToken rejects HTTP ${status}`, async () => {
      await assert.rejects(
        () => exchangeCodeForToken('c', { env: ENV, fetchImpl: async () => ({ ok: false, status, text: async () => '{"message":"err"}' }) }),
        UpstreamHttpError
      );
    });
  }

  for (const badBody of ['', 'not-json', '{"expires_in":10}', '{"access_token":""}']) {
    await t.test(`exchangeCodeForToken rejects bad payload ${JSON.stringify(badBody)}`, async () => {
      await assert.rejects(
        () => exchangeCodeForToken('c', { env: ENV, fetchImpl: async () => ({ ok: true, status: 200, text: async () => badBody }) }),
        UpstreamHttpError
      );
    });
  }

  for (const badCode of ['', null, undefined, 123]) {
    await t.test(`exchangeCodeForToken rejects bad code ${JSON.stringify(badCode)}`, async () => {
      await assert.rejects(() => exchangeCodeForToken(badCode, { env: ENV }), ValidationError);
    });
  }
});
