import { scrapeSubscriptions } from './utils/scraper.js';
import log from './utils/logger.js';

/**
 * Coalesce frequent progress updates to at most one callback invocation per `intervalMs`.
 */
export function createProgressThrottler(callback, intervalMs = 1_000) {
  let lastEmit = 0;
  let timer = null;
  let buffered = null;
  let pendingWrite = Promise.resolve();

  const emit = (current, total) => {
    lastEmit = Date.now();
    buffered = null;
    pendingWrite = pendingWrite.then(() => callback(current, total)).catch(() => {});
    return pendingWrite;
  };

  return {
    update(current, total) {
      const elapsed = Date.now() - lastEmit;
      if (elapsed >= intervalMs) {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        return emit(current, total);
      }
      buffered = [current, total];
      if (!timer) {
        timer = setTimeout(() => {
          timer = null;
          if (buffered) {
            const [c, t] = buffered;
            emit(c, t);
          }
        }, intervalMs - elapsed);
        timer.unref();
      }
      return pendingWrite;
    },
    async flush() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (buffered) {
        const [c, t] = buffered;
        await emit(c, t);
      } else {
        await pendingWrite;
      }
    },
    async cancel() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      buffered = null;
      await pendingWrite;
    }
  };
}

/**
 * Create a bounded FIFO scrape queue with configurable concurrency and max pending depth.
 */
export function createScrapeQueue({
  store,
  scrapeFn = scrapeSubscriptions,
  concurrency = Math.min(5, Math.max(1, Number(process.env.SCRAPE_CONCURRENCY) || 2)),
  maxPending = Number(process.env.MAX_QUEUE_DEPTH) || 20
} = {}) {
  const pending = [];
  let activeCount = 0;

  const runTask = async (task) => {
    let throttler = null;
    try {
      log.queue(`Scraping session ${task.sessionId} (${task.userId})`);
      await store.updateSession(task.sessionId, { status: 'scraping' });

      throttler = createProgressThrottler(
        (current, total) => store.updateSession(task.sessionId, { scrape: { current, total } }),
        1_000
      );

      const subscriptions = await scrapeFn(task.userId, {
        onProgress: (current, total) => throttler.update(current, total)
      });

      await throttler.flush();
      await store.updateSession(task.sessionId, {
        status: 'ready',
        subscriptions,
        scrape: { current: subscriptions.length, total: subscriptions.length },
        'enrichment.mangaupdates.total': subscriptions.length,
        error: null,
        errorCode: null,
        retryAfterSeconds: null
      });
      log.ok(`Scrape complete for session ${task.sessionId} (${subscriptions.length} items)`);
    } catch (err) {
      if (throttler) {
        await throttler.flush();
      }
      log.error(`Scrape failed for session ${task.sessionId}: ${err.message}`);
      await store
        .updateSession(task.sessionId, {
          status: 'error',
          error: err.message,
          errorCode: err.code || 'scrape_failed',
          retryAfterSeconds: err.retryAfterSeconds ?? null
        })
        .catch((updateErr) => {
          log.error(`Failed to record error state for session ${task.sessionId}: ${updateErr.message}`);
        });
    } finally {
      activeCount--;
      drain();
    }
  };

  const drain = () => {
    while (activeCount < concurrency && pending.length > 0) {
      const task = pending.shift();
      activeCount++;
      runTask(task);
    }
  };

  return {
    enqueue({ sessionId, userId }) {
      if (pending.length >= maxPending) {
        return false;
      }
      pending.push({ sessionId, userId });
      drain();
      return true;
    },
    getStats() {
      return {
        activeCount,
        pendingCount: pending.length,
        concurrency,
        maxPending
      };
    }
  };
}
