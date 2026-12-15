import { initStore, getCachedMatch, setCachedMatch } from './store.js';

let initPromise = null;
function ensureInit() {
  if (!initPromise) {
    initPromise = initStore().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

export async function initCache() {
  await ensureInit();
}

export async function getFromCache(key) {
  await ensureInit();
  return getCachedMatch(key);
}

export async function setToCache(key, value) {
  await ensureInit();
  return setCachedMatch(key, value);
}
