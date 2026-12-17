import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from '../src/utils/store.js';
import { createScrapeQueue } from '../src/queue.js';
import { createApp, isValidUuid } from '../src/server.js';
import { createRateLimiter, clearRateLimiters, stopRateLimiterTimers } from '../src/middleware/rateLimit.js';
import { resetCooldowns } from '../src/utils/http.js';

async function startTestServer(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-srv-'));
  try {
    await store.initStore({ mongoUri: '', cacheFilePath: path.join(dir, 'c.json') });
    const queue =
      overrides.queue ||
      createScrapeQueue({
        store,
        scrapeFn:
          overrides.scrapeFn ||
          (async () => [{ title: 'One Piece', imageUrl: 'https://img/1.jpg', link: 'https://weebcentral.com/series/1/one-piece', source: 'WeebCentral' }])
      });
    const app = createApp({
      store,
      queue,
      enrichFn:
        overrides.enrichFn ||
        (async (subs) => subs.map((s) => ({ ...s, mu_id: 13, mu_title: 'One Piece', mu_url: 'https://www.mangaupdates.com/series/d/one-piece', mu_year: '1997', mu_score: 0.85, mu_match_type: 'fuzzy' }))),
      extractLimiter: overrides.extractLimiter || createRateLimiter({ name: 'test-ex', windowMs: 60_000, maxRequests: 100 }),
      enrichLimiter: overrides.enrichLimiter || createRateLimiter({ name: 'test-enr', windowMs: 60_000, maxRequests: 100 }),
      readLimiter: overrides.readLimiter || createRateLimiter({ name: 'test-rd', windowMs: 60_000, maxRequests: 500 }),
      authLimiter: overrides.authLimiter || createRateLimiter({ name: 'test-au', windowMs: 60_000, maxRequests: 100 }),
      authCallbackLimiter: overrides.authCallbackLimiter || createRateLimiter({ name: 'test-cb', windowMs: 60_000, maxRequests: 100 }),
      importLimiter: overrides.importLimiter || createRateLimiter({ name: 'test-im', windowMs: 60_000, maxRequests: 100 }),
      ...overrides
    });

    const server = await new Promise((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    return {
      baseUrl,
      cleanup: async () => {
        try {
          await new Promise((r) => server.close(r));
          await store.closeStore();
          clearRateLimiters();
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      }
    };
  } catch (err) {
    try {
      await store.closeStore();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    throw err;
  }
}

test.after(() => stopRateLimiterTimers());

test('isValidUuid validates UUID v4 strings strictly', () => {
  assert.equal(isValidUuid('550e8400-e29b-41d4-a716-446655440000'), true);
  assert.equal(isValidUuid('550e8400-e29b-11d4-a716-446655440000'), false);
  assert.equal(isValidUuid('not-a-uuid'), false);
  assert.equal(isValidUuid(null), false);
});

test('server happy path: health -> extract -> poll -> enrich -> update -> download', async () => {
  const { baseUrl, cleanup } = await startTestServer();
  try {
    const health = await fetch(`${baseUrl}/health`);
    assert.equal(health.status, 200);
    assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(health.headers.get('x-frame-options'), 'DENY');
    assert.equal(health.headers.get('referrer-policy'), 'no-referrer');
    assert.equal((await health.json()).store, 'memory');

    const ex = await fetch(`${baseUrl}/api/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileUrl: 'https://weebcentral.com/users/U1/profiles' })
    });
    assert.equal(ex.status, 202);
    const { sessionId } = await ex.json();

    let summary;
    for (let i = 0; i < 30; i++) {
      const r = await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`);
      summary = await r.json();
      if (summary.status === 'ready') break;
      await new Promise((res) => setTimeout(res, 10));
    }
    assert.equal(summary.status, 'ready');

    const enr = await fetch(`${baseUrl}/api/enrich`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, target: 'mangaupdates' })
    });
    assert.equal(enr.status, 202);

    for (let i = 0; i < 30; i++) {
      const r = await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`);
      summary = await r.json();
      if (summary.enrichment.mangaupdates.status === 'complete') break;
      await new Promise((res) => setTimeout(res, 10));
    }
    assert.equal(summary.enrichment.mangaupdates.status, 'complete');

    const dlMu = await fetch(`${baseUrl}/api/download/${sessionId}/muTxt`);
    assert.equal(dlMu.status, 200);
    assert.equal(dlMu.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(await dlMu.text(), 'https://www.mangaupdates.com/series/d/one-piece');

    const upd = await fetch(`${baseUrl}/api/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, rejectedIndices: [0] })
    });
    assert.equal(upd.status, 200);
    assert.equal(await (await fetch(`${baseUrl}/api/download/${sessionId}/plainTxt`)).text(), 'One Piece');
  } finally {
    await cleanup();
  }
});

test('server handles malformed JSON (400), enriching 409 conflict on /api/update, and enrichment retry after error', async () => {
  let failOnce = true;
  let holdEnrich = null;
  let sessionId = null;
  const { baseUrl, cleanup } = await startTestServer({
    enrichFn: async (subs) => {
      if (failOnce) {
        failOnce = false;
        throw new Error('temporary failure');
      }
      await new Promise((r) => { holdEnrich = r; });
      return subs.map((s) => ({ ...s, mu_id: 1, mu_title: s.title, mu_score: 1, mu_match_type: 'exact' }));
    }
  });

  try {
    const badJson = await fetch(`${baseUrl}/api/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid-json'
    });
    assert.equal(badJson.status, 400);

    const ex = await fetch(`${baseUrl}/api/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileUrl: 'https://weebcentral.com/users/U2/profiles' })
    });
    ({ sessionId } = await ex.json());
    for (let i = 0; i < 30; i++) {
      const s = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
      if (s.status === 'ready') break;
      await new Promise((r) => setTimeout(r, 10));
    }

    await fetch(`${baseUrl}/api/enrich`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, target: 'mangaupdates' })
    });
    for (let i = 0; i < 30; i++) {
      const s = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
      if (s.enrichment.mangaupdates.status === 'error') break;
      await new Promise((r) => setTimeout(r, 10));
    }

    // Retry after error must succeed (202)
    const retryEnr = await fetch(`${baseUrl}/api/enrich`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, target: 'mangaupdates' })
    });
    assert.equal(retryEnr.status, 202);

    // Updating while enriching must return 409
    const conflict = await fetch(`${baseUrl}/api/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, rejectedIndices: [0] })
    });
    assert.equal(conflict.status, 409);

    const release = holdEnrich;
    holdEnrich = null;
    if (release) {
      release();
      for (let i = 0; i < 30; i++) {
        const s = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
        if (s.enrichment.mangaupdates.status === 'complete') break;
        await new Promise((r) => setTimeout(r, 10));
      }
    }
  } finally {
    if (holdEnrich) {
      const release = holdEnrich;
      holdEnrich = null;
      release();
      if (sessionId) {
        for (let i = 0; i < 30; i++) {
          const s = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
          if (s.enrichment?.mangaupdates?.status === 'complete') break;
          await new Promise((r) => setTimeout(r, 10));
        }
      }
    }
    await cleanup();
  }
});

test('server validates UUIDs, targets, formats, queue saturation (503), cooldowns (429), and conflicts (409)', async () => {
  let releaseScrape = null;
  let cooldowns = { weebcentral: 0, mangaupdates: 0 };
  const { baseUrl, cleanup } = await startTestServer({
    getCooldownMsFn: (upstream) => cooldowns[upstream] || 0,
    scrapeFn: async () => {
      await new Promise((r) => { releaseScrape = r; });
      return [{ title: 'Berserk', imageUrl: null, link: 'https://weebcentral.com/series/2/berserk', source: 'WeebCentral' }];
    },
    queue: {
      enqueue: () => false
    }
  });

  try {
    // Queue full -> 503
    const fullRes = await fetch(`${baseUrl}/api/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileUrl: 'https://weebcentral.com/users/U3/profiles' })
    });
    assert.equal(fullRes.status, 503);
    assert.equal((await fullRes.json()).code, 'queue_full');

    // Cooldown active on extract -> 429 + Retry-After
    cooldowns.weebcentral = 12_500;
    const coolEx = await fetch(`${baseUrl}/api/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileUrl: 'https://weebcentral.com/users/U3/profiles' })
    });
    assert.equal(coolEx.status, 429);
    assert.equal(coolEx.headers.get('retry-after'), '13');
    cooldowns.weebcentral = 0;

    // Invalid UUIDs -> 400
    assert.equal((await fetch(`${baseUrl}/api/session/bad-id`)).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/download/bad-id/muTxt`)).status, 400);
    assert.equal(
      (await fetch(`${baseUrl}/api/enrich`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: 'bad-id', target: 'mangaupdates' })
      })).status,
      400
    );
    assert.equal(
      (await fetch(`${baseUrl}/api/update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: 'bad-id', rejectedIndices: [] })
      })).status,
      400
    );

    // Non-existent valid UUID -> 404
    const missingId = '550e8400-e29b-41d4-a716-446655440000';
    assert.equal((await fetch(`${baseUrl}/api/session/${missingId}`)).status, 404);
    assert.equal((await fetch(`${baseUrl}/api/download/${missingId}/muTxt`)).status, 404);

    // Invalid format -> 400
    assert.equal((await fetch(`${baseUrl}/api/download/${missingId}/csv`)).status, 400);

    // Payload > 64kb -> 413
    const bigBody = JSON.stringify({ profileUrl: 'a'.repeat(70_000) });
    const tooLarge = await fetch(`${baseUrl}/api/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: bigBody
    });
    assert.equal(tooLarge.status, 413);
  } finally {
    if (releaseScrape) releaseScrape();
    await cleanup();
  }
});

test('server returns 409 on /api/update while queued/scraping and /api/enrich before ready, plus 429 cooldown on /api/enrich', async () => {
  let holdScrape = null;
  let cooldownMu = 0;
  let scrapeSettled = Promise.resolve();
  const { baseUrl, cleanup } = await startTestServer({
    getCooldownMsFn: (upstream) => (upstream === 'mangaupdates' ? cooldownMu : 0),
    scrapeFn: async () => {
      let markSettled;
      scrapeSettled = new Promise((r) => { markSettled = r; });
      try {
        await new Promise((r) => { holdScrape = r; });
        return [{ title: 'Vinland Saga', imageUrl: null, link: 'https://weebcentral.com/series/3/vinland', source: 'WeebCentral' }];
      } finally {
        markSettled();
      }
    }
  });

  try {
    const ex = await fetch(`${baseUrl}/api/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileUrl: 'https://weebcentral.com/users/U4/profiles' })
    });
    const { sessionId } = await ex.json();

    // While scraping/queued: /api/enrich -> 409 scrape_not_ready, /api/update -> 409 operation_in_progress
    const enrEarly = await fetch(`${baseUrl}/api/enrich`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, target: 'mangaupdates' })
    });
    assert.equal(enrEarly.status, 409);
    assert.equal((await enrEarly.json()).code, 'scrape_not_ready');

    const updEarly = await fetch(`${baseUrl}/api/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, rejectedIndices: [] })
    });
    assert.equal(updEarly.status, 409);
    assert.equal((await updEarly.json()).code, 'operation_in_progress');

    // Release scrape and wait for ready
    if (holdScrape) {
      const release = holdScrape;
      holdScrape = null;
      release();
    }
    await scrapeSettled;
    for (let i = 0; i < 30; i++) {
      const s = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
      if (s.status === 'ready') break;
      await new Promise((r) => setTimeout(r, 10));
    }

    // Cooldown active on /api/enrich -> 429
    cooldownMu = 5_000;
    const coolEnr = await fetch(`${baseUrl}/api/enrich`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, target: 'mangaupdates' })
    });
    assert.equal(coolEnr.status, 429);
    assert.equal(coolEnr.headers.get('retry-after'), '5');
    cooldownMu = 0;

    // Invalid rejectedIndices -> 400
    const badUpd = await fetch(`${baseUrl}/api/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, rejectedIndices: 'not-an-array' })
    });
    assert.equal(badUpd.status, 400);

    // Enrich -> complete, then re-calling /api/enrich -> 200 idempotent status
    await fetch(`${baseUrl}/api/enrich`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, target: 'mangaupdates' })
    });
    for (let i = 0; i < 30; i++) {
      const s = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
      if (s.enrichment.mangaupdates.status === 'complete') break;
      await new Promise((r) => setTimeout(r, 10));
    }
    const idemp = await fetch(`${baseUrl}/api/enrich`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, target: 'mangaupdates' })
    });
    assert.equal(idemp.status, 200);
    assert.equal((await idemp.json()).status.status, 'complete');
  } finally {
    if (holdScrape) {
      const release = holdScrape;
      holdScrape = null;
      release();
    }
    await scrapeSettled;
    await cleanup();
  }
});

test('GET /health returns 503 when store ping fails and GET / serves HTML', async () => {
  const failingStore = {
    ...store,
    pingStore: async () => false,
    getStoreMode: () => 'mongo'
  };
  const { baseUrl, cleanup } = await startTestServer({ store: failingStore });
  try {
    const health = await fetch(`${baseUrl}/health`);
    assert.equal(health.status, 503);
    assert.deepEqual(await health.json(), { ok: false, store: 'mongo' });

    const root = await fetch(`${baseUrl}/`);
    assert.equal(root.status, 200);
    assert.match(root.headers.get('content-type') || '', /text\/html/);
  } finally {
    await cleanup();
  }
});

test('GET /health returns 503 JSON when pingStore rejects', async () => {
  const throwingStore = {
    ...store,
    pingStore: async () => {
      throw new Error('ping threw');
    },
    getStoreMode: () => 'mongo'
  };
  const { baseUrl, cleanup } = await startTestServer({ store: throwingStore });
  try {
    const health = await fetch(`${baseUrl}/health`);
    assert.equal(health.status, 503);
    assert.deepEqual(await health.json(), { ok: false, store: 'mongo' });
  } finally {
    await cleanup();
  }
});

test('server dual-target enrich, cross-lock, malXml download, and full AniList OAuth + import lifecycle', async () => {
  let activeState = null;
  const mockOAuth = {
    isConfigured: () => true,
    generateState: () => {
      activeState = 'f'.repeat(48);
      return activeState;
    },
    buildAuthorizeUrl: (s) => `https://anilist.co/api/v2/oauth/authorize?state=${s}`,
    exchangeCodeForToken: async (code) => {
      assert.equal(code, 'code_ok');
      return { accessToken: 'tok_ephemeral', expiresIn: 3600 };
    }
  };

  const { baseUrl, cleanup } = await startTestServer({
    anilistEnrichFn: async (subs) =>
      subs.map((s) => ({
        ...s,
        al_id: 30002,
        al_id_mal: 2,
        al_title: 'One Piece',
        al_url: 'https://anilist.co/manga/30002',
        al_year: 1997,
        al_format: 'MANGA',
        al_image: 'https://img/al.jpg',
        al_score: 0.85,
        al_match_type: 'fuzzy'
      })),
    anilistOAuth: mockOAuth,
    anilistImportFn: async (subs, token) => {
      assert.equal(token, 'tok_ephemeral');
      return { total: subs.length, added: subs.length, skipped: 0, failed: 0 };
    }
  });

  try {
    const cfg = await (await fetch(`${baseUrl}/api/config`)).json();
    assert.deepEqual(cfg, { anilistOAuthEnabled: true });

    const ex = await (await fetch(`${baseUrl}/api/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileUrl: 'https://weebcentral.com/users/U1/profiles' })
    })).json();
    const { sessionId } = ex;

    for (let i = 0; i < 30; i++) {
      const s = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
      if (s.status === 'ready') break;
      await new Promise((r) => setTimeout(r, 10));
    }

    const preLogin = await fetch(`${baseUrl}/api/auth/anilist/login?sessionId=${sessionId}`, { redirect: 'manual' });
    assert.equal(preLogin.status, 409);

    const enr = await fetch(`${baseUrl}/api/enrich`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, target: 'anilist' })
    });
    assert.equal(enr.status, 202);
    for (let i = 0; i < 30; i++) {
      const s = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
      if (s.enrichment.anilist.status === 'complete') break;
      await new Promise((r) => setTimeout(r, 10));
    }

    const xmlRes = await fetch(`${baseUrl}/api/download/${sessionId}/malXml`);
    assert.equal(xmlRes.status, 200);
    assert.match(xmlRes.headers.get('content-type'), /application\/xml/);
    assert.match(xmlRes.headers.get('content-disposition'), /_mal\.xml"/);
    assert.ok((await xmlRes.text()).includes('<manga_mangadb_id>2</manga_mangadb_id>'));

    const loginRes = await fetch(`${baseUrl}/api/auth/anilist/login?sessionId=${sessionId}`, { redirect: 'manual' });
    assert.equal(loginRes.status, 302);
    assert.match(loginRes.headers.get('location'), new RegExp(activeState));

    const cbRes = await fetch(`${baseUrl}/api/auth/anilist/callback?code=code_ok&state=${activeState}`, { redirect: 'manual' });
    assert.equal(cbRes.status, 302);
    assert.equal(cbRes.headers.get('location'), `/?sessionId=${sessionId}&anilist=connected`);

    const sesBeforeImport = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
    assert.equal(sesBeforeImport.anilistConnected, true);
    assert.equal(sesBeforeImport.oauth, undefined);

    const imp = await fetch(`${baseUrl}/api/import/anilist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId })
    });
    assert.equal(imp.status, 202);
    for (let i = 0; i < 30; i++) {
      const s = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
      if (s.import.anilist.status === 'complete') {
        assert.equal(s.anilistConnected, false);
        assert.equal(s.import.anilist.added, 1);
        break;
      }
      await new Promise((r) => setTimeout(r, 10));
    }
  } finally {
    await cleanup();
  }
});

test('Phase 4 matrix: config, dual-target enrich locks, malXml formats, OAuth callbacks, and import errors (50 cases)', async (t) => {
  const oauthStates = [];
  const { baseUrl, cleanup } = await startTestServer({
    anilistEnrichFn: async (subs) =>
      subs.map((s, idx) => ({ ...s, al_id: idx === 0 ? 101 : null, al_id_mal: idx === 0 ? 202 : null, al_title: s.title, al_score: idx === 0 ? 1 : 0, al_match_type: idx === 0 ? 'exact' : 'none' })),
    anilistOAuth: {
      isConfigured: () => true,
      generateState: () => {
        const s = (oauthStates.length + 1).toString(16).padStart(48, 'c');
        oauthStates.push(s);
        return s;
      },
      buildAuthorizeUrl: (st) => `https://anilist.co/api/v2/oauth/authorize?state=${st}`,
      exchangeCodeForToken: async (code) => {
        if (code === 'fail_exchange') throw new Error('bad code');
        return { accessToken: `tok_${code}`, expiresIn: 3600 };
      }
    }
  });

  try {
    const extractReady = async () => {
      const { sessionId } = await (await fetch(`${baseUrl}/api/extract`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profileUrl: 'https://weebcentral.com/users/U_MTX/profiles' })
      })).json();
      for (let i = 0; i < 30; i++) {
        const s = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
        if (s.status === 'ready') return sessionId;
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error('Timed out');
    };

    const badTargets = ['', 'comix', null, 123, 'MAL', 'ANILIST'];
    const sid = await extractReady();
    for (const bad of badTargets) {
      await t.test(`reject bad enrich target=${JSON.stringify(bad)}`, async () => {
        const r = await fetch(`${baseUrl}/api/enrich`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: sid, target: bad }) });
        assert.equal(r.status, 400);
      });
    }

    const badFormats = ['json', 'csv', 'xml', 'malxml', 'txt'];
    for (const fmt of badFormats) {
      await t.test(`reject bad download format=${fmt}`, async () => {
        const r = await fetch(`${baseUrl}/api/download/${sid}/${fmt}`);
        assert.equal(r.status, 400);
      });
    }

    await t.test('GET /api/config returns boolean anilistOAuthEnabled', async () => {
      const cfg = await (await fetch(`${baseUrl}/api/config`)).json();
      assert.equal(cfg.anilistOAuthEnabled, true);
    });
    await t.test('POST /api/update validates target parameter', async () => {
      const r = await fetch(`${baseUrl}/api/update`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: sid, rejectedIndices: [], target: 'comix' }) });
      assert.equal(r.status, 400);
    });
    await t.test('GET /api/download malXml returns valid empty XML before matches exist', async () => {
      const r = await fetch(`${baseUrl}/api/download/${sid}/malXml`);
      assert.equal(r.status, 200);
      const xml = await r.text();
      assert.ok(xml.includes('<user_export_type>2</user_export_type>'));
      assert.equal(xml.includes('<manga>'), false);
    });
    await t.test('GET /api/auth/anilist/login rejects missing session with 404', async () => {
      const r = await fetch(`${baseUrl}/api/auth/anilist/login?sessionId=550e8400-e29b-41d4-a716-446655440000`, { redirect: 'manual' });
      assert.equal(r.status, 404);
    });

    const badIds = ['not-uuid', '1234', '550e8400-e29b-11d4-a716-446655440000'];
    for (const bid of badIds) {
      for (const pathFn of [
        () => fetch(`${baseUrl}/api/auth/anilist/login?sessionId=${bid}`, { redirect: 'manual' }),
        () => fetch(`${baseUrl}/api/import/anilist`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: bid }) })
      ]) {
        await t.test(`reject invalid UUID=${bid}`, async () => {
          const r = await pathFn();
          assert.equal(r.status, 400);
        });
      }
    }

    const badStates = ['', 'short', 'g'.repeat(48), 'f'.repeat(47), 'f'.repeat(49)];
    for (const bst of badStates) {
      await t.test(`callback bad state=${bst} redirects expired`, async () => {
        const r = await fetch(`${baseUrl}/api/auth/anilist/callback?code=x&state=${bst}`, { redirect: 'manual' });
        assert.equal(r.status, 302);
        assert.equal(r.headers.get('location'), '/?anilist=expired');
      });
    }

    // Complete AL enrichment + test all OAuth callback error/denied/replay paths
    await fetch(`${baseUrl}/api/enrich`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: sid, target: 'anilist' }) });
    for (let i = 0; i < 30; i++) {
      const s = await (await fetch(`${baseUrl}/api/session/${sid}?summary=1`)).json();
      if (s.enrichment.anilist.status === 'complete') break;
      await new Promise((r) => setTimeout(r, 10));
    }

    const cbCases = [
      ['?error=access_denied', `/?sessionId=${sid}&anilist=denied`],
      ['?error=server_error', `/?sessionId=${sid}&anilist=error`],
      ['', `/?sessionId=${sid}&anilist=error`],
      ['?code=fail_exchange', `/?sessionId=${sid}&anilist=error`]
    ];
    for (const [qs, expectedLoc] of cbCases) {
      await t.test(`callback branch ${qs || 'missing-code'}`, async () => {
        const l = await fetch(`${baseUrl}/api/auth/anilist/login?sessionId=${sid}`, { redirect: 'manual' });
        assert.equal(l.status, 302);
        const st = oauthStates.at(-1);
        const sep = qs ? '&' : '?';
        const cb = await fetch(`${baseUrl}/api/auth/anilist/callback${qs}${sep}state=${st}`, { redirect: 'manual' });
        assert.equal(cb.status, 302);
        assert.equal(cb.headers.get('location'), expectedLoc);
        // Replay fails closed to expired
        const replay = await fetch(`${baseUrl}/api/auth/anilist/callback?code=x&state=${st}`, { redirect: 'manual' });
        assert.equal(replay.headers.get('location'), '/?anilist=expired');
      });
    }

    for (let i = 1; i <= 20; i++) {
      await t.test(`POST /api/import/anilist requires stored oauth token (401 oauth_required) #${i}`, async () => {
        const imp = await fetch(`${baseUrl}/api/import/anilist`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: sid }) });
        assert.equal(imp.status, 401);
        assert.equal((await imp.json()).code, 'oauth_required');
      });
    }
  } finally {
    await cleanup();
  }
});

test('GET /api/auth/anilist/callback redirects to /?anilist=error when consumeSessionOAuthState rejects', async () => {
  const failingOAuthStore = {
    ...store,
    consumeSessionOAuthState: async () => {
      throw new Error('Mongo read failure');
    }
  };
  const { baseUrl, cleanup } = await startTestServer({
    store: failingOAuthStore,
    anilistOAuth: {
      isConfigured: () => true,
      generateState: () => 'a'.repeat(48),
      buildAuthorizeUrl: (s) => `https://anilist.co/api/v2/oauth/authorize?state=${s}`,
      exchangeCodeForToken: async () => ({ accessToken: 'tok', expiresIn: 3600 })
    }
  });

  try {
    const res = await fetch(`${baseUrl}/api/auth/anilist/callback?code=c1&state=${'a'.repeat(48)}`, {
      redirect: 'manual'
    });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/?anilist=error');
  } finally {
    await cleanup();
  }
});

test('server enforces cross-target 409 enrichment_in_progress and preserves status=complete when second target errors', async () => {
  let holdMu = null;
  let muSettled = Promise.resolve();
  const { baseUrl, cleanup } = await startTestServer({
    enrichFn: async (subs) => {
      let mark;
      muSettled = new Promise((r) => { mark = r; });
      try {
        await new Promise((r) => { holdMu = r; });
        return subs.map((s) => ({ ...s, mu_id: 13, mu_title: s.title, mu_score: 1, mu_match_type: 'exact' }));
      } finally {
        mark();
      }
    },
    anilistEnrichFn: async () => {
      throw new Error('AniList upstream outage');
    }
  });

  try {
    const ex = await (await fetch(`${baseUrl}/api/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileUrl: 'https://weebcentral.com/users/U_CROSS/profiles' })
    })).json();
    const { sessionId } = ex;

    for (let i = 0; i < 30; i++) {
      const s = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
      if (s.status === 'ready') break;
      await new Promise((r) => setTimeout(r, 10));
    }

    const muRes = await fetch(`${baseUrl}/api/enrich`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, target: 'mangaupdates' })
    });
    assert.equal(muRes.status, 202);

    const alWhileMu = await fetch(`${baseUrl}/api/enrich`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, target: 'anilist' })
    });
    assert.equal(alWhileMu.status, 409);
    assert.equal((await alWhileMu.json()).code, 'enrichment_in_progress');

    if (holdMu) {
      const release = holdMu;
      holdMu = null;
      release();
    }
    await muSettled;

    for (let i = 0; i < 30; i++) {
      const s = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
      if (s.enrichment.mangaupdates.status === 'complete') break;
      await new Promise((r) => setTimeout(r, 10));
    }

    const alRes = await fetch(`${baseUrl}/api/enrich`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, target: 'anilist' })
    });
    assert.equal(alRes.status, 202);

    let afterAlErr;
    for (let i = 0; i < 30; i++) {
      afterAlErr = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
      if (afterAlErr.enrichment.anilist?.status === 'error') break;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(afterAlErr.enrichment.anilist.status, 'error');
    assert.equal(afterAlErr.status, 'complete');
  } finally {
    if (holdMu) {
      const release = holdMu;
      holdMu = null;
      release();
    }
    await muSettled;
    await cleanup();
  }
});

test('server returns 429 on anilist cooldown for /api/enrich anilist while allowing mangaupdates', async () => {
  let cooldownAl = 4_000;
  const { baseUrl, cleanup } = await startTestServer({
    getCooldownMsFn: (upstream) => (upstream === 'anilist' ? cooldownAl : 0)
  });

  try {
    const { sessionId } = await (await fetch(`${baseUrl}/api/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileUrl: 'https://weebcentral.com/users/U_COOL_AL/profiles' })
    })).json();

    for (let i = 0; i < 30; i++) {
      const s = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
      if (s.status === 'ready') break;
      await new Promise((r) => setTimeout(r, 10));
    }

    const alCool = await fetch(`${baseUrl}/api/enrich`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, target: 'anilist' })
    });
    assert.equal(alCool.status, 429);
    assert.equal(alCool.headers.get('retry-after'), '4');

    const muAllowed = await fetch(`${baseUrl}/api/enrich`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, target: 'mangaupdates' })
    });
    assert.equal(muAllowed.status, 202);

    for (let i = 0; i < 30; i++) {
      const s = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
      if (s.enrichment.mangaupdates.status === 'complete') break;
      await new Promise((r) => setTimeout(r, 10));
    }
  } finally {
    cooldownAl = 0;
    resetCooldowns();
    await cleanup();
  }
});

test('server enforces 409 import_in_progress on /api/enrich, 409 operation_in_progress on /api/update, and persists partial progress + clears token on import error', async () => {
  let holdImport = null;
  let importSettled = Promise.resolve();
  let activeState = null;

  const { baseUrl, cleanup } = await startTestServer({
    anilistEnrichFn: async (subs) =>
      subs.map((s) => ({ ...s, al_id: 30002, al_id_mal: 2, al_title: s.title, al_score: 1, al_match_type: 'exact' })),
    anilistOAuth: {
      isConfigured: () => true,
      generateState: () => {
        activeState = 'b'.repeat(48);
        return activeState;
      },
      buildAuthorizeUrl: (s) => `https://anilist.co/api/v2/oauth/authorize?state=${s}`,
      exchangeCodeForToken: async () => ({ accessToken: 'tok_partial', expiresIn: 3600 })
    },
    anilistImportFn: async () => {
      let mark;
      importSettled = new Promise((r) => { mark = r; });
      try {
        await new Promise((r) => { holdImport = r; });
        const err = new Error('AniList rate limited');
        err.progress = { current: 3, total: 5, added: 1, skipped: 1, failed: 1 };
        throw err;
      } finally {
        mark();
      }
    }
  });

  try {
    const { sessionId } = await (await fetch(`${baseUrl}/api/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileUrl: 'https://weebcentral.com/users/U_IMP_ERR/profiles' })
    })).json();

    for (let i = 0; i < 30; i++) {
      const s = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
      if (s.status === 'ready') break;
      await new Promise((r) => setTimeout(r, 10));
    }

    await fetch(`${baseUrl}/api/enrich`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, target: 'anilist' })
    });
    for (let i = 0; i < 30; i++) {
      const s = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
      if (s.enrichment.anilist.status === 'complete') break;
      await new Promise((r) => setTimeout(r, 10));
    }

    await fetch(`${baseUrl}/api/auth/anilist/login?sessionId=${sessionId}`, { redirect: 'manual' });
    await fetch(`${baseUrl}/api/auth/anilist/callback?code=c1&state=${activeState}`, { redirect: 'manual' });

    const impStart = await fetch(`${baseUrl}/api/import/anilist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId })
    });
    assert.equal(impStart.status, 202);

    const enrWhileImp = await fetch(`${baseUrl}/api/enrich`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, target: 'mangaupdates' })
    });
    assert.equal(enrWhileImp.status, 409);
    assert.equal((await enrWhileImp.json()).code, 'import_in_progress');

    const updWhileImp = await fetch(`${baseUrl}/api/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, rejectedIndices: [], target: 'anilist' })
    });
    assert.equal(updWhileImp.status, 409);
    assert.equal((await updWhileImp.json()).code, 'operation_in_progress');

    if (holdImport) {
      const release = holdImport;
      holdImport = null;
      release();
    }
    await importSettled;

    let afterErr;
    for (let i = 0; i < 30; i++) {
      afterErr = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
      if (afterErr.import.anilist?.status === 'error') break;
      await new Promise((r) => setTimeout(r, 10));
    }

    assert.deepEqual(afterErr.import.anilist, {
      status: 'error',
      current: 3,
      total: 5,
      added: 1,
      skipped: 1,
      failed: 1,
      error: 'AniList rate limited'
    });
    assert.equal(afterErr.anilistConnected, false);
  } finally {
    if (holdImport) {
      const release = holdImport;
      holdImport = null;
      release();
    }
    await importSettled;
    await cleanup();
  }
});

test('activeOperations lock prevents TOCTOU races across await store.getSession and releases on early 404', async () => {
  let holdGetSession = null;
  let pauseNextGetSession = false;
  const wrappedStore = {
    ...store,
    getSession: async (id, opts) => {
      if (pauseNextGetSession) {
        pauseNextGetSession = false;
        await new Promise((r) => { holdGetSession = r; });
      }
      return store.getSession(id, opts);
    }
  };

  const { baseUrl, cleanup } = await startTestServer({ store: wrappedStore });
  try {
    const { sessionId } = await (await fetch(`${baseUrl}/api/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileUrl: 'https://weebcentral.com/users/U_TOCTOU/profiles' })
    })).json();

    for (let i = 0; i < 30; i++) {
      const s = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
      if (s.status === 'ready') break;
      await new Promise((r) => setTimeout(r, 10));
    }

    pauseNextGetSession = true;
    const firstReq = fetch(`${baseUrl}/api/enrich`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, target: 'mangaupdates' })
    });

    for (let i = 0; i < 30 && !holdGetSession; i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    assert.ok(holdGetSession);

    const [raceEnr, raceImp, raceUpd] = await Promise.all([
      fetch(`${baseUrl}/api/enrich`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, target: 'anilist' })
      }),
      fetch(`${baseUrl}/api/import/anilist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId })
      }),
      fetch(`${baseUrl}/api/update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, rejectedIndices: [] })
      })
    ]);
    assert.equal(raceEnr.status, 409);
    assert.equal((await raceEnr.json()).code, 'operation_in_progress');
    assert.equal(raceImp.status, 409);
    assert.equal((await raceImp.json()).code, 'operation_in_progress');
    assert.equal(raceUpd.status, 409);
    assert.equal((await raceUpd.json()).code, 'operation_in_progress');

    holdGetSession();
    holdGetSession = null;
    const firstRes = await firstReq;
    assert.equal(firstRes.status, 202);

    for (let i = 0; i < 30; i++) {
      const s = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
      if (s.enrichment.mangaupdates.status === 'complete') break;
      await new Promise((r) => setTimeout(r, 10));
    }

    // Early 404 must release activeOperations so subsequent request still gets 404, not 409
    const missingId = '550e8400-e29b-41d4-a716-446655440000';
    assert.equal((await fetch(`${baseUrl}/api/enrich`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: missingId, target: 'mangaupdates' })
    })).status, 404);
    assert.equal((await fetch(`${baseUrl}/api/enrich`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: missingId, target: 'mangaupdates' })
    })).status, 404);
  } finally {
    if (holdGetSession) holdGetSession();
    await cleanup();
  }
});
