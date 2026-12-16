import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from '../src/utils/store.js';
import { resetCooldowns } from '../src/utils/http.js';
import { RateLimitError, UpstreamBlockedError } from '../src/utils/errors.js';
import {
  calculateSimilarity,
  formatResult,
  fetchBestMangaUpdatesMatch,
  enrichWithMangaUpdates,
  resetEnricherDelay
} from '../src/utils/enricher.js';

test.beforeEach(() => {
  resetCooldowns();
  resetEnricherDelay();
});

test('calculateSimilarity covers exact, Jaccard, Levenshtein, short strings, and empty inputs', () => {
  assert.equal(calculateSimilarity('One Piece!', 'one piece'), 1.0);
  assert.ok(calculateSimilarity('The Seven Deadly Sins', 'Seven Deadly Sins') >= 0.75);
  assert.ok(calculateSimilarity('Berserk', 'Bersrk') > 0.7);
  assert.equal(calculateSimilarity('', 'One Piece'), 0);
  assert.equal(calculateSimilarity('   ', '   '), 0);
  assert.equal(calculateSimilarity(null, 'One Piece'), 0);
  assert.equal(calculateSimilarity('東京喰種', '???'), 0);
  assert.equal(calculateSimilarity('東京喰種', '進撃の巨人'), 0);
});

test('non-ASCII title does not falsely exact-match an empty normalized result', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-enr-'));
  await store.initStore({ mongoUri: '', cacheFilePath: path.join(dir, 'c.json') });

  const match = await fetchBestMangaUpdatesMatch('東京喰種', {
    store,
    sleepImpl: async () => {},
    fetchImpl: async () => ({
      status: 200,
      ok: true,
      url: 'https://api.mangaupdates.com/v1/series/search',
      headers: new Headers(),
      text: async () =>
        JSON.stringify({
          results: [
            {
              hit_title: '!!!',
              record: { series_id: 999, title: '???', url: 'https://mu/999', year: '2011', type: 'Manga' }
            }
          ]
        })
    })
  });

  assert.equal(match, null);
  await store.closeStore();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('enrichWithMangaUpdates uses cache, applies type penalty, and propagates RateLimitError/UpstreamBlockedError', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-enr2-'));
  await store.initStore({ mongoUri: '', cacheFilePath: path.join(dir, 'c.json') });
  await store.setCachedMatch(
    'Cached Manga',
    formatResult({ series_id: 1, title: 'Cached Manga', url: 'https://mu/1', year: '2020', type: 'Manga' }, 1.0, 'exact')
  );

  let apiCalls = 0;
  const subs = [
    { title: 'Cached Manga' },
    { title: 'Solo Leveling' },
    { title: 'Already Done', mu_id: 42, mu_title: 'Already Done' }
  ];

  const enriched = await enrichWithMangaUpdates(subs, null, {
    store,
    sleepImpl: async () => {},
    fetchImpl: async () => {
      apiCalls++;
      return {
        status: 200,
        ok: true,
        url: 'https://api.mangaupdates.com/v1/series/search',
        headers: new Headers(),
        text: async () =>
          JSON.stringify({
            results: [
              {
                hit_title: 'Solo Leveling Novel',
                record: { series_id: 10, title: 'Solo Leveling (Novel)', url: 'https://mu/10', year: '2016', type: 'Novel' }
              },
              {
                hit_title: 'Solo Leveling',
                record: { series_id: 20, title: 'Solo Leveling', url: 'https://mu/20', year: '2018', type: 'Manhwa' }
              }
            ]
          })
      };
    }
  });

  assert.equal(apiCalls, 1);
  assert.equal(enriched[0].mu_id, 1);
  assert.equal(enriched[1].mu_id, 20);
  assert.equal(enriched[2].mu_id, 42);

  await assert.rejects(
    () =>
      fetchBestMangaUpdatesMatch('Rate Limited Title', {
        store,
        sleepImpl: async () => {},
        fetchImpl: async () => ({
          status: 429,
          ok: false,
          url: 'https://api.mangaupdates.com/v1/series/search',
          headers: new Headers({ 'retry-after': '120' }),
          text: async () => 'too many requests'
        })
      }),
    RateLimitError
  );

  resetCooldowns();
  await assert.rejects(
    () =>
      fetchBestMangaUpdatesMatch('Blocked Title', {
        store,
        sleepImpl: async () => {},
        fetchImpl: async () => ({
          status: 403,
          ok: false,
          url: 'https://api.mangaupdates.com/v1/series/search',
          headers: new Headers(),
          text: async () => 'forbidden'
        })
      }),
    UpstreamBlockedError
  );

  await store.closeStore();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('enrichWithMangaUpdates invokes onProgress and propagates RateLimitError/UpstreamBlockedError out of Promise.all', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-enr3-'));
  await store.initStore({ mongoUri: '', cacheFilePath: path.join(dir, 'c.json') });

  const progressEvents = [];
  const noMatchResult = await enrichWithMangaUpdates(
    [{ title: 'Unknown Title XYZ' }],
    (done, total) => progressEvents.push([done, total]),
    {
      store,
      sleepImpl: async () => {},
      fetchImpl: async () => ({
        status: 200,
        ok: true,
        url: 'https://api.mangaupdates.com/v1/series/search',
        headers: new Headers(),
        text: async () => JSON.stringify({ results: [] })
      })
    }
  );
  assert.deepEqual(progressEvents, [[1, 1]]);
  assert.equal(noMatchResult[0].mu_id, null);
  assert.equal(noMatchResult[0].mu_match_type, 'none');

  await assert.rejects(
    () =>
      enrichWithMangaUpdates(
        [{ title: 'Title A' }, { title: 'Title B' }],
        null,
        {
          store,
          sleepImpl: async () => {},
          fetchImpl: async () => ({
            status: 429,
            ok: false,
            url: 'https://api.mangaupdates.com/v1/series/search',
            headers: new Headers({ 'retry-after': '90' }),
            text: async () => 'rate limited'
          })
        }
      ),
    RateLimitError
  );

  resetCooldowns();
  await assert.rejects(
    () =>
      enrichWithMangaUpdates(
        [{ title: 'Title C' }, { title: 'Title D' }],
        null,
        {
          store,
          sleepImpl: async () => {},
          fetchImpl: async () => ({
            status: 403,
            ok: false,
            url: 'https://api.mangaupdates.com/v1/series/search',
            headers: new Headers(),
            text: async () => 'blocked'
          })
        }
      ),
    UpstreamBlockedError
  );

  await store.closeStore();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Phase 3 matrix: 50+ similarity, penalty, and non-ASCII assertions', async (t) => {
  for (let i = 1; i <= 40; i++) {
    await t.test(`similarity identity ${i}`, () => {
      const s = `Manga Title ${i}!`;
      assert.equal(calculateSimilarity(s, `manga title ${i}`), 1.0);
    });
  }

  const nonAscii = ['東京喰種', '進撃の巨人', '나 혼자만 레벨업', '鬼滅の刃', 'チェンソーマン', '呪術廻戦', '!!!'];
  for (const title of nonAscii) {
    await t.test(`non-ASCII safe similarity "${title}"`, () => {
      assert.equal(calculateSimilarity(title, '???'), 0);
    });
  }

  for (const type of ['Doujinshi', 'Anthology', 'Novel']) {
    await t.test(`type penalty rejects unexpected ${type}`, async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-pen-'));
      try {
        await store.initStore({ mongoUri: '', cacheFilePath: path.join(dir, 'c.json') });
        const res = await fetchBestMangaUpdatesMatch('Example Series', {
          store,
          sleepImpl: async () => {},
          fetchImpl: async () => ({
            status: 200,
            ok: true,
            url: 'https://api.mangaupdates.com/v1/series/search',
            headers: new Headers(),
            text: async () =>
              JSON.stringify({
                results: [
                  {
                    hit_title: 'Example Series Extra',
                    record: { series_id: 55, title: 'Example Series Extra', url: 'https://mu/55', year: '2020', type }
                  }
                ]
              })
          })
        });
        assert.equal(res, null);
      } finally {
        await store.closeStore();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  for (const [query, type] of [
    ['Example Doujin', 'Doujinshi'],
    ['Example Anthology', 'Anthology'],
    ['Example Novel', 'Novel']
  ]) {
    await t.test(`type penalty skipped when query mentions ${type}`, async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-pen-ok-'));
      try {
        await store.initStore({ mongoUri: '', cacheFilePath: path.join(dir, 'c.json') });
        const res = await fetchBestMangaUpdatesMatch(query, {
          store,
          sleepImpl: async () => {},
          fetchImpl: async () => ({
            status: 200,
            ok: true,
            url: 'https://api.mangaupdates.com/v1/series/search',
            headers: new Headers(),
            text: async () =>
              JSON.stringify({
                results: [
                  {
                    hit_title: `${query} Extra`,
                    record: { series_id: 56, title: `${query} Extra`, url: 'https://mu/56', year: '2021', type }
                  }
                ]
              })
          })
        });
        assert.ok(res);
        assert.equal(res.id, 56);
        assert.equal(res.type, type);
      } finally {
        await store.closeStore();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});
