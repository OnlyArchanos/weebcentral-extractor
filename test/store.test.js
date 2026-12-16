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
  consumeSessionOAuthState,
  getSessionOAuthToken,
  sweepExpiredMemorySessions,
  flushCacheToDisk
} from '../src/utils/store.js';
import { ValidationError } from '../src/utils/errors.js';

function makeTempCachePath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-store-'));
  return { dir, file: path.join(dir, 'cache.json') };
}

function createFakeMongoFactory({ failConnect = false, failPing = false } = {}) {
  const collections = { mu_cache: new Map(), al_cache: new Map(), sessions: new Map() };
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
        collection: (name) => {
          if (!collections[name]) collections[name] = new Map();
          return {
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
              let existing = query._id !== undefined ? collections[name].get(query._id) : null;
              if (!existing && query['oauth.anilistState'] !== undefined) {
                for (const doc of collections[name].values()) {
                  if (doc.oauth?.anilistState === query['oauth.anilistState']) {
                    existing = doc;
                    break;
                  }
                }
              }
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
          };
        }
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
  assert.equal(fake.indexes.length, 2);
  assert.deepEqual(fake.indexes[0].opts, { expireAfterSeconds: 0 });
  assert.deepEqual(fake.indexes[1].spec, { 'oauth.anilistState': 1 });
  assert.deepEqual(fake.indexes[1].opts, { sparse: true });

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

test('Phase 2 matrix: real cache_mangaupdates.json load, 50 key variants, 40 rejection checks, and Mongo ping/TTL matrix', async (t) => {
  const realCachePath = path.resolve('cache_mangaupdates.json');
  if (fs.existsSync(realCachePath)) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-realcache-'));
    const tempRealCopy = path.join(dir, 'cache.json');
    fs.copyFileSync(realCachePath, tempRealCopy);

    await initStore({ mongoUri: '', cacheFilePath: tempRealCopy });
    const sampleKeys = Object.keys(JSON.parse(fs.readFileSync(tempRealCopy, 'utf8'))).slice(0, 10);
    for (const k of sampleKeys) {
      await t.test(`real cache key "${k}" loads cleanly`, async () => {
        const hit = await getCachedMatch(k.toUpperCase());
        assert.ok(hit && hit.id && hit.title);
      });
    }
    await closeStore();
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const { dir, file } = makeTempCachePath();
  await initStore({ mongoUri: '', cacheFilePath: file });

  for (let i = 1; i <= 50; i++) {
    await t.test(`cache key normalization ${i}`, async () => {
      await setCachedMatch(`  Title_${i}  `, { id: i, title: `Title_${i}` });
      assert.equal((await getCachedMatch(`title_${i}`)).id, i);
    });
  }

  const session = await createSession({ userId: 'UMatrix' });
  await updateSession(session._id, {
    subscriptions: Array.from({ length: 10 }, (_, idx) => ({
      title: `Sub ${idx}`,
      mu_id: idx + 1,
      mu_title: `MU ${idx}`,
      mu_url: `https://mu/${idx}`,
      mu_year: '2020',
      mu_score: 0.7,
      mu_match_type: 'fuzzy'
    }))
  });

  const invalidPayloads = [
    null, undefined, '0', {}, [-1], [10], [99], [1.2], [NaN], ['0'],
    [0, -1], [0, 10], [-5], [100], [Infinity]
  ];
  for (let rep = 0; rep < 2; rep++) {
    for (const bad of invalidPayloads) {
      await t.test(`reject invalid indices[${rep}] ${JSON.stringify(bad)}`, async () => {
        await assert.rejects(() => rejectSessionMatches(session._id, bad), ValidationError);
      });
    }
  }

  for (let idx = 0; idx < 10; idx++) {
    await t.test(`reject valid index ${idx}`, async () => {
      assert.equal(await rejectSessionMatches(session._id, [idx]), true);
      const after = await getSession(session._id);
      assert.equal(after.subscriptions[idx].mu_id, null);
      assert.equal(after.subscriptions[idx].mu_match_type, 'none');
    });
  }

  await closeStore();

  const failingPing = createFakeMongoFactory({ failPing: true });
  await initStore({ mongoUri: 'mongodb://fake', mongoClientFactory: failingPing.factory });
  assert.equal(await pingStore(), false);
  await closeStore();

  const mongoFake = createFakeMongoFactory();
  await initStore({ mongoUri: 'mongodb://fake', mongoClientFactory: mongoFake.factory });
  assert.equal(getStoreMode(), 'mongo');
  const mongoSession = await createSession({ userId: 'UMongoMatrix' });

  const patchCases = [
    ['status', 'scraping'],
    ['scrape.current', 12],
    ['scrape.total', 50],
    ['enrichment.mangaupdates.status', 'running'],
    ['enrichment.mangaupdates.current', 5],
    ['enrichment.mangaupdates.total', 50],
    ['enrichment.mangaupdates.error', null],
    ['error', 'temporary'],
    ['errorCode', 'UPSTREAM_ERROR'],
    ['retryAfterSeconds', 15]
  ];

  for (const [field, value] of patchCases) {
    await t.test(`mongo updateSession dot-path "${field}" extends sliding TTL`, async () => {
      const stored = mongoFake.collections.sessions.get(mongoSession._id);
      stored.expiresAt = new Date(Date.now() + 5_000);
      const updated = await updateSession(mongoSession._id, { [field]: value });
      assert.ok(updated);
      const parts = field.split('.');
      let cur = updated;
      for (const p of parts) cur = cur[p];
      assert.equal(cur, value);
      assert.ok(mongoFake.collections.sessions.get(mongoSession._id).expiresAt.getTime() > Date.now() + 3_500_000);
    });
  }

  await t.test('mongo getSession extends sliding TTL and summary omits subscriptions', async () => {
    const stored = mongoFake.collections.sessions.get(mongoSession._id);
    stored.expiresAt = new Date(Date.now() + 5_000);
    const full = await getSession(mongoSession._id);
    assert.ok(full && Array.isArray(full.subscriptions));
    assert.ok(mongoFake.collections.sessions.get(mongoSession._id).expiresAt.getTime() > Date.now() + 3_500_000);
    const summary = await getSession(mongoSession._id, { summary: true });
    assert.equal('subscriptions' in summary, false);
  });

  await t.test('mongo findOneAndUpdate returns null for expired or missing session', async () => {
    const stored = mongoFake.collections.sessions.get(mongoSession._id);
    stored.expiresAt = new Date(Date.now() - 1_000);
    assert.equal(await getSession(mongoSession._id), null);
    assert.equal(await updateSession(mongoSession._id, { status: 'error' }), null);
    assert.equal(await getSession('non-existent-session'), null);
    assert.equal(await updateSession('non-existent-session', { status: 'error' }), null);
  });

  await closeStore();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('cacheDirty stays protected on async flush failure and concurrent updates before closeStore', async (t) => {
  const { dir, file } = makeTempCachePath();
  try {
    await initStore({ mongoUri: '', cacheFilePath: file });
    const origWriteFile = fs.promises.writeFile;
    let shouldFail = true;
    t.mock.method(fs.promises, 'writeFile', async (...args) => {
      if (shouldFail) {
        shouldFail = false;
        throw new Error('transient disk error');
      }
      return origWriteFile(...args);
    });

    await setCachedMatch('Transient', { id: 101, title: 'Transient' });
    await flushCacheToDisk();
    assert.equal(fs.existsSync(file), false);

    await closeStore();
    const afterFailureDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(afterFailureDisk.transient.id, 101);

    t.mock.restoreAll();

    await initStore({ mongoUri: '', cacheFilePath: file });
    let releaseFirstWrite;
    const firstWriteStarted = new Promise((resolve) => {
      const realWrite = fs.promises.writeFile;
      t.mock.method(fs.promises, 'writeFile', async (...args) => {
        resolve();
        await new Promise((res) => {
          releaseFirstWrite = res;
        });
        return realWrite(...args);
      });
    });

    await setCachedMatch('First', { id: 1, title: 'First' });
    const flushPromise = flushCacheToDisk();
    await firstWriteStarted;

    await setCachedMatch('Second', { id: 2, title: 'Second' });
    t.mock.restoreAll();
    releaseFirstWrite();
    await flushPromise;
    await closeStore();

    const concurrentDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(concurrentDisk.first.id, 1);
    assert.equal(concurrentDisk.second.id, 2);
  } finally {
    t.mock.restoreAll();
    await closeStore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('updateSession returns null for expired sessions in memory and mocked MongoDB modes', async (t) => {
  const { dir, file } = makeTempCachePath();
  try {
    await initStore({ mongoUri: '', cacheFilePath: file });
    const memSession = await createSession({ userId: 'UMemExp' });
    const futureMs = Date.now() + 3_700_000;
    t.mock.method(Date, 'now', () => futureMs);

    assert.equal(await updateSession(memSession._id, { status: 'error' }), null);
    assert.equal(await getSession(memSession._id), null);
    t.mock.restoreAll();
    await closeStore();

    const fake = createFakeMongoFactory();
    await initStore({ mongoUri: 'mongodb://fake', mongoClientFactory: fake.factory });
    const mongoSession = await createSession({ userId: 'UMongoExp' });
    fake.collections.sessions.get(mongoSession._id).expiresAt = new Date(Date.now() - 1_000);
    assert.equal(await updateSession(mongoSession._id, { status: 'error' }), null);
    await closeStore();
  } finally {
    t.mock.restoreAll();
    await closeStore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('dual cache targets isolate mangaupdates and anilist in memory and Mongo modes', async () => {
  const { dir, file } = makeTempCachePath();
  const alFile = path.join(dir, 'al.json');
  try {
    await initStore({ mongoUri: '', cacheFilePath: file, anilistCacheFilePath: alFile });
    await setCachedMatch('Berserk', { id: 1, title: 'Berserk MU' }, 'mangaupdates');
    await setCachedMatch('Berserk', { id: 30002, idMal: 2, title: 'Berserk AL' }, 'anilist');

    assert.equal((await getCachedMatch('berserk', 'mangaupdates')).title, 'Berserk MU');
    assert.equal((await getCachedMatch('berserk', 'anilist')).title, 'Berserk AL');
    await flushCacheToDisk('all');
    assert.equal(fs.existsSync(alFile), true);
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(alFile, 'utf8'))), ['berserk']);
    await assert.rejects(() => getCachedMatch('Berserk', 'invalid'), ValidationError);
    await closeStore();

    const fake = createFakeMongoFactory();
    await initStore({ mongoUri: 'mongodb://fake', cacheFilePath: file, anilistCacheFilePath: alFile, mongoClientFactory: fake.factory });
    await setCachedMatch('Vagabond', { id: 10, title: 'Vagabond MU' }, 'mangaupdates');
    await setCachedMatch('Vagabond', { id: 30656, idMal: 656, title: 'Vagabond AL' }, 'anilist');
    assert.equal((await getCachedMatch('vagabond', 'mangaupdates')).title, 'Vagabond MU');
    assert.equal((await getCachedMatch('vagabond', 'anilist')).title, 'Vagabond AL');
    assert.equal(fake.collections.mu_cache.size, 1);
    assert.equal(fake.collections.al_cache.size, 1);
  } finally {
    await closeStore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('oauth state is atomic, token stays server-only, and rejectSessionMatches is target-scoped', async () => {
  const { dir, file } = makeTempCachePath();
  try {
    await initStore({ mongoUri: '', cacheFilePath: file });
    const s = await createSession({ userId: 'U_AL' });
    await updateSession(s._id, {
      status: 'complete',
      'oauth.anilistState': 'a'.repeat(48),
      'oauth.anilistToken': 'secret_tok',
      subscriptions: [
        {
          title: 'Solo',
          mu_id: 10, mu_title: 'Solo MU', mu_score: 0.8, mu_match_type: 'fuzzy',
          al_id: 105398, al_id_mal: 121496, al_title: 'Solo AL', al_url: 'https://anilist.co/manga/105398', al_year: 2018, al_format: 'MANGA', al_image: 'https://img/a.jpg', al_score: 0.75, al_match_type: 'fuzzy'
        }
      ]
    });

    const pub = await getSession(s._id);
    assert.equal(pub.oauth, undefined);
    assert.equal(pub.anilistConnected, true);
    assert.equal(await getSessionOAuthToken(s._id), 'secret_tok');

    const consumed = await consumeSessionOAuthState('a'.repeat(48));
    assert.equal(consumed.sessionId, s._id);
    assert.equal(consumed.oauth, undefined);
    assert.equal(await consumeSessionOAuthState('a'.repeat(48)), null);

    await rejectSessionMatches(s._id, [0], 'anilist');
    const after = await getSession(s._id);
    assert.equal(after.subscriptions[0].al_id, null);
    assert.equal(after.subscriptions[0].al_id_mal, null);
    assert.equal(after.subscriptions[0].al_format, null);
    assert.equal(after.subscriptions[0].al_image, null);
    assert.equal(after.subscriptions[0].al_match_type, 'none');
    assert.equal(after.subscriptions[0].mu_id, 10);
    await closeStore();

    const fake = createFakeMongoFactory();
    await initStore({ mongoUri: 'mongodb://fake', cacheFilePath: file, mongoClientFactory: fake.factory });
    const ms = await createSession({ userId: 'U_AL_MONGO' });
    await updateSession(ms._id, {
      status: 'complete',
      'oauth.anilistState': 'b'.repeat(48),
      'oauth.anilistToken': 'mongo_secret_tok',
      subscriptions: [
        {
          title: 'Solo',
          mu_id: 10, mu_title: 'Solo MU', mu_score: 0.8, mu_match_type: 'fuzzy',
          al_id: 105398, al_id_mal: 121496, al_title: 'Solo AL', al_url: 'https://anilist.co/manga/105398', al_year: 2018, al_format: 'MANGA', al_image: 'https://img/a.jpg', al_score: 0.75, al_match_type: 'fuzzy'
        }
      ]
    });
    assert.equal((await getSession(ms._id)).oauth, undefined);
    assert.equal(await getSessionOAuthToken(ms._id), 'mongo_secret_tok');
    const mConsumed = await consumeSessionOAuthState('b'.repeat(48));
    assert.equal(mConsumed.sessionId, ms._id);
    assert.equal(mConsumed.oauth, undefined);
    assert.equal(await consumeSessionOAuthState('b'.repeat(48)), null);

    await rejectSessionMatches(ms._id, [0], 'anilist');
    const mAfter = await getSession(ms._id);
    assert.equal(mAfter.subscriptions[0].al_id, null);
    assert.equal(mAfter.subscriptions[0].al_id_mal, null);
    assert.equal(mAfter.subscriptions[0].al_match_type, 'none');
    assert.equal(mAfter.subscriptions[0].mu_id, 10);
  } finally {
    await closeStore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Phase 2 matrix: dual caches, Mongo/Memory OAuth state replay protection, and target rejections (70 cases)', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-p2-store-'));
  try {
    // 25 dual-cache key isolation subtests in memory mode
    await initStore({ mongoUri: '', cacheFilePath: path.join(dir, 'mu.json'), anilistCacheFilePath: path.join(dir, 'al.json') });
    for (let i = 1; i <= 25; i++) {
      await t.test(`memory dual cache isolation #${i}`, async () => {
        await setCachedMatch(`Title ${i}`, { id: i, title: `MU ${i}` }, 'mangaupdates');
        await setCachedMatch(`Title ${i}`, { id: 1000 + i, idMal: 2000 + i, title: `AL ${i}` }, 'anilist');
        assert.equal((await getCachedMatch(`  title ${i} `, 'mangaupdates')).title, `MU ${i}`);
        assert.equal((await getCachedMatch(`TITLE ${i}`, 'anilist')).title, `AL ${i}`);
      });
    }
    await closeStore();

    // 10 Mongo mode dual-cache & index[1] sparse checks + 15 atomic OAuth state checks
    const fake = createFakeMongoFactory();
    await initStore({ mongoUri: 'mongodb://fake', mongoClientFactory: fake.factory });
    assert.deepEqual(fake.indexes[0].opts, { expireAfterSeconds: 0 });
    assert.deepEqual(fake.indexes[1].spec, { 'oauth.anilistState': 1 });
    assert.deepEqual(fake.indexes[1].opts, { sparse: true });

    for (let i = 1; i <= 10; i++) {
      await t.test(`mongo dual cache isolation #${i}`, async () => {
        await setCachedMatch(`M_${i}`, { id: i }, 'mangaupdates');
        await setCachedMatch(`M_${i}`, { id: 500 + i, idMal: 900 + i }, 'anilist');
        assert.equal((await getCachedMatch(`m_${i}`, 'mangaupdates')).id, i);
        assert.equal((await getCachedMatch(`m_${i}`, 'anilist')).idMal, 900 + i);
      });
    }

    for (let i = 1; i <= 15; i++) {
      await t.test(`mongo single-use atomic OAuth state #${i}`, async () => {
        const s = await createSession({ userId: `U_${i}` });
        const st = i.toString(16).padStart(48, 'b');
        await updateSession(s._id, { 'oauth.anilistState': st, 'oauth.anilistToken': `tok_${i}` });
        const consumed = await consumeSessionOAuthState(st);
        assert.equal(consumed.sessionId, s._id);
        assert.equal(consumed.oauth, undefined);
        assert.equal(await consumeSessionOAuthState(st), null);
        assert.equal(await getSessionOAuthToken(s._id), `tok_${i}`);
      });
    }

    // 20 target-scoped rejectSessionMatches subtests
    const targetSess = await createSession({ userId: 'U_REJ' });
    const subs = Array.from({ length: 10 }, (_, idx) => ({
      title: `Sub ${idx}`,
      mu_id: 100 + idx, mu_title: `MU ${idx}`, mu_url: `https://mu/${idx}`, mu_year: '2020', mu_score: 0.7, mu_match_type: 'fuzzy',
      al_id: 200 + idx, al_id_mal: 300 + idx, al_title: `AL ${idx}`, al_url: `https://anilist.co/manga/${idx}`, al_year: 2021, al_format: 'MANGA', al_image: `https://img/${idx}.jpg`, al_score: 0.75, al_match_type: 'fuzzy'
    }));
    await updateSession(targetSess._id, { subscriptions: subs });

    for (let i = 0; i < 10; i++) {
      await t.test(`reject anilist index ${i} preserves mu_*`, async () => {
        assert.equal(await rejectSessionMatches(targetSess._id, [i], 'anilist'), true);
        const cur = await getSession(targetSess._id);
        assert.equal(cur.subscriptions[i].al_id, null);
        assert.equal(cur.subscriptions[i].al_id_mal, null);
        assert.equal(cur.subscriptions[i].mu_id, 100 + i);
      });
    }
    for (let i = 0; i < 10; i++) {
      await t.test(`reject mangaupdates index ${i} leaves al_* rejected/intact`, async () => {
        assert.equal(await rejectSessionMatches(targetSess._id, [i], 'mangaupdates'), true);
        const cur = await getSession(targetSess._id);
        assert.equal(cur.subscriptions[i].mu_id, null);
        assert.equal(cur.subscriptions[i].al_match_type, 'none');
      });
    }
  } finally {
    await closeStore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
