import test from 'node:test';
import assert from 'node:assert/strict';
import { importToAniList } from '../src/utils/anilistImporter.js';
import { resetCooldowns } from '../src/utils/http.js';
import { OAuthExpiredError, RateLimitError, UpstreamHttpError } from '../src/utils/errors.js';

const mockRes = (body, status = 200, headers = {}) => ({
  status,
  ok: status >= 200 && status < 300,
  headers: new Headers(headers),
  text: async () => JSON.stringify(body)
});

test.beforeEach(() => resetCooldowns());

test('importToAniList skips existing entries across lists, deduplicates al_id, paces writes, and handles per-item failures', async () => {
  const subs = [
    { title: 'Existing Reading', al_id: 10 },
    { title: 'Existing Completed', al_id: 20 },
    { title: 'New One', al_id: 30 },
    { title: 'New One Dup', al_id: 30 },
    { title: 'Deleted Media', al_id: 40 },
    { title: 'Unmatched', al_id: null }
  ];

  const mutatedIds = [];
  const sleeps = [];
  const snapshots = [];

  const result = await importToAniList(
    subs,
    'tok_live',
    (p) => snapshots.push({ ...p }),
    {
      delayMs: 25,
      sleepImpl: async (ms) => sleeps.push(ms),
      fetchImpl: async (_url, init) => {
        assert.equal(init.headers.Authorization, 'Bearer tok_live');
        const { query, variables } = JSON.parse(init.body);
        if (query.includes('Viewer')) return mockRes({ data: { Viewer: { id: 777, name: 'Reader' } } });
        if (query.includes('MediaListCollection')) {
          assert.equal(variables.userId, 777);
          return mockRes({
            data: {
              MediaListCollection: {
                lists: [
                  { entries: [{ mediaId: 10 }] },
                  { entries: [{ mediaId: 20 }] }
                ]
              }
            }
          });
        }
        mutatedIds.push(variables.mediaId);
        if (variables.mediaId === 40) return mockRes({ errors: [{ message: 'Not Found' }] }, 404);
        return mockRes({ data: { SaveMediaListEntry: { id: 1, mediaId: variables.mediaId, status: 'CURRENT' } } });
      }
    }
  );

  assert.deepEqual(mutatedIds, [30, 40]);
  assert.deepEqual(sleeps, [25]);
  assert.deepEqual(result, { total: 4, added: 1, skipped: 2, failed: 1 });
  assert.deepEqual(snapshots[0], { current: 2, total: 4, added: 0, skipped: 2, failed: 0 });
  assert.deepEqual(snapshots.at(-1), { current: 4, total: 4, added: 1, skipped: 2, failed: 1 });
});

test('importToAniList attaches err.progress on 401/429 mid-import aborts', async () => {
  const subs = [{ title: 'A', al_id: 1 }, { title: 'B', al_id: 2 }];
  let writes = 0;

  let caught;
  try {
    await importToAniList(subs, 'tok_exp', null, {
      delayMs: 0,
      sleepImpl: async () => {},
      fetchImpl: async (_u, init) => {
        const { query } = JSON.parse(init.body);
        if (query.includes('Viewer')) return mockRes({ data: { Viewer: { id: 1 } } });
        if (query.includes('MediaListCollection')) return mockRes({ data: { MediaListCollection: { lists: [] } } });
        writes++;
        if (writes === 1) return mockRes({ data: { SaveMediaListEntry: { id: 1 } } });
        return mockRes({ errors: [{ message: 'Invalid token' }] }, 401);
      }
    });
  } catch (err) {
    caught = err;
  }

  assert.ok(caught instanceof OAuthExpiredError);
  assert.deepEqual(caught.progress, { current: 1, total: 2, added: 1, skipped: 0, failed: 0 });

  await assert.rejects(
    () =>
      importToAniList(subs, 'tok_rl', null, {
        delayMs: 0,
        sleepImpl: async () => {},
        fetchImpl: async (_u, init) => {
          const { query } = JSON.parse(init.body);
          if (query.includes('Viewer')) return mockRes({ data: { Viewer: { id: 1 } } });
          if (query.includes('MediaListCollection')) return mockRes({ data: { MediaListCollection: { lists: [] } } });
          return mockRes({}, 429, { 'retry-after': '90' });
        }
      }),
    RateLimitError
  );
});

test('Phase 3 matrix: importer input validation, multi-list skip, partial failure, and aborts (55 cases)', async (t) => {
  for (let i = 0; i < 10; i++) {
    await t.test(`empty/unmatched/invalid al_id skips network completely #${i}`, async () => {
      const badSubs = [{ title: 'N1', al_id: null }, { title: 'N2', al_id: 0 }, { title: 'N3', al_id: -i }, { title: 'N4', al_id: '10' }];
      const res = await importToAniList(badSubs, 'tok', null, {
        fetchImpl: async () => { throw new Error('Should not call network'); }
      });
      assert.deepEqual(res, { total: 0, added: 0, skipped: 0, failed: 0 });
    });
  }

  for (const statusName of ['CURRENT', 'COMPLETED', 'PLANNING', 'PAUSED', 'DROPPED', 'REPEATING', 'CUSTOM']) {
    await t.test(`100% existing in ${statusName} skips all mutations`, async () => {
      let mutCalls = 0;
      const res = await importToAniList([{ title: 'Owned', al_id: 55 }], 'tok', null, {
        fetchImpl: async (_u, init) => {
          const { query } = JSON.parse(init.body);
          if (query.includes('Viewer')) return mockRes({ data: { Viewer: { id: 1 } } });
          if (query.includes('MediaListCollection')) return mockRes({ data: { MediaListCollection: { lists: [{ name: statusName, entries: [{ mediaId: 55 }] }] } } });
          mutCalls++;
          return mockRes({});
        }
      });
      assert.equal(mutCalls, 0);
      assert.deepEqual(res, { total: 1, added: 0, skipped: 1, failed: 0 });
    });
  }

  for (let i = 1; i <= 20; i++) {
    await t.test(`mixed batch #${i} partial failure resilience`, async () => {
      const batch = [{ al_id: 1 }, { al_id: 2 }, { al_id: 3 }, { al_id: 3 }];
      const res = await importToAniList(batch, 'tok', null, {
        delayMs: 0, sleepImpl: async () => {},
        fetchImpl: async (_u, init) => {
          const { query, variables } = JSON.parse(init.body);
          if (query.includes('Viewer')) return mockRes({ data: { Viewer: { id: 9 } } });
          if (query.includes('MediaListCollection')) return mockRes({ data: { MediaListCollection: { lists: [{ entries: [{ mediaId: 1 }] }] } } });
          if (variables.mediaId === 2) return mockRes({ errors: [{ message: 'Validation', status: 400 }] }, 200);
          return mockRes({ data: { SaveMediaListEntry: { id: i } } });
        }
      });
      assert.deepEqual(res, { total: 3, added: 1, skipped: 1, failed: 1 });
    });
  }

  for (let i = 1; i <= 18; i++) {
    await t.test(`GraphQL embedded status=401 throws OAuthExpiredError #${i}`, async () => {
      await assert.rejects(
        () => importToAniList([{ al_id: i }], 'tok', null, {
          delayMs: 0, sleepImpl: async () => {},
          fetchImpl: async () => mockRes({ errors: [{ message: 'Invalid token', status: 401 }] }, 200)
        }),
        OAuthExpiredError
      );
    });
  }
});

test('importToAniList throws UpstreamHttpError and sends zero mutations when MediaListCollection is malformed or missing on HTTP 200', async () => {
  const payloads = [
    {},
    { data: {} },
    { data: { MediaListCollection: null } },
    { data: { MediaListCollection: { lists: null } } },
    { data: { MediaListCollection: { lists: 'not-an-array' } } }
  ];

  for (const body of payloads) {
    let mutCalls = 0;
    await assert.rejects(
      () =>
        importToAniList([{ title: 'Berserk', al_id: 30002 }], 'tok_live', null, {
          delayMs: 0,
          sleepImpl: async () => {},
          fetchImpl: async (_u, init) => {
            const { query } = JSON.parse(init.body);
            if (query.includes('Viewer')) return mockRes({ data: { Viewer: { id: 1 } } });
            if (query.includes('MediaListCollection')) return mockRes(body, 200);
            mutCalls++;
            return mockRes({ data: { SaveMediaListEntry: { id: 1 } } });
          }
        }),
      (err) => err instanceof UpstreamHttpError && err.upstream === 'anilist'
    );
    assert.equal(mutCalls, 0);
  }
});

test('importToAniList defaults to 2100ms pacing and treats AniList HTTP 400 Invalid token as OAuthExpiredError', async () => {
  const sleeps = [];
  const res = await importToAniList(
    [{ title: 'One', al_id: 1 }, { title: 'Two', al_id: 2 }],
    'tok_live',
    null,
    {
      sleepImpl: async (ms) => sleeps.push(ms),
      fetchImpl: async (_u, init) => {
        const { query, variables } = JSON.parse(init.body);
        if (query.includes('Viewer')) return mockRes({ data: { Viewer: { id: 1 } } });
        if (query.includes('MediaListCollection')) return mockRes({ data: { MediaListCollection: { lists: [] } } });
        return mockRes({ data: { SaveMediaListEntry: { id: variables.mediaId, mediaId: variables.mediaId, status: 'CURRENT' } } });
      }
    }
  );
  assert.deepEqual(res, { total: 2, added: 2, skipped: 0, failed: 0 });
  assert.deepEqual(sleeps, [2100]);

  const invalidTokenBody = { data: null, errors: [{ message: 'Invalid token', status: 400 }] };

  // Viewer call returning HTTP 400 Invalid token
  await assert.rejects(
    () =>
      importToAniList([{ title: 'A', al_id: 1 }], 'tok_bad', null, {
        delayMs: 0,
        sleepImpl: async () => {},
        fetchImpl: async () => mockRes(invalidTokenBody, 400)
      }),
    OAuthExpiredError
  );

  // Mid-import mutation returning HTTP 400 Invalid token preserves err.progress
  let writes = 0;
  let caught;
  try {
    await importToAniList([{ title: 'A', al_id: 1 }, { title: 'B', al_id: 2 }], 'tok_exp', null, {
      delayMs: 0,
      sleepImpl: async () => {},
      fetchImpl: async (_u, init) => {
        const { query } = JSON.parse(init.body);
        if (query.includes('Viewer')) return mockRes({ data: { Viewer: { id: 1 } } });
        if (query.includes('MediaListCollection')) return mockRes({ data: { MediaListCollection: { lists: [] } } });
        writes++;
        if (writes === 1) return mockRes({ data: { SaveMediaListEntry: { id: 1 } } });
        return mockRes(invalidTokenBody, 400);
      }
    });
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof OAuthExpiredError);
  assert.deepEqual(caught.progress, { current: 1, total: 2, added: 1, skipped: 0, failed: 0 });
});
