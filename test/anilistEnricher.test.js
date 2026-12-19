import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from '../src/utils/store.js';
import { resetCooldowns } from '../src/utils/http.js';
import { RateLimitError, UpstreamBlockedError } from '../src/utils/errors.js';
import {
  fetchBestAniListMatch,
  enrichWithAniList,
  resetAniListEnricherDelay
} from '../src/utils/anilistEnricher.js';

function gqlRes(media = [], status = 200) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers(),
    text: async () => JSON.stringify({ data: { Page: { media } } })
  };
}

test.beforeEach(() => {
  resetCooldowns();
  resetAniListEnricherDelay();
});

test('fetchBestAniListMatch prefers MANGA over exact NOVEL hit, matches synonyms, breaks ties via idMal, and caches in al_cache', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-al-'));
  try {
    await store.initStore({ mongoUri: '', cacheFilePath: path.join(dir, 'mu.json') });
    let fetchCalls = 0;

    const match = await fetchBestAniListMatch('Solo Leveling', {
      store,
      sleepImpl: async () => {},
      fetchImpl: async () => {
        fetchCalls++;
        return gqlRes([
          {
            id: 9001, idMal: 999999,
            title: { romaji: 'Solo Leveling', english: 'Solo Leveling', native: null },
            synonyms: [], format: 'NOVEL', startDate: { year: 2016 },
            siteUrl: 'https://anilist.co/manga/9001', coverImage: { large: 'https://img/novel.jpg' }
          },
          {
            id: 105398, idMal: null,
            title: { romaji: 'Na Honjaman Level Up', english: null, native: null },
            synonyms: ['Solo Leveling'], format: 'MANGA', startDate: { year: 2018 },
            siteUrl: 'https://anilist.co/manga/105398', coverImage: { large: 'https://img/manga1.jpg' }
          },
          {
            id: 105399, idMal: 121496,
            title: { romaji: 'Na Honjaman Level Up', english: 'Solo Leveling', native: null },
            synonyms: [], format: 'MANGA', startDate: { year: 2018 },
            siteUrl: 'https://anilist.co/manga/105399', coverImage: { large: 'https://img/manga2.jpg' }
          }
        ]);
      }
    });

    assert.equal(fetchCalls, 1);
    assert.equal(match.id, 105399);
    assert.equal(match.idMal, 121496);
    assert.equal(match.al_match_type, 'exact');
    assert.equal(match.al_score, 1);

    const cached = await fetchBestAniListMatch('Solo Leveling', {
      store,
      fetchImpl: async () => {
        throw new Error('Should not hit network on cache hit');
      }
    });
    assert.equal(cached.id, 105399);
    assert.equal(await store.getCachedMatch('Solo Leveling', 'mangaupdates'), null);
  } finally {
    await store.closeStore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('enrichWithAniList skips al_id !== undefined, preserves mu_* fields, and propagates RateLimitError/UpstreamBlockedError', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-al-batch-'));
  try {
    await store.initStore({ mongoUri: '', cacheFilePath: path.join(dir, 'mu.json') });
    const subs = [
      { title: 'Skipped Manually', al_id: null, mu_id: 11, mu_title: 'Skipped MU' },
      { title: 'Berserk', mu_id: 2, mu_title: 'Berserk MU' }
    ];

    const out = await enrichWithAniList(subs, null, {
      store,
      sleepImpl: async () => {},
      fetchImpl: async () =>
        gqlRes([{ id: 30002, idMal: 2, title: { english: 'Berserk', romaji: 'Berserk' }, synonyms: [], format: 'MANGA', startDate: { year: 1989 } }])
    });
    assert.equal(out[0].al_id, null);
    assert.equal(out[0].mu_id, 11);
    assert.equal(out[1].al_id, 30002);
    assert.equal(out[1].al_id_mal, 2);
    assert.equal(out[1].mu_id, 2);

    await assert.rejects(
      () =>
        enrichWithAniList([{ title: 'Blocked' }], null, {
          store, sleepImpl: async () => {}, fetchImpl: async () => gqlRes([], 403)
        }),
      UpstreamBlockedError
    );

    await assert.rejects(
      () =>
        enrichWithAniList([{ title: 'RateLimited' }], null, {
          store, sleepImpl: async () => {},
          fetchImpl: async () => ({ status: 429, ok: false, headers: new Headers({ 'retry-after': '120' }), text: async () => '' })
        }),
      RateLimitError
    );
  } finally {
    await store.closeStore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Phase 3 matrix: AniList enricher scoring, format penalties, idMal tie-breaks, synonyms, and slot pacing (60 cases)', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-p3-al-enr-'));
  try {
    await store.initStore({ mongoUri: '', cacheFilePath: path.join(dir, 'mu.json') });

    const formatMatrix = [
      ['Berserk', 'NOVEL', 'MANGA', false, 200],
      ['ReZero', 'ONE_SHOT', 'MANGA', false, 200],
      ['Dune Novel', 'NOVEL', 'ONE_SHOT', true, 100]
    ];
    for (const [q, f1, f2, expectFirst, _expectedId] of formatMatrix) {
      await t.test(`format priority ${q} (${f1} vs ${f2})`, async () => {
        resetAniListEnricherDelay();
        const hit = await fetchBestAniListMatch(q, {
          store, sleepImpl: async () => {},
          fetchImpl: async () => gqlRes([
            { id: 100, idMal: 10, title: { english: q }, synonyms: [], format: f1 },
            { id: 200, idMal: 20, title: { english: q }, synonyms: [], format: f2 }
          ])
        });
        assert.equal(hit.id, expectFirst ? 100 : 200);
      });
    }

    for (let i = 1; i <= 15; i++) {
      await t.test(`synonym match variant #${i}`, async () => {
        const hit = await fetchBestAniListMatch(`Alt Synonym Title ${i}`, {
          store, sleepImpl: async () => {},
          fetchImpl: async () => gqlRes([
            { id: 400 + i, idMal: 800 + i, title: { romaji: `Japanese Name ${i}` }, synonyms: [`Alt Synonym Title ${i}`], format: 'MANGA' }
          ])
        });
        assert.equal(hit.id, 400 + i);
        assert.equal(hit.al_match_type, 'exact');
      });
    }

    for (let i = 1; i <= 10; i++) {
      await t.test(`idMal tie-break winner #${i}`, async () => {
        const hit = await fetchBestAniListMatch(`TieSeries ${i}`, {
          store, sleepImpl: async () => {},
          fetchImpl: async () => gqlRes([
            { id: i * 10 + 1, idMal: null, title: { romaji: `TieSeries ${i}` }, format: 'MANGA' },
            { id: i * 10 + 2, idMal: 5000 + i, title: { romaji: `TieSeries ${i}` }, format: 'MANGA' }
          ])
        });
        assert.equal(hit.id, i * 10 + 2);
        assert.equal(hit.idMal, 5000 + i);
      });
    }

    const edgeInputs = ['', '   ', null, undefined, 123, '東京喰種', '呪術廻戦'];
    for (const bad of edgeInputs) {
      await t.test(`safe null on empty/CJK title ${JSON.stringify(bad)}`, async () => {
        const hit = await fetchBestAniListMatch(bad, {
          store, sleepImpl: async () => {},
          fetchImpl: async () => gqlRes([{ id: 1, title: { native: String(bad) }, format: 'MANGA' }])
        });
        assert.equal(hit, null);
      });
    }

    const malformedPayloads = ['not-json', '{}', '{"data":{}}', '{"data":{"Page":{"media":[]}}}', '{"data":{"Page":{"media":[null]}}}'];
    for (let i = 0; i < malformedPayloads.length; i++) {
      await t.test(`malformed GraphQL payload #${i}`, async () => {
        const hit = await fetchBestAniListMatch(`Malformed ${i}`, {
          store, sleepImpl: async () => {},
          fetchImpl: async () => ({ status: 200, ok: true, headers: new Headers(), text: async () => malformedPayloads[i] })
        });
        assert.equal(hit, null);
      });
    }

    for (let i = 1; i <= 12; i++) {
      await t.test(`low similarity score < 0.4 rejected #${i}`, async () => {
        const hit = await fetchBestAniListMatch(`Very Specific Unique Query ${i}`, {
          store, sleepImpl: async () => {},
          fetchImpl: async () => gqlRes([{ id: 900 + i, title: { english: 'Completely Unrelated Romance Drama' }, format: 'MANGA' }])
        });
        assert.equal(hit, null);
      });
    }

    for (let i = 1; i <= 8; i++) {
      await t.test(`cache hit skips fetch #${i}`, async () => {
        await store.setCachedMatch(`CachedAL ${i}`, { id: 700 + i, idMal: 900 + i, title: `CachedAL ${i}`, al_score: 1, al_match_type: 'exact' }, 'anilist');
        const hit = await fetchBestAniListMatch(`CachedAL ${i}`, {
          store,
          fetchImpl: async () => { throw new Error('Should use al_cache'); }
        });
        assert.equal(hit.id, 700 + i);
      });
    }
  } finally {
    await store.closeStore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('fetchBestAniListMatch paces requests at 2100ms, prefers primary title on ties, and flags ambiguous synonym-only ties as fuzzy (0.85)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-al-live-fix-'));
  const realNow = Date.now;
  try {
    await store.initStore({ mongoUri: '', cacheFilePath: path.join(dir, 'mu.json') });

    // 1. Default rate-limit pacing >= 2100ms (matches AniList live x-ratelimit-limit: 30/min)
    Date.now = () => 1_000_000;
    const sleeps = [];
    const sleepImpl = async (ms) => sleeps.push(ms);
    await fetchBestAniListMatch('Pace Test One', {
      store,
      sleepImpl,
      fetchImpl: async () => gqlRes([])
    });
    await fetchBestAniListMatch('Pace Test Two', {
      store,
      sleepImpl,
      fetchImpl: async () => gqlRes([])
    });
    assert.deepEqual(sleeps, [2100]);

    // 2. Primary title exact match beats synonym-only exact match when score and idMal presence tie
    const primaryWin = await fetchBestAniListMatch('Exact Primary', {
      store,
      sleepImpl: async () => {},
      fetchImpl: async () =>
        gqlRes([
          {
            id: 111, idMal: 1110,
            title: { romaji: 'Other Series Side Story' },
            synonyms: ['Exact Primary'],
            format: 'MANGA'
          },
          {
            id: 222, idMal: 2220,
            title: { english: 'Exact Primary', romaji: 'Exact Primary' },
            synonyms: [],
            format: 'MANGA'
          }
        ])
    });
    assert.equal(primaryWin.id, 222);
    assert.equal(primaryWin.al_match_type, 'exact');
    assert.equal(primaryWin.al_score, 1);

    // 3. Multiple MANGA entries sharing only a generic synonym (like live Re:Zero) drop to fuzzy/0.85 for review (< 0.9)
    const ambig = await fetchBestAniListMatch('Re:Zero', {
      store,
      sleepImpl: async () => {},
      fetchImpl: async () =>
        gqlRes([
          {
            id: 85737, idMal: 74697,
            title: { english: 'Re:ZERO -Starting Life in Another World-' },
            synonyms: ['ReZero'],
            format: 'NOVEL'
          },
          {
            id: 85814, idMal: 80719,
            title: { english: 'Re:ZERO -Starting Life in Another World- Chapter 2: A Week at the Mansion' },
            synonyms: ['ReZero'],
            format: 'MANGA'
          },
          {
            id: 112218, idMal: 124470,
            title: { english: 'Re:ZERO -Starting Life in Another World- Chapter 4' },
            synonyms: ['ReZero'],
            format: 'MANGA'
          }
        ])
    });
    assert.equal(ambig.id, 85814);
    assert.equal(ambig.al_match_type, 'fuzzy');
    assert.equal(ambig.al_score, 0.85);
    assert.ok(ambig.al_score < 0.9);
  } finally {
    Date.now = realNow;
    await store.closeStore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
