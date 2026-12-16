import 'dotenv/config';
import express from 'express';
import { fileURLToPath, pathToFileURL } from 'url';
import { dirname, join } from 'path';
import * as defaultStore from './utils/store.js';
import { createScrapeQueue, createProgressThrottler } from './queue.js';
import { normalizeProfileUrl } from './utils/scraper.js';
import { enrichWithMangaUpdates } from './utils/enricher.js';
import { exportToMUTxt, exportToPlainTxt } from './exporters/mangaupdates.js';
import { getCooldownRemainingMs } from './utils/http.js';
import { AppError, ValidationError } from './utils/errors.js';
import { createRateLimiter, stopRateLimiterTimers } from './middleware/rateLimit.js';
import log, { banner } from './utils/logger.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Validate whether a value is a UUID v4 string.
 */
export function isValidUuid(id) {
  return typeof id === 'string' && UUID_V4_RE.test(id);
}

/**
 * Apply baseline HTTP security headers to all responses.
 */
export function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
}

function checkUpstreamCooldown(res, getCooldownMsFn, upstream, label) {
  const cooldownMs = getCooldownMsFn(upstream);
  if (cooldownMs <= 0) return false;
  const retryAfterSeconds = Math.max(1, Math.ceil(cooldownMs / 1000));
  res.setHeader('Retry-After', String(retryAfterSeconds));
  res.status(429).json({
    error: `${label} is rate-limiting requests. Please try again in ${retryAfterSeconds}s.`,
    code: 'rate_limited',
    retryAfterSeconds
  });
  return true;
}

/**
 * Create and configure the Express application with injectable dependencies.
 */
export function createApp(deps = {}) {
  const {
    store = defaultStore,
    queue = createScrapeQueue({ store }),
    enrichFn = enrichWithMangaUpdates,
    normalizeUrlFn = normalizeProfileUrl,
    getCooldownMsFn = getCooldownRemainingMs,
    extractLimiter = createRateLimiter({ name: 'extract', windowMs: 600_000, maxRequests: 10 }),
    enrichLimiter = createRateLimiter({ name: 'enrich', windowMs: 600_000, maxRequests: 15 }),
    readLimiter = createRateLimiter({ name: 'read', windowMs: 60_000, maxRequests: 120 })
  } = deps;

  const app = express();
  app.set('trust proxy', 1);
  app.use(securityHeaders);
  app.use(express.json({ limit: '64kb' }));
  app.use(express.urlencoded({ extended: false, limit: '64kb' }));
  app.use(express.static(join(__dirname, '../public')));

  app.get('/health', async (req, res) => {
    try {
      const ok = await store.pingStore();
      return res.status(ok ? 200 : 503).json({ ok, store: store.getStoreMode() });
    } catch {
      return res.status(503).json({ ok: false, store: store.getStoreMode() });
    }
  });

  app.post('/api/extract', extractLimiter, async (req, res, next) => {
    try {
      if (checkUpstreamCooldown(res, getCooldownMsFn, 'weebcentral', 'WeebCentral')) {
        return;
      }

      const { userId } = normalizeUrlFn(req.body?.profileUrl);
      const session = await store.createSession({ userId });
      const accepted = queue.enqueue({ sessionId: session._id, userId });

      if (!accepted) {
        await store.updateSession(session._id, {
          status: 'error',
          error: 'Server is busy. Please try again in a moment.',
          errorCode: 'queue_full'
        });
        return res.status(503).json({
          error: 'Server is busy. Please try again in a moment.',
          code: 'queue_full'
        });
      }

      log.server(`Queued session ${session._id} for user ${userId}`);
      return res.status(202).json({ success: true, sessionId: session._id });
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/session/:sessionId', readLimiter, async (req, res, next) => {
    try {
      const { sessionId } = req.params;
      if (!isValidUuid(sessionId)) {
        throw new ValidationError('Invalid session ID format.');
      }

      const summary = req.query.summary === '1' || req.query.summary === 'true';
      const session = await store.getSession(sessionId, { summary });
      if (!session) {
        return res.status(404).json({ error: 'Session not found or expired.', code: 'session_not_found' });
      }
      return res.json(session);
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/enrich', enrichLimiter, async (req, res, next) => {
    try {
      const { sessionId, target } = req.body || {};
      if (!isValidUuid(sessionId)) {
        throw new ValidationError('Invalid session ID format.');
      }
      if (target !== 'mangaupdates') {
        throw new ValidationError('Invalid target. Only MangaUpdates is supported.');
      }

      const session = await store.getSession(sessionId);
      if (!session) {
        return res.status(404).json({ error: 'Session not found or expired.', code: 'session_not_found' });
      }

      if (['queued', 'scraping', 'error'].includes(session.status)) {
        return res.status(409).json({
          error: 'Extraction must complete before verifying titles.',
          code: 'scrape_not_ready'
        });
      }

      const currentMu = session.enrichment?.mangaupdates;
      if (currentMu && (currentMu.status === 'enriching' || currentMu.status === 'complete')) {
        return res.json({ success: true, status: currentMu });
      }

      if (checkUpstreamCooldown(res, getCooldownMsFn, 'mangaupdates', 'MangaUpdates')) {
        return;
      }

      await store.updateSession(sessionId, {
        status: 'enriching',
        'enrichment.mangaupdates': {
          status: 'enriching',
          current: 0,
          total: session.subscriptions.length,
          error: null
        }
      });

      const throttler = createProgressThrottler(
        (current, total) =>
          store.updateSession(sessionId, {
            'enrichment.mangaupdates.current': current,
            'enrichment.mangaupdates.total': total
          }),
        1_000
      );

      Promise.resolve()
        .then(() => enrichFn(session.subscriptions, (current, total) => throttler.update(current, total), { store }))
        .then(async (enrichedSubs) => {
          await throttler.flush();
          await store.updateSession(sessionId, {
            status: 'complete',
            subscriptions: enrichedSubs,
            'enrichment.mangaupdates': {
              status: 'complete',
              current: enrichedSubs.length,
              total: enrichedSubs.length,
              error: null
            }
          });
        })
        .catch(async (err) => {
          await throttler.flush();
          log.error(`Enrichment failed for ${sessionId}: ${err.message}`);
          await store
            .updateSession(sessionId, {
              status: 'ready',
              'enrichment.mangaupdates': {
                status: 'error',
                current: 0,
                total: session.subscriptions.length,
                error: err.message
              }
            })
            .catch((updateErr) => {
              log.error(`Failed to record enrichment error for ${sessionId}: ${updateErr.message}`);
            });
        });

      return res.status(202).json({ success: true, status: 'started' });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/update', async (req, res, next) => {
    try {
      const { sessionId, rejectedIndices } = req.body || {};
      if (!isValidUuid(sessionId)) {
        throw new ValidationError('Invalid session ID format.');
      }

      const session = await store.getSession(sessionId, { summary: true });
      if (!session) {
        return res.status(404).json({ error: 'Session not found or expired.', code: 'session_not_found' });
      }
      if (['queued', 'scraping', 'enriching'].includes(session.status)) {
        return res.status(409).json({
          error: 'Cannot update matches while processing is in progress.',
          code: 'operation_in_progress'
        });
      }

      await store.rejectSessionMatches(sessionId, rejectedIndices);
      return res.json({ success: true });
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/download/:sessionId/:format', readLimiter, async (req, res, next) => {
    try {
      const { sessionId, format } = req.params;
      if (!isValidUuid(sessionId)) {
        throw new ValidationError('Invalid session ID format.');
      }
      if (format !== 'muTxt' && format !== 'plainTxt') {
        throw new ValidationError('Invalid export format.');
      }

      const session = await store.getSession(sessionId);
      if (!session) {
        return res.status(404).send('Session expired or not found. Please extract again.');
      }

      const safeUserId = String(session.userId || 'user').replace(/[^A-Za-z0-9_-]/g, '') || 'user';
      const date = new Date().toISOString().split('T')[0];
      const baseFilename = `weebcentral_${safeUserId}_${date}`;

      const content =
        format === 'muTxt' ? exportToMUTxt(session.subscriptions) : exportToPlainTxt(session.subscriptions);
      const filename = format === 'muTxt' ? `${baseFilename}_mu_links.txt` : `${baseFilename}_list.txt`;

      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      return res.send(content);
    } catch (err) {
      return next(err);
    }
  });

  app.get('/', (req, res) => {
    res.sendFile(join(__dirname, '../public/index.html'));
  });

  app.use((err, req, res, next) => {
    if (err.type === 'entity.too.large') {
      return res.status(413).json({ error: 'Request payload too large.', code: 'payload_too_large' });
    }
    if (err.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400)) {
      return res.status(400).json({ error: 'Invalid JSON payload.', code: 'validation_error' });
    }
    if (err instanceof AppError) {
      if (err.retryAfterSeconds) {
        res.setHeader('Retry-After', String(err.retryAfterSeconds));
      }
      return res.status(err.httpStatus).json({
        error: err.message,
        code: err.code,
        retryAfterSeconds: err.retryAfterSeconds
      });
    }
    log.error(`Unhandled server error: ${err.message}`);
    return res.status(500).json({ error: 'Internal server error.', code: 'internal_error' });
  });

  return app;
}

/**
 * Initialize the store, create the Express app, and start listening on `PORT`.
 */
export async function startServer() {
  const PORT = process.env.PORT || 6767;
  await defaultStore.initStore();
  const queue = createScrapeQueue({ store: defaultStore });
  const app = createApp({ store: defaultStore, queue });

  const server = app.listen(PORT, () => {
    banner('WEEBCENTRAL SUBSCRIPTION EXTRACTOR', `Server running at http://localhost:${PORT}`);
  });

  const shutdown = async () => {
    stopRateLimiterTimers();
    await new Promise((resolve) => server.close(resolve));
    await defaultStore.closeStore();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startServer().catch((err) => {
    log.error(`Failed to start server: ${err.message}`);
    process.exit(1);
  });
}

export default createApp;
