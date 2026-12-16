import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from '../src/utils/store.js';
import { createProgressThrottler, createScrapeQueue } from '../src/queue.js';
import { PrivateProfileError, RateLimitError } from '../src/utils/errors.js';

test('createProgressThrottler coalesces updates and flushes pending state', async () => {
  const calls = [];
  const throttler = createProgressThrottler(async (cur, tot) => calls.push([cur, tot]), 50);
  await throttler.update(1, 10);
  await throttler.update(2, 10);
  await throttler.update(5, 10);
  assert.deepEqual(calls, [[1, 10]]);
  await throttler.flush();
  assert.deepEqual(calls, [[1, 10], [5, 10]]);
});

test('createScrapeQueue caps concurrency, preserves error metadata, and enforces maxPending', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-q-'));
  await store.initStore({ mongoUri: '', cacheFilePath: path.join(dir, 'c.json') });

  let active = 0;
  let maxObserved = 0;
  const resolvers = [];
  const queue = createScrapeQueue({
    store,
    concurrency: 2,
    maxPending: 2,
    scrapeFn: async (userId, { onProgress }) => {
      active++;
      maxObserved = Math.max(maxObserved, active);
      onProgress(1, 2);
      await new Promise((res) => resolvers.push(res));
      active--;
      if (userId === 'U_PRIV') throw new PrivateProfileError();
      if (userId === 'U_429') throw new RateLimitError('weebcentral', 30);
      return [{ title: `Book-${userId}`, imageUrl: null, link: 'https://weebcentral.com/series/1/a', source: 'WeebCentral' }];
    }
  });

  const s1 = await store.createSession({ userId: 'U1' });
  const s2 = await store.createSession({ userId: 'U_PRIV' });
  const s3 = await store.createSession({ userId: 'U_429' });
  const s4 = await store.createSession({ userId: 'U4' });
  const s5 = await store.createSession({ userId: 'U5' });

  assert.equal(queue.enqueue({ sessionId: s1._id, userId: 'U1' }), true);
  assert.equal(queue.enqueue({ sessionId: s2._id, userId: 'U_PRIV' }), true);
  assert.equal(queue.enqueue({ sessionId: s3._id, userId: 'U_429' }), true);
  assert.equal(queue.enqueue({ sessionId: s4._id, userId: 'U4' }), true);
  assert.equal(queue.enqueue({ sessionId: s5._id, userId: 'U5' }), false);

  await new Promise((r) => setTimeout(r, 20));
  assert.equal(maxObserved, 2);

  while (resolvers.length > 0 || queue.getStats().activeCount > 0 || queue.getStats().pendingCount > 0) {
    const r = resolvers.shift();
    if (r) r();
    await new Promise((res) => setTimeout(res, 10));
  }

  assert.equal((await store.getSession(s1._id)).status, 'ready');
  assert.equal((await store.getSession(s2._id)).errorCode, 'private_profile');
  assert.equal((await store.getSession(s3._id)).retryAfterSeconds, 30);

  await store.closeStore();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('createProgressThrottler swallows rejected callback promises and continues flushing', async () => {
  let attempt = 0;
  const delivered = [];
  const throttler = createProgressThrottler(async (cur, tot) => {
    attempt++;
    if (attempt === 1) {
      throw new Error('session expired');
    }
    delivered.push([cur, tot]);
  }, 50);

  await throttler.update(1, 5);
  await throttler.update(3, 5);
  await throttler.flush();
  assert.deepEqual(delivered, [[3, 5]]);
});

test('createScrapeQueue drains FIFO after mixed failure and success and defaults errorCode', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-q-drain-'));
  await store.initStore({ mongoUri: '', cacheFilePath: path.join(dir, 'c.json') });

  const order = [];
  const queue = createScrapeQueue({
    store,
    concurrency: 1,
    maxPending: 5,
    scrapeFn: async (userId) => {
      order.push(userId);
      if (userId === 'U_ERR') {
        throw new Error('unexpected failure');
      }
      return [{ title: `Book-${userId}`, imageUrl: null, link: 'https://weebcentral.com/series/1/a', source: 'WeebCentral' }];
    }
  });

  const s1 = await store.createSession({ userId: 'U_ERR' });
  const s2 = await store.createSession({ userId: 'U_OK' });

  assert.equal(queue.enqueue({ sessionId: s1._id, userId: 'U_ERR' }), true);
  assert.equal(queue.enqueue({ sessionId: s2._id, userId: 'U_OK' }), true);

  while (queue.getStats().activeCount > 0 || queue.getStats().pendingCount > 0) {
    await new Promise((res) => setTimeout(res, 10));
  }

  assert.deepEqual(order, ['U_ERR', 'U_OK']);
  const errSession = await store.getSession(s1._id);
  assert.equal(errSession.status, 'error');
  assert.equal(errSession.errorCode, 'scrape_failed');
  assert.equal(errSession.retryAfterSeconds, null);

  const okSession = await store.getSession(s2._id);
  assert.equal(okSession.status, 'ready');
  assert.equal(okSession.subscriptions.length, 1);

  await store.closeStore();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('createProgressThrottler.cancel discards buffered progress and clears timer', async () => {
  const calls = [];
  const throttler = createProgressThrottler(async (cur, tot) => calls.push([cur, tot]), 50);
  await throttler.update(1, 5);
  await throttler.update(2, 5);
  await throttler.cancel();
  await new Promise((r) => setTimeout(r, 80));
  assert.deepEqual(calls, [[1, 5]]);
});

test('createScrapeQueue flushes/cancels throttler on scrapeFn error so no delayed timer mutates errored session', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-q-err-throttle-'));
  await store.initStore({ mongoUri: '', cacheFilePath: path.join(dir, 'c.json') });

  const patches = [];
  const spyStore = {
    ...store,
    updateSession: async (sessionId, patch) => {
      patches.push({ sessionId, patch: structuredClone(patch) });
      return store.updateSession(sessionId, patch);
    }
  };

  const queue = createScrapeQueue({
    store: spyStore,
    concurrency: 1,
    maxPending: 5,
    scrapeFn: async (_userId, { onProgress }) => {
      onProgress(1, 5);
      onProgress(2, 5);
      throw new Error('mid-scrape crash');
    }
  });

  const s = await store.createSession({ userId: 'U_CRASH' });
  assert.equal(queue.enqueue({ sessionId: s._id, userId: 'U_CRASH' }), true);

  while (queue.getStats().activeCount > 0 || queue.getStats().pendingCount > 0) {
    await new Promise((res) => setTimeout(res, 10));
  }

  const patchCountAtSettle = patches.length;
  // Wait past the 1,000ms throttler interval to ensure no delayed timer fires afterward
  await new Promise((res) => setTimeout(res, 1_100));

  assert.equal(patches.length, patchCountAtSettle);
  assert.equal(patches.at(-1).patch.status, 'error');
  const finalSession = await store.getSession(s._id);
  assert.equal(finalSession.status, 'error');
  assert.equal(finalSession.error, 'mid-scrape crash');

  await store.closeStore();
  fs.rmSync(dir, { recursive: true, force: true });
});
