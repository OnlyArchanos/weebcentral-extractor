import 'dotenv/config';
import express from 'express';
import { fileURLToPath, pathToFileURL } from 'url';
import { dirname, join } from 'path';
import * as defaultStore from './utils/store.js';
import { createScrapeQueue, createProgressThrottler } from './queue.js';
import { normalizeProfileUrl } from './utils/scraper.js';
import { enrichWithMangaUpdates } from './utils/enricher.js';
import { enrichWithAniList } from './utils/anilistEnricher.js';
import {
  isAniListOAuthConfigured,
  generateOAuthState,
  buildAuthorizeUrl,
  exchangeCodeForToken
} from './utils/anilistOAuth.js';
import { importToAniList } from './utils/anilistImporter.js';
import { exportToMUTxt, exportToPlainTxt, exportToMalXml } from './exporters/mangaupdates.js';
import { getCooldownRemainingMs } from './utils/http.js';
import { AppError, ValidationError } from './utils/errors.js';
import { createRateLimiter, stopRateLimiterTimers } from './middleware/rateLimit.js';
import log, { banner } from './utils/logger.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const OAUTH_STATE_RE = /^[0-9a-f]{48}$/i;

/** Validate whether a value is a UUID v4 string. */
export function isValidUuid(id) {
  return typeof id === 'string' && UUID_V4_RE.test(id);
}

/** Apply baseline HTTP security headers to all responses. */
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

/** Create and configure the Express application with injectable dependencies. */
export function createApp(deps = {}) {
  const {
    store = defaultStore,
    queue = createScrapeQueue({ store }),
    enrichFn = enrichWithMangaUpdates,
    anilistEnrichFn = enrichWithAniList,
    anilistOAuth = {
      isConfigured: isAniListOAuthConfigured,
      generateState: generateOAuthState,
      buildAuthorizeUrl,
      exchangeCodeForToken
    },
    anilistImportFn = importToAniList,
    normalizeUrlFn = normalizeProfileUrl,
    getCooldownMsFn = getCooldownRemainingMs,
    extractLimiter = createRateLimiter({ name: 'extract', windowMs: 600_000, maxRequests: 10 }),
    enrichLimiter = createRateLimiter({ name: 'enrich', windowMs: 600_000, maxRequests: 15 }),
    readLimiter = createRateLimiter({ name: 'read', windowMs: 60_000, maxRequests: 120 }),
    authLimiter = createRateLimiter({ name: 'auth', windowMs: 600_000, maxRequests: 15 }),
    authCallbackLimiter = createRateLimiter({ name: 'auth-cb', windowMs: 600_000, maxRequests: 30 }),
    importLimiter = createRateLimiter({ name: 'import', windowMs: 600_000, maxRequests: 10 })
  } = deps;

  const activeOperations = new Set();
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

  app.get('/api/config', (req, res) => {
    return res.json({ anilistOAuthEnabled: Boolean(anilistOAuth.isConfigured()) });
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
    let lockKey = null;
    try {
      const { sessionId, target } = req.body || {};
      if (!isValidUuid(sessionId)) {
        throw new ValidationError('Invalid session ID format.');
      }
      if (target !== 'mangaupdates' && target !== 'anilist') {
        throw new ValidationError('Invalid target. Must be mangaupdates or anilist.');
      }

      if (activeOperations.has(sessionId)) {
        return res.status(409).json({
          error: 'Another operation is already starting for this session.',
          code: 'operation_in_progress'
        });
      }
      lockKey = sessionId;
      activeOperations.add(lockKey);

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

      const otherTarget = target === 'mangaupdates' ? 'anilist' : 'mangaupdates';
      if (session.enrichment?.[otherTarget]?.status === 'enriching') {
        return res.status(409).json({
          error: 'Another verification job is already in progress.',
          code: 'enrichment_in_progress'
        });
      }
      if (session.import?.anilist?.status === 'importing') {
        return res.status(409).json({
          error: 'Cannot verify titles while AniList import is in progress.',
          code: 'import_in_progress'
        });
      }

      const currentTarget = session.enrichment?.[target];
      if (currentTarget && (currentTarget.status === 'enriching' || currentTarget.status === 'complete')) {
        return res.json({ success: true, status: currentTarget });
      }

      const label = target === 'anilist' ? 'AniList' : 'MangaUpdates';
      if (checkUpstreamCooldown(res, getCooldownMsFn, target, label)) {
        return;
      }

      await store.updateSession(sessionId, {
        status: 'enriching',
        [`enrichment.${target}`]: {
          status: 'enriching',
          current: 0,
          total: session.subscriptions.length,
          error: null
        }
      });

      const throttler = createProgressThrottler(
        (current, total) =>
          store.updateSession(sessionId, {
            [`enrichment.${target}.current`]: current,
            [`enrichment.${target}.total`]: total
          }),
        1_000
      );

      const runner = target === 'anilist' ? anilistEnrichFn : enrichFn;
      const otherAlreadyComplete = session.enrichment?.[otherTarget]?.status === 'complete';

      Promise.resolve()
        .then(() => runner(session.subscriptions, (current, total) => throttler.update(current, total), { store }))
        .then(async (enrichedSubs) => {
          await throttler.flush();
          await store.updateSession(sessionId, {
            status: 'complete',
            subscriptions: enrichedSubs,
            [`enrichment.${target}`]: {
              status: 'complete',
              current: enrichedSubs.length,
              total: enrichedSubs.length,
              error: null
            }
          });
        })
        .catch(async (err) => {
          await throttler.flush();
          log.error(`${label} enrichment failed for ${sessionId}: ${err.message}`);
          await store
            .updateSession(sessionId, {
              status: otherAlreadyComplete ? 'complete' : 'ready',
              [`enrichment.${target}`]: {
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
    } finally {
      if (lockKey) activeOperations.delete(lockKey);
    }
  });

  app.post('/api/update', async (req, res, next) => {
    try {
      const { sessionId, rejectedIndices, target = 'mangaupdates' } = req.body || {};
      if (!isValidUuid(sessionId)) {
        throw new ValidationError('Invalid session ID format.');
      }
      if (target !== 'mangaupdates' && target !== 'anilist') {
        throw new ValidationError('Invalid target. Must be mangaupdates or anilist.');
      }

      const session = await store.getSession(sessionId, { summary: true });
      if (!session) {
        return res.status(404).json({ error: 'Session not found or expired.', code: 'session_not_found' });
      }
      if (
        activeOperations.has(sessionId) ||
        ['queued', 'scraping', 'enriching'].includes(session.status) ||
        session.import?.anilist?.status === 'importing'
      ) {
        return res.status(409).json({
          error: 'Cannot update matches while processing is in progress.',
          code: 'operation_in_progress'
        });
      }

      await store.rejectSessionMatches(sessionId, rejectedIndices, target);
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
      if (format !== 'muTxt' && format !== 'plainTxt' && format !== 'malXml') {
        throw new ValidationError('Invalid export format.');
      }

      const session = await store.getSession(sessionId);
      if (!session) {
        return res.status(404).send('Session expired or not found. Please extract again.');
      }

      const safeUserId = String(session.userId || 'user').replace(/[^A-Za-z0-9_-]/g, '') || 'user';
      const date = new Date().toISOString().split('T')[0];
      const baseFilename = `weebcentral_${safeUserId}_${date}`;

      if (format === 'malXml') {
        const xml = exportToMalXml(session.subscriptions);
        res.setHeader('Content-Disposition', `attachment; filename="${baseFilename}_mal.xml"`);
        res.setHeader('Content-Type', 'application/xml; charset=utf-8');
        return res.send(xml);
      }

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

  app.get('/api/auth/anilist/login', authLimiter, async (req, res, next) => {
    try {
      if (!anilistOAuth.isConfigured()) {
        return res.status(503).json({
          error: 'AniList direct import is not configured on this server.',
          code: 'oauth_not_configured'
        });
      }

      const { sessionId } = req.query;
      if (!isValidUuid(sessionId)) {
        throw new ValidationError('Invalid session ID format.');
      }

      const session = await store.getSession(sessionId, { summary: true });
      if (!session) {
        return res.status(404).json({ error: 'Session not found or expired.', code: 'session_not_found' });
      }
      if (session.enrichment?.anilist?.status !== 'complete') {
        return res.status(409).json({
          error: 'Verify titles with AniList before connecting your account.',
          code: 'anilist_not_verified'
        });
      }
      if (session.import?.anilist?.status === 'importing') {
        return res.status(409).json({
          error: 'AniList import is already in progress.',
          code: 'import_in_progress'
        });
      }

      const oauthState = anilistOAuth.generateState();
      await store.updateSession(sessionId, { 'oauth.anilistState': oauthState });
      return res.redirect(302, anilistOAuth.buildAuthorizeUrl(oauthState));
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/auth/anilist/callback', authCallbackLimiter, async (req, res) => {
    if (!anilistOAuth.isConfigured()) {
      return res.redirect(302, '/?anilist=error');
    }

    const { code, state, error: oauthErr } = req.query;
    if (typeof state !== 'string' || !OAUTH_STATE_RE.test(state)) {
      return res.redirect(302, '/?anilist=expired');
    }

    let session;
    try {
      session = await store.consumeSessionOAuthState(state);
    } catch (err) {
      log.error(`AniList OAuth state lookup failed: ${err.message}`);
      return res.redirect(302, '/?anilist=error');
    }
    if (!session) {
      return res.redirect(302, '/?anilist=expired');
    }

    const backTo = (status) => `/?sessionId=${encodeURIComponent(session.sessionId)}&anilist=${status}`;

    if (oauthErr) {
      return res.redirect(302, backTo(oauthErr === 'access_denied' ? 'denied' : 'error'));
    }
    if (typeof code !== 'string' || !code.trim()) {
      return res.redirect(302, backTo('error'));
    }

    try {
      const { accessToken } = await anilistOAuth.exchangeCodeForToken(code);
      await store.updateSession(session.sessionId, { 'oauth.anilistToken': accessToken });
      return res.redirect(302, backTo('connected'));
    } catch (err) {
      log.error(`AniList OAuth callback error for session ${session.sessionId}: ${err.message}`);
      return res.redirect(302, backTo('error'));
    }
  });

  app.post('/api/import/anilist', importLimiter, async (req, res, next) => {
    let lockKey = null;
    try {
      const { sessionId } = req.body || {};
      if (!isValidUuid(sessionId)) {
        throw new ValidationError('Invalid session ID format.');
      }

      if (activeOperations.has(sessionId)) {
        return res.status(409).json({
          error: 'Another operation is already starting for this session.',
          code: 'operation_in_progress'
        });
      }
      lockKey = sessionId;
      activeOperations.add(lockKey);

      const session = await store.getSession(sessionId);
      if (!session) {
        return res.status(404).json({ error: 'Session not found or expired.', code: 'session_not_found' });
      }
      if (session.enrichment?.anilist?.status !== 'complete') {
        return res.status(409).json({
          error: 'Verify titles with AniList before importing.',
          code: 'anilist_not_verified'
        });
      }
      if (session.status === 'enriching') {
        return res.status(409).json({
          error: 'Cannot import while enrichment is in progress.',
          code: 'operation_in_progress'
        });
      }

      const currentImport = session.import?.anilist;
      if (currentImport?.status === 'importing') {
        return res.json({ success: true, status: currentImport });
      }

      if (checkUpstreamCooldown(res, getCooldownMsFn, 'anilist', 'AniList')) {
        return;
      }

      const accessToken = await store.getSessionOAuthToken(sessionId);
      if (!accessToken) {
        return res.status(401).json({
          error: 'AniList authorization is missing or expired. Please connect again.',
          code: 'oauth_required'
        });
      }

      const seenAlIds = new Set();
      for (const sub of session.subscriptions || []) {
        if (Number.isInteger(sub?.al_id) && sub.al_id > 0) seenAlIds.add(sub.al_id);
      }
      const total = seenAlIds.size;

      await store.updateSession(sessionId, {
        'import.anilist': {
          status: 'importing',
          current: 0,
          total,
          added: 0,
          skipped: 0,
          failed: 0,
          error: null
        }
      });

      const throttler = createProgressThrottler(
        (p) =>
          store.updateSession(sessionId, {
            'import.anilist.current': p.current,
            'import.anilist.total': p.total,
            'import.anilist.added': p.added,
            'import.anilist.skipped': p.skipped,
            'import.anilist.failed': p.failed
          }),
        1_000
      );

      Promise.resolve()
        .then(() => anilistImportFn(session.subscriptions, accessToken, (p) => throttler.update(p)))
        .then(async (result) => {
          await throttler.flush();
          await store.updateSession(sessionId, {
            'import.anilist': {
              status: 'complete',
              current: result.total,
              total: result.total,
              added: result.added,
              skipped: result.skipped,
              failed: result.failed,
              error: null
            }
          });
        })
        .catch(async (err) => {
          await throttler.flush();
          const p = err.progress || {};
          log.error(`AniList import failed for ${sessionId}: ${err.message}`);
          await store
            .updateSession(sessionId, {
              'import.anilist': {
                status: 'error',
                current: p.current ?? 0,
                total: p.total ?? total,
                added: p.added ?? 0,
                skipped: p.skipped ?? 0,
                failed: p.failed ?? 0,
                error: err.message
              }
            })
            .catch((updateErr) => {
              log.error(`Failed to record import error for ${sessionId}: ${updateErr.message}`);
            });
        })
        .finally(async () => {
          await store.updateSession(sessionId, { 'oauth.anilistToken': null }).catch(() => {});
        });

      return res.status(202).json({ success: true, status: 'started' });
    } catch (err) {
      return next(err);
    } finally {
      if (lockKey) activeOperations.delete(lockKey);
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

/** Initialize the store, create the Express app, and start listening on `PORT`. */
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
