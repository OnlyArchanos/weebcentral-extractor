import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  initStore,
  closeStore,
  getStoreMode,
  pingStore,
  getCachedMatch,
  setCachedMatch,
  createSession,
  getSession,
  updateSession,
  rejectSessionMatches,
  sweepExpiredMemorySessions
} from '../src/utils/store.js';
import { ValidationError } from '../src/utils/errors.js';

function makeTempCachePath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-store-'));
  return { dir, file: path.join(dir, 'cache.json') };
}

function createFakeMongoFactory({ failConnect = false, failPing = false } = {}) {
  const collections = { mu_cache: new Map(), sessions: new Map() };
  const indexes = [];
  return {
    indexes,
    collections,
    factory: () => ({
      connect: async () => {
        if (failConnect) throw new Error('ECONNREFUSED');
      },
      close: async () => {},
      db: () => ({
        command: async () => {
          if (failPing) throw new Error('ping failed');
          return { ok: 1 };
        },
        collection: (name) => ({
          createIndex: async (spec, opts) => {
            indexes.push({ name, spec, opts });
          },
          findOne: async (query) => collections[name].get(query._id) || null,
          updateOne: async (query, update, opts = {}) => {
            const existing = collections[name].get(query._id);
            if (!existing && opts.upsert) {
              collections[name].set(query._id, { _id: query._id, ...update.$set });
              return;
            }
            if (existing && update.$set) {
              for (const [k, v] of Object.entries(update.$set)) {
                const parts = k.split('.');
                let cur = existing;
                for (let i = 0; i < parts.length - 1; i++) {
                  const key = Array.isArray(cur) ? Number(parts[i]) : parts[i];
                  if (cur[key] === undefined) cur[key] = {};
                  cur = cur[key];
                }
                const last = Array.isArray(cur) ? Number(parts.at(-1)) : parts.at(-1);
                cur[last] = v;
              }
            }
          },
          insertOne: async (doc) => {
            collections[name].set(doc._id, structuredClone(doc));
          },
          findOneAndUpdate: async (query, update) => {
            const existing = collections[name].get(query._id);
            if (!existing) return null;
            if (query.expiresAt?.$gt && existing.expiresAt <= query.expiresAt.$gt) return null;
            for (const [k, v] of Object.entries(update.$set)) {
              const parts = k.split('.');
              let cur = existing;
              for (let i = 0; i < parts.length - 1; i++) {
                if (!cur[parts[i]]) cur[parts[i]] = {};
                cur = cur[parts[i]];
              }
              cur[parts.at(-1)] = v;
            }
            return structuredClone(existing);
          }
        })
      })
    })
  };
}

test('memory mode loads real cache JSON structure, debounces writes, and flushes on close', async () => {
  const { dir, file } = makeTempCachePath();
  fs.writeFileSync(
    file,
    JSON.stringify({ 'pandora hearts': { id: 8690952745, title: 'Pandora Hearts', mu_score: 1, mu_match_type: 'exact' } }),
    'utf8'
  );

  await initStore({ mongoUri: '', cacheFilePath: file });
  assert.equal(getStoreMode(), 'memory');
  assert.equal(await pingStore(), true);
  assert.equal((await getCachedMatch('Pandora Hearts')).id, 8690952745);

  await setCachedMatch('  One Piece ', { id: 13, title: 'One Piece' });
  await closeStore();

  const disk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(disk['one piece'].id, 13);
  assert.equal(disk['pandora hearts'].id, 8690952745);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('mongo mode creates TTL index, updates positional rejections, and falls back when connect fails', async () => {
  const fake = createFakeMongoFactory();
  await initStore({ mongoUri: 'mongodb://fake', mongoClientFactory: fake.factory });
  assert.equal(getStoreMode(), 'mongo');
  assert.equal(await pingStore(), true);
  assert.equal(fake.indexes.length, 1);
  assert.deepEqual(fake.indexes[0].opts, { expireAfterSeconds: 0 });

  await setCachedMatch('Berserk', { id: 2, title: 'Berserk' });
  assert.equal((await getCachedMatch('berserk')).id, 2);

  const s = await createSession({ userId: 'UMongo' });
  await updateSession(s._id, {
    status: 'complete',
    subscriptions: [{ title: 'Orig', mu_id: 99, mu_title: 'Wrong', mu_url: 'https://mu/99', mu_year: '2010', mu_score: 0.6, mu_match_type: 'fuzzy' }]
  });
  await rejectSessionMatches(s._id, [0]);
  const updated = await getSession(s._id);
  assert.equal(updated.subscriptions[0].mu_id, null);
  assert.equal(updated.subscriptions[0].mu_title, 'Orig');
  await closeStore();

  const { dir, file } = makeTempCachePath();
  const broken = createFakeMongoFactory({ failConnect: true });
  await initStore({ mongoUri: 'mongodb://broken', cacheFilePath: file, mongoClientFactory: broken.factory });
  assert.equal(getStoreMode(), 'memory');
  await closeStore();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('memory session sweep removes expired sessions and preserves active ones', async () => {
  const { dir, file } = makeTempCachePath();
  await initStore({ mongoUri: '', cacheFilePath: file });
  const s = await createSession({ userId: 'UTTL' });
  assert.equal(sweepExpiredMemorySessions(Date.now() + 1000), 0);
  assert.equal(sweepExpiredMemorySessions(Date.now() + 3_700_000), 1);
  assert.equal(await getSession(s._id), null);
  await closeStore();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('updateSession supports dot-path patches, summary omits subscriptions, and rejectSessionMatches validates inputs', async () => {
  const { dir, file } = makeTempCachePath();
  await initStore({ mongoUri: '', cacheFilePath: file });

  const s = await createSession({ userId: 'UEdge' });
  const patched = await updateSession(s._id, {
    status: 'enriching',
    'enrichment.mangaupdates': { status: 'running', current: 1, total: 2, error: null },
    subscriptions: [
      { title: 'Sub A', mu_id: 1, mu_title: 'A', mu_url: 'https://mu/1', mu_year: '2020', mu_score: 0.9, mu_match_type: 'fuzzy' }
    ]
  });
  assert.equal(patched.status, 'enriching');
  assert.equal(patched.enrichment.mangaupdates.status, 'running');
  assert.equal(patched.count, 1);

  const summary = await getSession(s._id, { summary: true });
  assert.equal(summary.count, 1);
  assert.equal('subscriptions' in summary, false);

  await assert.rejects(() => rejectSessionMatches(s._id, 'not-an-array'), ValidationError);
  await assert.rejects(() => rejectSessionMatches(s._id, [5]), ValidationError);
  await assert.rejects(() => rejectSessionMatches(s._id, [-1]), ValidationError);
  await assert.rejects(() => rejectSessionMatches(s._id, [0.5]), ValidationError);

  assert.equal(await rejectSessionMatches(s._id, []), true);
  assert.equal(await rejectSessionMatches('missing-session', [0]), false);

  assert.equal(await rejectSessionMatches(s._id, [0, 0]), true);
  const after = await getSession(s._id);
  assert.equal(after.subscriptions[0].mu_id, null);
  assert.equal(after.subscriptions[0].mu_title, 'Sub A');
  assert.equal(after.subscriptions[0].mu_score, 0);
  assert.equal(after.subscriptions[0].mu_match_type, 'none');

  await closeStore();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('pingStore returns false when mongo ping fails', async () => {
  const fake = createFakeMongoFactory({ failPing: true });
  await initStore({ mongoUri: 'mongodb://fake', mongoClientFactory: fake.factory });
  assert.equal(getStoreMode(), 'mongo');
  assert.equal(await pingStore(), false);
  await closeStore();
});
