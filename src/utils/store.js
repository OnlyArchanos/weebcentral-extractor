import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { MongoClient } from 'mongodb';
import log from './logger.js';
import { ValidationError } from './errors.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_MU_CACHE_FILE = path.join(__dirname, '../../cache_mangaupdates.json');
const DEFAULT_AL_CACHE_FILE = path.join(__dirname, '../../cache_anilist.json');

export const SESSION_TTL_MS = 3_600_000;
const MEMORY_SWEEP_MS = 600_000;
const CACHE_DEBOUNCE_MS = 2_000;
const VALID_TARGETS = new Set(['mangaupdates', 'anilist']);

let mode = 'memory';
let dbClient = null;
let db = null;
let muCacheCol = null;
let alCacheCol = null;
let sessionsCol = null;

let memorySessions = new Map();
let sweepTimer = null;
let muBackend = null;
let alBackend = null;

/** Normalize a manga title key for cache lookup and storage. */
export function normalizeCacheKey(key) {
  return String(key).toLowerCase().trim();
}

function validateTarget(target = 'mangaupdates') {
  if (!VALID_TARGETS.has(target)) {
    throw new ValidationError(`Invalid cache/enrichment target: ${target}`);
  }
  return target;
}

function createFileCacheBackend(filePath, label) {
  let map = new Map();
  let dirty = false;
  let version = 0;
  let flushTimer = null;
  let writeChain = Promise.resolve();

  const flushAsync = () => {
    if (!dirty) return writeChain;
    const targetVersion = version;
    const payload = JSON.stringify(Object.fromEntries(map), null, 2);
    const tmpPath = `${filePath}.${process.pid}.${label}.tmp`;
    writeChain = writeChain
      .then(async () => {
        await fs.promises.writeFile(tmpPath, payload, 'utf8');
        await fs.promises.rename(tmpPath, filePath);
        if (version === targetVersion) {
          dirty = false;
        }
      })
      .catch((err) => {
        log.error(`Failed to flush local ${label} cache: ${err.message}`);
      });
    return writeChain;
  };

  const flushSync = () => {
    if (!dirty) return;
    try {
      const payload = JSON.stringify(Object.fromEntries(map), null, 2);
      const tmpPath = `${filePath}.${process.pid}.${label}.tmp`;
      fs.writeFileSync(tmpPath, payload, 'utf8');
      fs.renameSync(tmpPath, filePath);
      dirty = false;
    } catch (err) {
      log.error(`Failed synchronous ${label} cache flush: ${err.message}`);
    }
  };

  const scheduleFlush = () => {
    dirty = true;
    if (flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flushAsync();
    }, CACHE_DEBOUNCE_MS);
    flushTimer.unref();
  };

  return {
    loadSync() {
      map = new Map();
      dirty = false;
      version = 0;
      try {
        if (fs.existsSync(filePath)) {
          const raw = fs.readFileSync(filePath, 'utf8');
          map = new Map(Object.entries(JSON.parse(raw)));
          log.cache(`Loaded ${map.size} cached ${label} titles from disk`);
        }
      } catch (err) {
        log.error(`Failed to read local ${label} cache file: ${err.message}`);
      }
    },
    get(k) {
      return map.get(k) || null;
    },
    set(k, v) {
      map.set(k, v);
      version++;
      scheduleFlush();
    },
    flushAsync,
    async close(shouldFlushSync) {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      await writeChain;
      if (shouldFlushSync) {
        flushSync();
      }
    }
  };
}

function applyDotPatch(target, patch) {
  for (const [key, val] of Object.entries(patch)) {
    if (!key.includes('.')) {
      target[key] = val;
      continue;
    }
    const parts = key.split('.');
    let cursor = target;
    for (let i = 0; i < parts.length - 1; i++) {
      if (!cursor[parts[i]] || typeof cursor[parts[i]] !== 'object') {
        cursor[parts[i]] = {};
      }
      cursor = cursor[parts[i]];
    }
    cursor[parts[parts.length - 1]] = val;
  }
}

function formatSessionResponse(doc, summary) {
  const base = {
    sessionId: doc._id,
    userId: doc.userId,
    status: doc.status,
    scrape: doc.scrape,
    enrichment: {
      mangaupdates: doc.enrichment?.mangaupdates || { status: 'idle', current: 0, total: 0, error: null },
      anilist: doc.enrichment?.anilist || { status: 'idle', current: 0, total: 0, error: null }
    },
    import: {
      anilist: doc.import?.anilist || {
        status: 'idle',
        current: 0,
        total: 0,
        added: 0,
        skipped: 0,
        failed: 0,
        error: null
      }
    },
    anilistConnected: Boolean(doc.oauth?.anilistToken),
    error: doc.error,
    errorCode: doc.errorCode,
    retryAfterSeconds: doc.retryAfterSeconds,
    count: Array.isArray(doc.subscriptions) ? doc.subscriptions.length : 0
  };
  return summary ? base : { ...base, subscriptions: doc.subscriptions };
}

/** Flush dirty local cache file(s) to disk asynchronously. */
export async function flushCacheToDisk(target) {
  if (target === 'mangaupdates') {
    if (muBackend) await muBackend.flushAsync();
    return;
  }
  if (target === 'anilist') {
    if (alBackend) await alBackend.flushAsync();
    return;
  }
  if (target !== undefined && target !== 'all') {
    validateTarget(target);
  }
  await Promise.all([
    muBackend ? muBackend.flushAsync() : Promise.resolve(),
    alBackend ? alBackend.flushAsync() : Promise.resolve()
  ]);
}

/** Remove expired in-memory sessions as of `nowMs` and return the count removed. */
export function sweepExpiredMemorySessions(nowMs = Date.now()) {
  let removed = 0;
  for (const [id, doc] of memorySessions.entries()) {
    if (doc.expiresAt.getTime() <= nowMs) {
      memorySessions.delete(id);
      removed++;
    }
  }
  return removed;
}

/**
 * Initialize the store in MongoDB mode when `mongoUri` connects, or fall back to memory/JSON mode.
 */
export async function initStore({
  mongoUri = process.env.MONGODB_URI,
  cacheFilePath = DEFAULT_MU_CACHE_FILE,
  anilistCacheFilePath,
  mongoClientFactory = (uri) => new MongoClient(uri)
} = {}) {
  await closeStore();

  const resolvedAlCachePath =
    anilistCacheFilePath ??
    (cacheFilePath === DEFAULT_MU_CACHE_FILE
      ? DEFAULT_AL_CACHE_FILE
      : path.join(path.dirname(cacheFilePath), 'cache_anilist.json'));

  muBackend = createFileCacheBackend(cacheFilePath, 'mu');
  alBackend = createFileCacheBackend(resolvedAlCachePath, 'al');
  memorySessions = new Map();

  if (mongoUri) {
    try {
      log.cache('Connecting to MongoDB store...');
      dbClient = mongoClientFactory(mongoUri);
      await dbClient.connect();
      db = dbClient.db();
      muCacheCol = db.collection('mu_cache');
      alCacheCol = db.collection('al_cache');
      sessionsCol = db.collection('sessions');
      await sessionsCol.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
      await sessionsCol.createIndex({ 'oauth.anilistState': 1 }, { sparse: true });
      mode = 'mongo';
      log.ok('Connected to MongoDB store');
      return mode;
    } catch (err) {
      log.warn(`MongoDB unavailable, falling back to memory/file store: ${err.message}`);
      if (dbClient) {
        await dbClient.close().catch(() => {});
        dbClient = null;
      }
      db = null;
      muCacheCol = null;
      alCacheCol = null;
      sessionsCol = null;
    }
  }

  mode = 'memory';
  muBackend.loadSync();
  alBackend.loadSync();

  sweepTimer = setInterval(() => sweepExpiredMemorySessions(), MEMORY_SWEEP_MS);
  sweepTimer.unref();
  return mode;
}

/** Clear active timers, flush pending local cache writes, and close any MongoDB client. */
export async function closeStore() {
  if (sweepTimer) {
    clearInterval(sweepTimer);
    sweepTimer = null;
  }
  const flushSyncFlag = mode === 'memory';
  if (muBackend) await muBackend.close(flushSyncFlag);
  if (alBackend) await alBackend.close(flushSyncFlag);

  if (dbClient) {
    await dbClient.close().catch(() => {});
    dbClient = null;
    db = null;
    muCacheCol = null;
    alCacheCol = null;
    sessionsCol = null;
  }
}

/** Return the active store mode ('mongo' or 'memory'). */
export function getStoreMode() {
  return mode;
}

/** Check store connectivity (always true in memory mode; pings MongoDB in mongo mode). */
export async function pingStore() {
  if (mode === 'memory') return true;
  if (!db) return false;
  try {
    await db.command({ ping: 1 });
    return true;
  } catch {
    return false;
  }
}

/** Retrieve a cached match for the given title key and target, or null if missing. */
export async function getCachedMatch(key, target = 'mangaupdates') {
  const validTarget = validateTarget(target);
  const k = normalizeCacheKey(key);
  if (mode === 'mongo') {
    const col = validTarget === 'anilist' ? alCacheCol : muCacheCol;
    if (col) {
      const doc = await col.findOne({ _id: k });
      return doc ? doc.value : null;
    }
  }
  const backend = validTarget === 'anilist' ? alBackend : muBackend;
  return backend ? backend.get(k) : null;
}

/** Persist a match for the given title key and target in the active store. */
export async function setCachedMatch(key, value, target = 'mangaupdates') {
  const validTarget = validateTarget(target);
  const k = normalizeCacheKey(key);
  if (mode === 'mongo') {
    const col = validTarget === 'anilist' ? alCacheCol : muCacheCol;
    if (col) {
      await col.updateOne(
        { _id: k },
        { $set: { value, updatedAt: new Date() } },
        { upsert: true }
      );
      return;
    }
  }
  const backend = validTarget === 'anilist' ? alBackend : muBackend;
  if (backend) backend.set(k, value);
}

/** Create a new queued extraction session with a 1-hour sliding TTL. */
export async function createSession({ userId }) {
  const now = new Date();
  const doc = {
    _id: crypto.randomUUID(),
    userId,
    status: 'queued',
    scrape: { current: 0, total: null },
    enrichment: {
      mangaupdates: { status: 'idle', current: 0, total: 0, error: null },
      anilist: { status: 'idle', current: 0, total: 0, error: null }
    },
    import: {
      anilist: { status: 'idle', current: 0, total: 0, added: 0, skipped: 0, failed: 0, error: null }
    },
    oauth: {
      anilistState: null,
      anilistToken: null
    },
    subscriptions: [],
    error: null,
    errorCode: null,
    retryAfterSeconds: null,
    createdAt: now,
    expiresAt: new Date(now.getTime() + SESSION_TTL_MS)
  };

  if (mode === 'mongo' && sessionsCol) {
    await sessionsCol.insertOne(doc);
  } else {
    memorySessions.set(doc._id, doc);
  }
  return doc;
}

/** Fetch an active session by ID, extending its sliding TTL, or null if missing/expired. */
export async function getSession(sessionId, { summary = false } = {}) {
  const nowMs = Date.now();
  const nextExpiry = new Date(nowMs + SESSION_TTL_MS);

  if (mode === 'mongo' && sessionsCol) {
    const doc = await sessionsCol.findOneAndUpdate(
      { _id: sessionId, expiresAt: { $gt: new Date(nowMs) } },
      { $set: { expiresAt: nextExpiry } },
      { returnDocument: 'after' }
    );
    return doc ? formatSessionResponse(doc, summary) : null;
  }

  const doc = memorySessions.get(sessionId);
  if (!doc) return null;
  if (doc.expiresAt.getTime() <= nowMs) {
    memorySessions.delete(sessionId);
    return null;
  }
  doc.expiresAt = nextExpiry;
  return formatSessionResponse(doc, summary);
}

/** Apply a partial patch (supporting dot-notation keys) to a session and extend its TTL. */
export async function updateSession(sessionId, patch) {
  const nowMs = Date.now();
  const nextExpiry = new Date(nowMs + SESSION_TTL_MS);
  const fullPatch = { ...patch, expiresAt: nextExpiry };

  if (mode === 'mongo' && sessionsCol) {
    const doc = await sessionsCol.findOneAndUpdate(
      { _id: sessionId, expiresAt: { $gt: new Date(nowMs) } },
      { $set: fullPatch },
      { returnDocument: 'after' }
    );
    return doc ? formatSessionResponse(doc, false) : null;
  }

  const doc = memorySessions.get(sessionId);
  if (!doc) return null;
  if (doc.expiresAt.getTime() <= nowMs) {
    memorySessions.delete(sessionId);
    return null;
  }
  applyDotPatch(doc, fullPatch);
  return formatSessionResponse(doc, false);
}

/** Atomically locate and consume a single-use OAuth CSRF state from an active session. */
export async function consumeSessionOAuthState(state) {
  if (typeof state !== 'string' || !state) return null;
  const nowMs = Date.now();
  const nextExpiry = new Date(nowMs + SESSION_TTL_MS);

  if (mode === 'mongo' && sessionsCol) {
    const doc = await sessionsCol.findOneAndUpdate(
      { 'oauth.anilistState': state, expiresAt: { $gt: new Date(nowMs) } },
      { $set: { 'oauth.anilistState': null, expiresAt: nextExpiry } },
      { returnDocument: 'after' }
    );
    return doc ? formatSessionResponse(doc, true) : null;
  }

  for (const [id, doc] of memorySessions.entries()) {
    if (doc.expiresAt.getTime() <= nowMs) {
      memorySessions.delete(id);
      continue;
    }
    if (doc.oauth?.anilistState === state) {
      doc.oauth.anilistState = null;
      doc.expiresAt = nextExpiry;
      return formatSessionResponse(doc, true);
    }
  }
  return null;
}

/** Return the server-only AniList OAuth access token for an active session, or null. */
export async function getSessionOAuthToken(sessionId) {
  const nowMs = Date.now();
  const nextExpiry = new Date(nowMs + SESSION_TTL_MS);

  if (mode === 'mongo' && sessionsCol) {
    const doc = await sessionsCol.findOneAndUpdate(
      { _id: sessionId, expiresAt: { $gt: new Date(nowMs) } },
      { $set: { expiresAt: nextExpiry } },
      { returnDocument: 'after' }
    );
    return doc?.oauth?.anilistToken || null;
  }

  const doc = memorySessions.get(sessionId);
  if (!doc) return null;
  if (doc.expiresAt.getTime() <= nowMs) {
    memorySessions.delete(sessionId);
    return null;
  }
  doc.expiresAt = nextExpiry;
  return doc.oauth?.anilistToken || null;
}

/**
 * Clear match fields at the given subscription indices for a session and target (`'mangaupdates'` or `'anilist'`).
 */
export async function rejectSessionMatches(sessionId, indices, target = 'mangaupdates') {
  const validTarget = validateTarget(target);
  if (!Array.isArray(indices)) {
    throw new ValidationError('rejectedIndices must be an array.');
  }

  const session = await getSession(sessionId);
  if (!session) return false;

  const unique = [...new Set(indices)];
  for (const idx of unique) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= session.subscriptions.length) {
      throw new ValidationError(`Invalid subscription index: ${idx}`);
    }
  }
  if (unique.length === 0) return true;

  const nextExpiry = new Date(Date.now() + SESSION_TTL_MS);

  if (mode === 'mongo' && sessionsCol) {
    const setFields = { expiresAt: nextExpiry };
    for (const idx of unique) {
      const sub = session.subscriptions[idx];
      if (validTarget === 'anilist') {
        setFields[`subscriptions.${idx}.al_id`] = null;
        setFields[`subscriptions.${idx}.al_id_mal`] = null;
        setFields[`subscriptions.${idx}.al_title`] = sub.title;
        setFields[`subscriptions.${idx}.al_url`] = null;
        setFields[`subscriptions.${idx}.al_year`] = null;
        setFields[`subscriptions.${idx}.al_format`] = null;
        setFields[`subscriptions.${idx}.al_image`] = null;
        setFields[`subscriptions.${idx}.al_score`] = 0;
        setFields[`subscriptions.${idx}.al_match_type`] = 'none';
      } else {
        setFields[`subscriptions.${idx}.mu_id`] = null;
        setFields[`subscriptions.${idx}.mu_title`] = sub.title;
        setFields[`subscriptions.${idx}.mu_url`] = null;
        setFields[`subscriptions.${idx}.mu_year`] = null;
        setFields[`subscriptions.${idx}.mu_score`] = 0;
        setFields[`subscriptions.${idx}.mu_match_type`] = 'none';
      }
    }
    await sessionsCol.updateOne({ _id: sessionId }, { $set: setFields });
    return true;
  }

  const doc = memorySessions.get(sessionId);
  if (!doc) return false;
  for (const idx of unique) {
    const sub = doc.subscriptions[idx];
    if (validTarget === 'anilist') {
      sub.al_id = null;
      sub.al_id_mal = null;
      sub.al_title = sub.title;
      sub.al_url = null;
      sub.al_year = null;
      sub.al_format = null;
      sub.al_image = null;
      sub.al_score = 0;
      sub.al_match_type = 'none';
    } else {
      sub.mu_id = null;
      sub.mu_title = sub.title;
      sub.mu_url = null;
      sub.mu_year = null;
      sub.mu_score = 0;
      sub.mu_match_type = 'none';
    }
  }
  doc.expiresAt = nextExpiry;
  return true;
}
