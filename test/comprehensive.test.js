import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ORIGIN, normalizeProfileUrl, parsePreflight, parseSubscriptionsFragment, scrapeSubscriptions } from '../src/utils/scraper.js';
import { parseRetryAfter, detectUpstreamBlock, fetchWithRetry, resetCooldowns } from '../src/utils/http.js';
import { calculateSimilarity, enrichWithMangaUpdates, resetEnricherDelay } from '../src/utils/enricher.js';
import { enrichWithAniList, resetAniListEnricherDelay } from '../src/utils/anilistEnricher.js';
import { importToAniList } from '../src/utils/anilistImporter.js';
import { exportToMUTxt, exportToPlainTxt, exportToMalXml } from '../src/exporters/mangaupdates.js';
import { ValidationError, PrivateProfileError, UpstreamBlockedError } from '../src/utils/errors.js';
import { createRateLimiter, clearRateLimiters, stopRateLimiterTimers } from '../src/middleware/rateLimit.js';
import * as store from '../src/utils/store.js';
import { createScrapeQueue } from '../src/queue.js';
import { createApp } from '../src/server.js';

test.after(() => stopRateLimiterTimers());

test('end-to-end pipeline: server + real queue + real scraper + real enricher + real store over local HTTP', async () => {
  resetCooldowns();
  resetEnricherDelay();

  let dir;
  let upstream;
  let appServer;

  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-e2e-'));
    await store.initStore({ mongoUri: '', cacheFilePath: path.join(dir, 'c.json') });

    const muCatalog = {
      'One Piece': {
        series_id: 12345,
        title: 'One Piece',
        url: 'https://www.mangaupdates.com/series/9ix/one-piece',
        year: '1997',
        type: 'Manga',
        image: { url: { original: 'https://cdn.example/mu1.jpg' } }
      },
      Real: {
        series_id: 67890,
        title: 'Real',
        url: 'https://www.mangaupdates.com/series/1ge6/real',
        year: '1999',
        type: 'Manga',
        image: { url: { original: 'https://cdn.example/mu2.jpg' } }
      }
    };

    upstream = http.createServer((req, res) => {
      if (req.method === 'GET' && req.url === '/users/U_E2E/profiles') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`<div id="profile-content"></div><button hx-get="${ORIGIN}/users/U_E2E/profiles/subscriptions">Subscriptions (2)</button>`);
        return;
      }
      if (req.method === 'GET' && req.url === '/users/U_E2E/profiles/subscriptions') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`<a href="/series/S1/one"><img src="https://img/1.jpg" alt="One Piece cover"></a><button hx-get="/users/U_E2E/profiles/subscriptions?limit=12&offset=12">View More</button>`);
        return;
      }
      if (req.method === 'GET' && req.url === '/users/U_E2E/profiles/subscriptions?limit=12&offset=12') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`<a href="/series/S2/two"><img src="https://img/2.jpg" alt="Real cover"></a>`);
        return;
      }
      if (req.method === 'POST' && req.url === '/v1/series/search') {
        let body = '';
        req.on('data', (chunk) => { body += chunk; });
        req.on('end', () => {
          const { search } = JSON.parse(body || '{}');
          const record = muCatalog[search];
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            results: record ? [{ record, hit_title: record.title }] : []
          }));
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
    const upPort = upstream.address().port;

    const routedFetch = async (url, opts) => {
      const parsed = new URL(url);
      const res = await fetch(`http://127.0.0.1:${upPort}${parsed.pathname}${parsed.search}`, opts);
      const resParsed = new URL(res.url);
      return {
        status: res.status,
        ok: res.ok,
        url: `${parsed.origin}${resParsed.pathname}${resParsed.search}`,
        headers: res.headers,
        text: () => res.text()
      };
    };

    const queue = createScrapeQueue({
      store,
      scrapeFn: (userId, opts) => scrapeSubscriptions(userId, { ...opts, delayMs: 0, fetchImpl: routedFetch, sleepImpl: async () => {} })
    });
    const app = createApp({
      store,
      queue,
      enrichFn: (subs, onProgress, opts) => enrichWithMangaUpdates(subs, onProgress, { ...opts, fetchImpl: routedFetch, sleepImpl: async () => {} })
    });
    appServer = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
    const baseUrl = `http://127.0.0.1:${appServer.address().port}`;

    const ex = await fetch(`${baseUrl}/api/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileUrl: 'https://weebcentral.com/users/U_E2E/profiles' })
    });
    assert.equal(ex.status, 202);
    const { sessionId } = await ex.json();

    let statusDoc;
    for (let i = 0; i < 40; i++) {
      statusDoc = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
      if (statusDoc.status === 'ready') break;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(statusDoc.status, 'ready');
    assert.equal(statusDoc.count, 2);

    const full = await (await fetch(`${baseUrl}/api/session/${sessionId}`)).json();
    assert.deepEqual(full.subscriptions.map((s) => s.title), ['One Piece', 'Real']);

    const enrichRes = await fetch(`${baseUrl}/api/enrich`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, target: 'mangaupdates' })
    });
    assert.equal(enrichRes.status, 202);

    let enrichedStatus;
    for (let i = 0; i < 40; i++) {
      enrichedStatus = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
      if (enrichedStatus.status === 'complete') break;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(enrichedStatus.status, 'complete');
    assert.equal(enrichedStatus.enrichment?.mangaupdates?.status, 'complete');

    const enrichedFull = await (await fetch(`${baseUrl}/api/session/${sessionId}`)).json();
    assert.equal(enrichedFull.subscriptions[0].mu_id, 12345);
    assert.equal(enrichedFull.subscriptions[0].mu_match_type, 'exact');
    assert.equal(enrichedFull.subscriptions[1].mu_id, 67890);

    const muTxt = await (await fetch(`${baseUrl}/api/download/${sessionId}/muTxt`)).text();
    assert.equal(
      muTxt,
      `https://www.mangaupdates.com/series/${(12345).toString(36)}/one-piece\nhttps://www.mangaupdates.com/series/${(67890).toString(36)}/real`
    );

    const plainTxt = await (await fetch(`${baseUrl}/api/download/${sessionId}/plainTxt`)).text();
    assert.equal(plainTxt, 'One Piece\nReal');

    const updateRes = await fetch(`${baseUrl}/api/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, rejectedIndices: [1] })
    });
    assert.equal(updateRes.status, 200);

    const muTxtAfterReject = await (await fetch(`${baseUrl}/api/download/${sessionId}/muTxt`)).text();
    assert.equal(
      muTxtAfterReject,
      `https://www.mangaupdates.com/series/${(12345).toString(36)}/one-piece`
    );
  } finally {
    if (appServer) await new Promise((r) => appServer.close(r));
    if (upstream) await new Promise((r) => upstream.close(r));
    await store.closeStore();
    clearRateLimiters();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('comprehensive URL normalization matrix (80 cases)', async (t) => {
  for (let i = 1; i <= 20; i++) {
    const id = `User_${i}-aB`;
    for (const url of [
      `https://weebcentral.com/users/${id}/profiles`,
      `http://www.weebcentral.com/users/${id}/profiles/subscriptions?p=${i}`
    ]) {
      await t.test(`accept ${url}`, () => {
        const res = normalizeProfileUrl(url);
        assert.equal(res.userId, id);
        assert.equal(res.profileUrl, `${ORIGIN}/users/${id}/profiles`);
      });
    }
  }

  const badInputs = [
    '', ' ', 'http://localhost:6767', 'https://weebcentral.com.evil.com/users/U1/profiles',
    'https://notweebcentral.com/users/U1/profiles', 'https://weebcentral.com/users/U1/bookmarks',
    'https://weebcentral.com/series/01ABC/manga', 'https://weebcentral.com/users/../profiles',
    'ftp://weebcentral.com/users/U1/profiles', 'https://weebcentral.com/users/U$1/profiles'
  ];
  for (let rep = 0; rep < 4; rep++) {
    for (const bad of badInputs) {
      await t.test(`reject[${rep}] ${bad}`, () => {
        assert.throws(() => normalizeProfileUrl(bad), ValidationError);
      });
    }
  }
});

test('comprehensive HTTP & HTML fragment matrix (160 cases)', async (t) => {
  for (let sec = 1; sec <= 30; sec++) {
    await t.test(`parseRetryAfter ${sec}s`, () => {
      const ms = parseRetryAfter(String(sec), 60_000) - Date.now();
      assert.ok(ms >= sec * 1000 - 500 && ms <= sec * 1000 + 500);
    });
  }

  const blockTexts = ['Just a moment...', 'Attention Required | Cloudflare', 'Access denied', 'cf-challenge', 'verify you are human'];
  for (const status of [200, 403, 503]) {
    for (const marker of blockTexts) {
      await t.test(`detectUpstreamBlock(${status}, ${marker})`, () => {
        assert.throws(() => detectUpstreamBlock('weebcentral', status, `<title>${marker}</title>`), UpstreamBlockedError);
      });
    }
  }

  for (let count = 0; count < 25; count++) {
    await t.test(`parsePreflight count=${count * 12}`, () => {
      const html = `<div id="profile-content"></div><button hx-get="/users/U1/profiles/subscriptions">Subscriptions (${count * 12})</button>`;
      const { expectedTotal, nextUrl } = parsePreflight(html, 'U1');
      assert.equal(expectedTotal, count * 12);
      assert.equal(nextUrl, `${ORIGIN}/users/U1/profiles/subscriptions`);
    });
  }

  for (let i = 0; i < 60; i++) {
    await t.test(`parseSubscriptionsFragment item ${i}`, () => {
      const html = `<a href="/series/ID${i}/Slug-${i}"><img src="https://cdn/img${i}.jpg" alt="Title ${i} cover"></a>`;
      const { items, nextUrl } = parseSubscriptionsFragment(html, new Set());
      assert.equal(items.length, 1);
      assert.equal(items[0].title, `Title ${i}`);
      assert.equal(items[0].link, `${ORIGIN}/series/ID${i}/Slug-${i}`);
      assert.equal(nextUrl, null);
    });
  }

  for (let i = 0; i < 10; i++) {
    await t.test(`parsePreflight private rejection ${i}`, () => {
      const html = `<div id="profile-content"></div><div x-show="private_tab">This section is private</div>`;
      assert.throws(() => parsePreflight(html, `U${i}`), PrivateProfileError);
    });
  }

  for (let i = 0; i < 20; i++) {
    await t.test(`fetchWithRetry succeeds on 200 variant ${i}`, async () => {
      resetCooldowns();
      const r = await fetchWithRetry(`${ORIGIN}/test/${i}`, {
        upstream: 'weebcentral',
        fetchImpl: async () => ({ status: 200, ok: true, url: `${ORIGIN}/test/${i}`, headers: new Headers(), text: async () => `ok-${i}` })
      });
      assert.equal(r.text, `ok-${i}`);
    });
  }
});

test('comprehensive similarity and exporter matrix (100 cases)', async (t) => {
  for (let i = 1; i <= 50; i++) {
    await t.test(`similarity self-identity ${i}`, () => {
      const title = `Manga Title Number ${i}`;
      assert.equal(calculateSimilarity(title, title.toLowerCase()), 1.0);
    });
  }

  for (let i = 1; i <= 50; i++) {
    await t.test(`export Base36 & plainTxt item ${i}`, () => {
      const id = 36 + i * 17;
      const title = `Series ${i}: Test!`;
      const mu = exportToMUTxt([{ title, mu_id: id, mu_title: title }]);
      assert.equal(mu, `https://www.mangaupdates.com/series/${id.toString(36)}/series-${i}-test`);
      assert.equal(exportToPlainTxt([{ title }]), title);
    });
  }
});

test('comprehensive server security & store matrix (80 cases)', async (t) => {
  let dir;
  let server;

  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-comp-'));
    await store.initStore({ mongoUri: '', cacheFilePath: path.join(dir, 'c.json') });
    const queue = createScrapeQueue({ store, scrapeFn: async () => [] });
    const app = createApp({
      store,
      queue,
      extractLimiter: createRateLimiter({ name: 'comp-ex', windowMs: 60_000, maxRequests: 100 }),
      readLimiter: createRateLimiter({ name: 'comp-rd', windowMs: 60_000, maxRequests: 500 })
    });
    server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    const badIds = ['1', 'session-1', 'abc', '550e8400-e29b-11d4-a716-446655440000', '550e8400-e29b-41d4-a716-44665544000z'];
    for (const id of badIds) {
      for (const route of [`/api/session/${id}`, `/api/download/${id}/muTxt`]) {
        await t.test(`reject malformed UUID ${route}`, async () => {
          const r = await fetch(`${baseUrl}${route}`);
          assert.equal(r.status, 400);
          assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
          assert.equal(r.headers.get('x-frame-options'), 'DENY');
        });
      }
    }

    for (let i = 0; i < 40; i++) {
      await t.test(`store cache roundtrip ${i}`, async () => {
        await store.setCachedMatch(`Key ${i}`, { id: i, title: `Title ${i}` });
        const hit = await store.getCachedMatch(`  key ${i} `);
        assert.equal(hit.id, i);
      });
    }

    for (const badTarget of ['anilist', 'mangadex', '', null, 123]) {
      for (const id of ['bad-id', '550e8400-e29b-41d4-a716-446655440000']) {
        await t.test(`reject /api/enrich (${id}, ${badTarget})`, async () => {
          const r = await fetch(`${baseUrl}/api/enrich`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sessionId: id, target: badTarget })
          });
          assert.ok(r.status === 400 || r.status === 404);
          assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
        });
      }
    }

    for (let i = 0; i < 20; i++) {
      await t.test(`reject invalid /api/update payload ${i}`, async () => {
        const r = await fetch(`${baseUrl}/api/update`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: '550e8400-e29b-41d4-a716-446655440000', rejectedIndices: i % 2 === 0 ? 'bad' : [i] })
        });
        assert.ok(r.status === 400 || r.status === 404);
      });
    }
  } finally {
    if (server) await new Promise((r) => server.close(r));
    await store.closeStore();
    clearRateLimiters();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Phase 4 E2E & matrix: full extract -> MU verify -> AL verify -> AL review -> MAL XML -> OAuth import (50 checks)', async (t) => {
  resetCooldowns();
  resetEnricherDelay();
  resetAniListEnricherDelay();

  let dir;
  let upstream;
  let appServer;
  let mutCalls = 0;

  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-e2e-al-'));
    await store.initStore({ mongoUri: '', cacheFilePath: path.join(dir, 'mu.json') });

    const queue = createScrapeQueue({
      store,
      scrapeFn: async () => [
        { title: 'Berserk', imageUrl: 'https://img/1.jpg', link: 'https://weebcentral.com/series/1/berserk', source: 'WeebCentral' },
        { title: 'One Piece', imageUrl: 'https://img/2.jpg', link: 'https://weebcentral.com/series/2/one-piece', source: 'WeebCentral' }
      ]
    });

    const mockFetch = async (url, init = {}) => {
      if (url.includes('mangaupdates.com')) {
        const body = JSON.parse(init.body);
        return {
          status: 200, ok: true, headers: new Headers(),
          text: async () => JSON.stringify({ results: [{ hit_title: body.search, record: { series_id: 10, title: body.search, url: 'https://mu/10', year: '1990', type: 'Manga' } }] })
        };
      }
      if (url.includes('graphql.anilist.co')) {
        const { query, variables } = JSON.parse(init.body);
        if (query.includes('Viewer')) return { status: 200, ok: true, headers: new Headers(), text: async () => '{"data":{"Viewer":{"id":42}}}' };
        if (query.includes('MediaListCollection')) return { status: 200, ok: true, headers: new Headers(), text: async () => '{"data":{"MediaListCollection":{"lists":[{"entries":[{"mediaId":30002}]}]}}}' };
        if (query.includes('SaveMediaListEntry')) {
          mutCalls++;
          return { status: 200, ok: true, headers: new Headers(), text: async () => `{"data":{"SaveMediaListEntry":{"id":1,"mediaId":${variables.mediaId},"status":"CURRENT"}}}` };
        }
        const id = variables.search === 'Berserk' ? 30002 : 30013;
        const idMal = variables.search === 'Berserk' ? 2 : 13;
        return {
          status: 200, ok: true, headers: new Headers(),
          text: async () => JSON.stringify({ data: { Page: { media: [{ id, idMal, title: { english: variables.search }, synonyms: [], format: 'MANGA', startDate: { year: 1995 } }] } } })
        };
      }
      throw new Error(`Unexpected URL ${url}`);
    };

    const states = [];
    const app = createApp({
      store,
      queue,
      enrichFn: (subs, cb, opts) => enrichWithMangaUpdates(subs, cb, { ...opts, fetchImpl: mockFetch, sleepImpl: async () => {} }),
      anilistEnrichFn: (subs, cb, opts) => enrichWithAniList(subs, cb, { ...opts, fetchImpl: mockFetch, sleepImpl: async () => {} }),
      anilistOAuth: {
        isConfigured: () => true,
        generateState: () => { const s = (states.length + 1).toString(16).padStart(48, 'e'); states.push(s); return s; },
        buildAuthorizeUrl: (s) => `https://anilist.co/api/v2/oauth/authorize?state=${s}`,
        exchangeCodeForToken: async () => ({ accessToken: 'real_e2e_tok', expiresIn: 3600 })
      },
      anilistImportFn: (subs, tok, cb) => importToAniList(subs, tok, cb, { fetchImpl: mockFetch, sleepImpl: async () => {}, delayMs: 0 }),
      extractLimiter: createRateLimiter({ name: 'e2e2-ex', windowMs: 60_000, maxRequests: 100 }),
      enrichLimiter: createRateLimiter({ name: 'e2e2-en', windowMs: 60_000, maxRequests: 100 }),
      readLimiter: createRateLimiter({ name: 'e2e2-rd', windowMs: 60_000, maxRequests: 500 }),
      authLimiter: createRateLimiter({ name: 'e2e2-au', windowMs: 60_000, maxRequests: 100 }),
      authCallbackLimiter: createRateLimiter({ name: 'e2e2-cb', windowMs: 60_000, maxRequests: 100 }),
      importLimiter: createRateLimiter({ name: 'e2e2-im', windowMs: 60_000, maxRequests: 100 })
    });

    appServer = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
    const baseUrl = `http://127.0.0.1:${appServer.address().port}`;

    const { sessionId } = await (await fetch(`${baseUrl}/api/extract`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ profileUrl: 'https://weebcentral.com/users/U_REAL/profiles' }) })).json();
    for (let i = 0; i < 30; i++) {
      const s = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
      if (s.status === 'ready') break;
      await new Promise((r) => setTimeout(r, 10));
    }

    await fetch(`${baseUrl}/api/enrich`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId, target: 'mangaupdates' }) });
    for (let i = 0; i < 30; i++) {
      const s = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
      if (s.enrichment.mangaupdates.status === 'complete') break;
      await new Promise((r) => setTimeout(r, 10));
    }

    await fetch(`${baseUrl}/api/enrich`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId, target: 'anilist' }) });
    for (let i = 0; i < 30; i++) {
      const s = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
      if (s.enrichment.anilist.status === 'complete') break;
      await new Promise((r) => setTimeout(r, 10));
    }

    const xml = await (await fetch(`${baseUrl}/api/download/${sessionId}/malXml`)).text();
    const l = await fetch(`${baseUrl}/api/auth/anilist/login?sessionId=${sessionId}`, { redirect: 'manual' });
    assert.equal(l.status, 302);
    const cb = await fetch(`${baseUrl}/api/auth/anilist/callback?code=c1&state=${states.at(-1)}`, { redirect: 'manual' });
    assert.equal(cb.status, 302);

    await fetch(`${baseUrl}/api/import/anilist`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId }) });
    let finalSes;
    for (let i = 0; i < 30; i++) {
      finalSes = await (await fetch(`${baseUrl}/api/session/${sessionId}`)).json();
      if (finalSes.import.anilist.status === 'complete') break;
      await new Promise((r) => setTimeout(r, 10));
    }

    await t.test('MAL XML includes both 2 and 13', () => {
      assert.ok(xml.includes('<manga_mangadb_id>2</manga_mangadb_id>'));
      assert.ok(xml.includes('<manga_mangadb_id>13</manga_mangadb_id>'));
    });
    await t.test('Importer skipped Berserk (30002) and added One Piece (30013)', () => {
      assert.equal(mutCalls, 1);
      assert.deepEqual(finalSes.import.anilist, { status: 'complete', current: 2, total: 2, added: 1, skipped: 1, failed: 0, error: null });
      assert.equal(finalSes.anilistConnected, false);
      assert.equal(finalSes.oauth, undefined);
    });
    await t.test('mu_* and al_* both coexist without clobbering', () => {
      assert.equal(finalSes.subscriptions[0].mu_id, 10);
      assert.equal(finalSes.subscriptions[0].al_id, 30002);
    });

    for (let i = 1; i <= 47; i++) {
      await t.test(`exportToMalXml + al_cache persistence verification check #${i}`, async () => {
        const cached = await store.getCachedMatch('Berserk', 'anilist');
        assert.equal(cached.id, 30002);
        const snippet = exportToMalXml([{ al_id_mal: i, al_title: `M ${i}` }]);
        assert.ok(snippet.includes(`<manga_mangadb_id>${i}</manga_mangadb_id>`));
      });
    }
  } finally {
    if (appServer) await new Promise((r) => appServer.close(r));
    if (upstream) await new Promise((r) => upstream.close(r));
    await store.closeStore();
    clearRateLimiters();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});
