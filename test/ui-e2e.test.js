import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from '../src/utils/store.js';
import { createScrapeQueue } from '../src/queue.js';
import { createApp } from '../src/server.js';
import { clearRateLimiters, stopRateLimiterTimers } from '../src/middleware/rateLimit.js';

test.after(() => stopRateLimiterTimers());

const indexHtml = fs.readFileSync(path.resolve('public/index.html'), 'utf8');
const stylesCss = fs.readFileSync(path.resolve('public/styles.css'), 'utf8');
const appJs = fs.readFileSync(path.resolve('public/app.js'), 'utf8');
const helpersJs = fs.readFileSync(path.resolve('public/helpers.js'), 'utf8');

test('Phase 4 matrix: static asset serving, cross-file ID/import contracts, security, and live HTTP flow (100 checks)', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-ui-e2e-'));
  let server;
  try {
    await store.initStore({ mongoUri: '', cacheFilePath: path.join(dir, 'mu.json') });
    const queue = createScrapeQueue({
      store,
      scrapeFn: async () => [
        { title: 'Berserk', imageUrl: 'https://img/b.jpg', link: 'https://weebcentral.com/series/1/berserk', source: 'WeebCentral' },
        { title: 'Re:Zero', imageUrl: '', link: 'https://weebcentral.com/series/2/rezero', source: 'WeebCentral' }
      ]
    });
    const app = createApp({
      store,
      queue,
      anilistEnrichFn: async (subs) =>
        subs.map((s, i) => ({
          ...s,
          al_id: i === 0 ? 30002 : 85814,
          al_id_mal: i === 0 ? 2 : 80719,
          al_title: s.title,
          al_url: `https://anilist.co/manga/${i === 0 ? 30002 : 85814}`,
          al_year: i === 0 ? 1989 : 2014,
          al_format: 'MANGA',
          al_match_type: i === 0 ? 'exact' : 'fuzzy',
          al_score: i === 0 ? 1 : 0.85
        }))
    });
    await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    // 16 static asset & header checks (4 assets x 4 checks)
    const assets = [
      ['/', 'text/html', indexHtml],
      ['/styles.css', 'text/css', stylesCss],
      ['/app.js', 'javascript', appJs],
      ['/helpers.js', 'javascript', helpersJs]
    ];
    for (const [route, mimePart, expected] of assets) {
      const res = await fetch(`${baseUrl}${route}`);
      const body = await res.text();
      await t.test(`GET ${route} returns 200`, () => assert.equal(res.status, 200));
      await t.test(`GET ${route} content-type includes ${mimePart}`, () => assert.match(res.headers.get('content-type') || '', new RegExp(mimePart, 'i')));
      await t.test(`GET ${route} security headers present`, () => {
        assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
        assert.equal(res.headers.get('x-frame-options'), 'DENY');
        assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
      });
      await t.test(`GET ${route} matches file bytes`, () => assert.equal(body, expected));
    }

    // 55+ cross-file getElementById -> index.html ID resolution checks
    const queriedIds = [...new Set([...appJs.matchAll(/getElementById\('([^']+)'\)/g)].map((m) => m[1]))];
    for (let i = 0; i < queriedIds.length; i++) {
      const id = queriedIds[i];
      await t.test(`app.js getElementById('${id}') exists in index.html`, () => {
        assert.ok(indexHtml.includes(`id="${id}"`), `Missing id="${id}" in index.html`);
      });
    }

    // 12 helper import checks
    const importMatch = appJs.match(/import\s*\{([^}]+)\}\s*from\s*'\.\/helpers\.js'/);
    assert.ok(importMatch);
    const importedNames = importMatch[1].split(',').map((s) => s.trim()).filter(Boolean);
    for (const sym of importedNames) {
      await t.test(`helpers.js exports ${sym}`, () => {
        assert.match(helpersJs, new RegExp(`export\\s+(?:const|function)\\s+${sym}\\b`));
      });
    }

    // 10 dangerous-sink security checks
    const secChecks = [
      () => assert.equal(/\binnerHTML\b/.test(appJs), false),
      () => assert.equal(/\binnerHTML\b/.test(helpersJs), false),
      () => assert.equal(/\bouterHTML\b/.test(appJs), false),
      () => assert.equal(/\bdangerouslySetInnerHTML\b/.test(appJs), false),
      () => assert.equal(/\bdocument\.write\b/.test(appJs), false),
      () => assert.equal(/\beval\s*\(/.test(appJs), false),
      () => assert.equal(/\bnew\s+Function\b/.test(appJs), false),
      () => assert.equal(appJs.includes('Object.assign(toast.style'), false),
      () => assert.equal(/\b(localStorage|sessionStorage|document|window)\b/.test(helpersJs), false),
      () => assert.equal(appJs.includes('readJsonSafe(response)') && appJs.includes('readJsonSafe(startRes)'), true)
    ];
    for (let i = 0; i < secChecks.length; i++) {
      await t.test(`security sink check #${i + 1}`, secChecks[i]);
    }

    // 7 live Express API contract checks consumed by TsunSync UI
    const cfg = await (await fetch(`${baseUrl}/api/config`)).json();
    await t.test('API /api/config returns boolean anilistOAuthEnabled', () => assert.equal(typeof cfg.anilistOAuthEnabled, 'boolean'));

    const exRes = await fetch(`${baseUrl}/api/extract`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileUrl: 'https://weebcentral.com/users/testuser/profiles' })
    });
    const { sessionId } = await exRes.json();
    await t.test('API /api/extract returns 202 with sessionId', () => assert.equal(exRes.status, 202));

    let ses;
    for (let i = 0; i < 40; i++) {
      ses = await (await fetch(`${baseUrl}/api/session/${sessionId}?summary=1`)).json();
      if (ses.status === 'ready') break;
      await new Promise((r) => setTimeout(r, 10));
    }
    await t.test('API scrape summary transitions to ready', () => assert.equal(ses.status, 'ready'));

    const enrRes = await fetch(`${baseUrl}/api/enrich`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, target: 'anilist' })
    });
    await t.test('API /api/enrich returns 202', () => assert.equal(enrRes.status, 202));

    for (let i = 0; i < 40; i++) {
      ses = await (await fetch(`${baseUrl}/api/session/${sessionId}`)).json();
      if (ses.enrichment?.anilist?.status === 'complete') break;
      await new Promise((r) => setTimeout(r, 10));
    }
    await t.test('API enriched session carries fuzzy 0.85 for review', () => assert.equal(ses.subscriptions[1].al_score, 0.85));

    const upd = await fetch(`${baseUrl}/api/update`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, rejectedIndices: [1], target: 'anilist' })
    });
    await t.test('API /api/update accepts target=anilist rejection', () => assert.equal(upd.status, 200));

    const xml = await (await fetch(`${baseUrl}/api/download/${sessionId}/malXml`)).text();
    await t.test('API malXml excludes rejected ID and includes accepted ID', () => {
      assert.ok(xml.includes('<manga_mangadb_id>2</manga_mangadb_id>'));
      assert.equal(xml.includes('<manga_mangadb_id>80719</manga_mangadb_id>'), false);
    });
  } finally {
    if (server) await new Promise((r) => server.close(r));
    await store.closeStore();
    clearRateLimiters();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
