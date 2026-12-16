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
