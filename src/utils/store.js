import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { MongoClient } from 'mongodb';
import log from './logger.js';
import { ValidationError } from './errors.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_CACHE_FILE = path.join(__dirname, '../../cache_mangaupdates.json');

export const SESSION_TTL_MS = 3_600_000;
const MEMORY_SWEEP_MS = 600_000;
const CACHE_DEBOUNCE_MS = 2_000;

let mode = 'memory';
let dbClient = null;
let db = null;
let cacheCol = null;
let sessionsCol = null;

let localCache = new Map();
let memorySessions = new Map();
let resolvedCachePath = DEFAULT_CACHE_FILE;
let cacheDirty = false;
let cacheVersion = 0;
let flushTimer = null;
let sweepTimer = null;
let writeChain = Promise.resolve();

/**
 * Normalize a manga title key for cache lookup and storage.
 */
export function normalizeCacheKey(key) {
  return String(key).toLowerCase().trim();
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
    enrichment: doc.enrichment,
    error: doc.error,
    errorCode: doc.errorCode,
    retryAfterSeconds: doc.retryAfterSeconds,
    count: Array.isArray(doc.subscriptions) ? doc.subscriptions.length : 0
  };
  return summary ? base : { ...base, subscriptions: doc.subscriptions };
}

function scheduleCacheFlush() {
  cacheDirty = true;
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flushCacheToDisk();
  }, CACHE_DEBOUNCE_MS);
  flushTimer.unref();
}

/**
 * Flush dirty local cache entries to disk asynchronously, clearing `cacheDirty` only if no newer writes occurred.
 */
export function flushCacheToDisk() {
  if (!cacheDirty) return writeChain;
  const targetVersion = cacheVersion;
  const payload = JSON.stringify(Object.fromEntries(localCache), null, 2);
  const tmpPath = `${resolvedCachePath}.${process.pid}.tmp`;
  writeChain = writeChain
    .then(async () => {
      await fs.promises.writeFile(tmpPath, payload, 'utf8');
      await fs.promises.rename(tmpPath, resolvedCachePath);
      if (cacheVersion === targetVersion) {
        cacheDirty = false;
      }
    })
    .catch((err) => {
      log.error(`Failed to flush local cache: ${err.message}`);
    });
  return writeChain;
}

function flushCacheSync() {
  if (!cacheDirty) return;
  try {
    const payload = JSON.stringify(Object.fromEntries(localCache), null, 2);
    const tmpPath = `${resolvedCachePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, payload, 'utf8');
    fs.renameSync(tmpPath, resolvedCachePath);
    cacheDirty = false;
  } catch (err) {
    log.error(`Failed synchronous cache flush: ${err.message}`);
  }
}

/**
 * Remove expired in-memory sessions as of `nowMs` and return the count removed.
 */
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
  cacheFilePath = DEFAULT_CACHE_FILE,
  mongoClientFactory = (uri) => new MongoClient(uri)
} = {}) {
  await closeStore();
  resolvedCachePath = cacheFilePath;
  localCache = new Map();
  memorySessions = new Map();
  cacheDirty = false;
  cacheVersion = 0;

  if (mongoUri) {
    try {
      log.cache('Connecting to MongoDB store...');
      dbClient = mongoClientFactory(mongoUri);
      await dbClient.connect();
      db = dbClient.db();
      cacheCol = db.collection('mu_cache');
      sessionsCol = db.collection('sessions');
      await sessionsCol.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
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
      cacheCol = null;
      sessionsCol = null;
    }
  }

  mode = 'memory';
  try {
    if (fs.existsSync(resolvedCachePath)) {
      const raw = fs.readFileSync(resolvedCachePath, 'utf8');
      localCache = new Map(Object.entries(JSON.parse(raw)));
      log.cache(`Loaded ${localCache.size} cached titles from disk`);
    }
  } catch (err) {
    log.error(`Failed to read local cache file: ${err.message}`);
  }

  sweepTimer = setInterval(() => sweepExpiredMemorySessions(), MEMORY_SWEEP_MS);
  sweepTimer.unref();
  return mode;
}

/**
 * Clear active timers, flush pending local cache writes, and close any MongoDB client.
 */
export async function closeStore() {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (sweepTimer) {
    clearInterval(sweepTimer);
    sweepTimer = null;
  }
  await writeChain;
  if (mode === 'memory') {
    flushCacheSync();
  }
  if (dbClient) {
    await dbClient.close().catch(() => {});
    dbClient = null;
    db = null;
    cacheCol = null;
    sessionsCol = null;
  }
}

/**
 * Return the active store mode ('mongo' or 'memory').
 */
export function getStoreMode() {
  return mode;
}

/**
 * Check store connectivity (always true in memory mode; pings MongoDB in mongo mode).
 */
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

/**
 * Retrieve a cached MangaUpdates match for the given title key, or null if missing.
 */
export async function getCachedMatch(key) {
  const k = normalizeCacheKey(key);
  if (mode === 'mongo' && cacheCol) {
    const doc = await cacheCol.findOne({ _id: k });
    return doc ? doc.value : null;
  }
  return localCache.get(k) || null;
}

/**
 * Persist a MangaUpdates match for the given title key in the active store.
 */
export async function setCachedMatch(key, value) {
  const k = normalizeCacheKey(key);
  if (mode === 'mongo' && cacheCol) {
    await cacheCol.updateOne(
      { _id: k },
      { $set: { value, updatedAt: new Date() } },
      { upsert: true }
    );
    return;
  }
  localCache.set(k, value);
  cacheVersion++;
  scheduleCacheFlush();
}

/**
 * Create a new queued extraction session with a 1-hour sliding TTL.
 */
export async function createSession({ userId }) {
  const now = new Date();
  const doc = {
    _id: crypto.randomUUID(),
    userId,
    status: 'queued',
    scrape: { current: 0, total: null },
    enrichment: {
      mangaupdates: { status: 'idle', current: 0, total: 0, error: null }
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

/**
 * Fetch an active session by ID, extending its sliding TTL, or null if missing/expired.
 */
export async function getSession(sessionId, { summary = false } = {}) {
  const nextExpiry = new Date(Date.now() + SESSION_TTL_MS);

  if (mode === 'mongo' && sessionsCol) {
    const doc = await sessionsCol.findOneAndUpdate(
      { _id: sessionId, expiresAt: { $gt: new Date() } },
      { $set: { expiresAt: nextExpiry } },
      { returnDocument: 'after' }
    );
    return doc ? formatSessionResponse(doc, summary) : null;
  }

  const doc = memorySessions.get(sessionId);
  if (!doc) return null;
  if (doc.expiresAt.getTime() <= Date.now()) {
    memorySessions.delete(sessionId);
    return null;
  }
  doc.expiresAt = nextExpiry;
  return formatSessionResponse(doc, summary);
}

/**
 * Apply a partial patch (supporting dot-notation keys) to a session and extend its TTL.
 */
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

/**
 * Clear MangaUpdates match fields at the given subscription indices for a session.
 */
export async function rejectSessionMatches(sessionId, indices) {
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
      setFields[`subscriptions.${idx}.mu_id`] = null;
      setFields[`subscriptions.${idx}.mu_title`] = sub.title;
      setFields[`subscriptions.${idx}.mu_url`] = null;
      setFields[`subscriptions.${idx}.mu_year`] = null;
      setFields[`subscriptions.${idx}.mu_score`] = 0;
      setFields[`subscriptions.${idx}.mu_match_type`] = 'none';
    }
    await sessionsCol.updateOne({ _id: sessionId }, { $set: setFields });
    return true;
  }

  const doc = memorySessions.get(sessionId);
  if (!doc) return false;
  for (const idx of unique) {
    const sub = doc.subscriptions[idx];
    sub.mu_id = null;
    sub.mu_title = sub.title;
    sub.mu_url = null;
    sub.mu_year = null;
    sub.mu_score = 0;
    sub.mu_match_type = 'none';
  }
  doc.expiresAt = nextExpiry;
  return true;
}
