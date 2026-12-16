import test from 'node:test';
import assert from 'node:assert/strict';
import { importToAniList } from '../src/utils/anilistImporter.js';
import { resetCooldowns } from '../src/utils/http.js';
import { OAuthExpiredError, RateLimitError } from '../src/utils/errors.js';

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
