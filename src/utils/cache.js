import { initStore, getCachedMatch, setCachedMatch } from './store.js';

let initialized = false;
async function ensureInit() {
  if (!initialized) {
    initialized = true;
    await initStore();
  }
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
