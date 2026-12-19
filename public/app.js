import {
  PAGE_SIZE,
  isValidProfileUrlInput,
  getSubscriptionMatchState,
  resolveActiveViewTarget,
  computeLibraryStats,
  filterAndSortSubscriptions,
  getCoverMonogram,
  truncateUserId,
  formatMediaKind,
  updateEtaSamples,
  computeSmoothedEta,
  formatEta
} from './helpers.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const THEME_STORAGE_KEY = 'tsun_sync_theme';
const SESSION_STORAGE_KEY = 'tsun_sync_session_id';
const MAX_POLL_ERRORS = 3;
const MAX_TOASTS = 3;
const DEFAULT_URL_HINT = 'Format: https://weebcentral.com/users/{id}/profiles';

const state = {
  sessionId: null,
  userId: null,
  subscriptions: [],
  enrichment: {},
  importStatus: null,
  anilistConnected: false,
  anilistOAuthEnabled: false,
  isExtracting: false,
  isImporting: false,
  viewTarget: null,
  searchQuery: '',
  filter: 'all',
  sort: 'original',
  visibleLimit: PAGE_SIZE,
  scrapePollTimer: null,
  enrichPollTimer: null,
  importPollTimer: null
};

const elements = {
  siteHeader: document.getElementById('siteHeader'),
  themeToggle: document.getElementById('themeToggle'),
  heroSection: document.getElementById('heroSection'),
  form: document.getElementById('extractForm'),
  urlInput: document.getElementById('profileUrl'),
  clearUrlBtn: document.getElementById('clearUrlBtn'),
  urlValidationHint: document.getElementById('urlValidationHint'),
  extractBtn: document.getElementById('extractBtn'),
  progressContainer: document.getElementById('progressContainer'),
  progressFill: document.getElementById('progressFill'),
  progressText: document.getElementById('progressText'),
  errorBanner: document.getElementById('errorBanner'),
  errorBannerText: document.getElementById('errorBannerText'),
  errorBannerClose: document.getElementById('errorBannerClose'),
  resultsSection: document.getElementById('resultsSection'),
  profileIdBadge: document.getElementById('profileIdBadge'),
  startOverBtn: document.getElementById('startOverBtn'),
  statsStrip: document.getElementById('statsStrip'),
  totalCount: document.getElementById('totalCount'),
  pipeStepVerify: document.getElementById('pipeStepVerify'),
  pipeStepExport: document.getElementById('pipeStepExport'),
  pipelineGrid: document.getElementById('pipelineGrid'),
  step1Group: document.getElementById('step1Group'),
  step2Group: document.getElementById('step2Group'),
  anilistImportBtn: document.getElementById('anilistImportBtn'),
  downloadMalXmlBtn: document.getElementById('downloadMalXmlBtn'),
  downloadMuTxtBtn: document.getElementById('downloadMuTxtBtn'),
  importBanner: document.getElementById('importBanner'),
  libraryControls: document.getElementById('libraryControls'),
  librarySearch: document.getElementById('librarySearch'),
  filterChips: document.getElementById('filterChips'),
  viewTargetToggle: document.getElementById('viewTargetToggle'),
  librarySort: document.getElementById('librarySort'),
  libraryMetaCount: document.getElementById('libraryMetaCount'),
  subscriptionsList: document.getElementById('subscriptionsList'),
  libraryEmpty: document.getElementById('libraryEmpty'),
  loadMoreBar: document.getElementById('loadMoreBar'),
  loadMoreBtn: document.getElementById('loadMoreBtn'),
  showAllBtn: document.getElementById('showAllBtn'),
  enrichModal: document.getElementById('enrichModal'),
  enrichModalTitle: document.getElementById('enrichModalTitle'),
  enrichModalDesc: document.getElementById('enrichModalDesc'),
  enrichModalCaption: document.getElementById('enrichModalCaption'),
  enrichmentFill: document.getElementById('enrichmentFill'),
  enrichmentCount: document.getElementById('enrichmentCount'),
  enrichmentEta: document.getElementById('enrichmentEta'),
  importModal: document.getElementById('importModal'),
  importModalTitle: document.getElementById('importModalTitle'),
  importFill: document.getElementById('importFill'),
  importCount: document.getElementById('importCount'),
  importEta: document.getElementById('importEta'),
  importAdded: document.getElementById('importAdded'),
  importSkipped: document.getElementById('importSkipped'),
  importFailed: document.getElementById('importFailed'),
  reviewModal: document.getElementById('reviewModal'),
  reviewModalTitle: document.getElementById('reviewModalTitle'),
  reviewModalClose: document.getElementById('reviewModalClose'),
  reviewSearch: document.getElementById('reviewSearch'),
  reviewSelectAllBtn: document.getElementById('reviewSelectAllBtn'),
  reviewDeselectAllBtn: document.getElementById('reviewDeselectAllBtn'),
  reviewUncheckLowBtn: document.getElementById('reviewUncheckLowBtn'),
  reviewCounter: document.getElementById('reviewCounter'),
  reviewList: document.getElementById('reviewList'),
  confirmReviewBtn: document.getElementById('confirmReviewBtn'),
  toastContainer: document.getElementById('toastContainer')
};

let activeReviewKeydown = null;
let lastReviewFocusEl = null;

function readStorage(store, key) { try { return store.getItem(key); } catch { return null; } }
function writeStorage(store, key, value) { try { store.setItem(key, value); } catch {} }
function removeStorage(store, key) { try { store.removeItem(key); } catch {} }
function prefersReducedMotion() { return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches); }

function syncThemeButton() {
  if (!elements.themeToggle) return;
  const isLight = document.documentElement.dataset.theme === 'light';
  elements.themeToggle.textContent = isLight ? 'Too dark' : 'Too bright';
  elements.themeToggle.setAttribute('aria-label', isLight ? 'Switch to dark theme' : 'Switch to light theme');
  elements.themeToggle.setAttribute('aria-pressed', String(isLight));
}

function toggleTheme() {
  const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  document.documentElement.dataset.theme = next;
  writeStorage(localStorage, THEME_STORAGE_KEY, next);
  syncThemeButton();
}

function syncBodyModalLock() {
  const anyOpen = [elements.enrichModal, elements.importModal, elements.reviewModal].some(
    (el) => el && !el.classList.contains('hidden')
  );
  document.body.classList.toggle('modal-open', anyOpen);
}

function trapFocusInModal(modalEl, event) {
  const sel = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
  const focusables = [...modalEl.querySelectorAll(sel)].filter((el) => el.offsetParent !== null);
  if (focusables.length === 0) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

document.addEventListener('DOMContentLoaded', async () => {
  setupEventListeners();
  syncThemeButton();
  await loadConfig();

  const params = new URLSearchParams(window.location.search);
  const sessionIdParam = params.get('sessionId');
  const anilistParam = params.get('anilist');

  if (sessionIdParam || anilistParam) {
    window.history.replaceState({}, '', window.location.pathname);
    await handleOAuthQueryParams(sessionIdParam, anilistParam);
    return;
  }

  const savedId = readStorage(sessionStorage, SESSION_STORAGE_KEY);
  if (savedId && UUID_RE.test(savedId)) {
    await restoreSavedSession(savedId);
  }
});

function setupEventListeners() {
  elements.themeToggle?.addEventListener('click', toggleTheme);
  window.addEventListener('scroll', () => {
    elements.siteHeader?.classList.toggle('scrolled', window.scrollY > 8);
  }, { passive: true });
  elements.form?.addEventListener('submit', handleExtract);
  elements.urlInput?.addEventListener('input', handleUrlInput);
  elements.urlInput?.addEventListener('blur', handleUrlBlur);
  elements.clearUrlBtn?.addEventListener('click', clearUrlInput);
  elements.errorBannerClose?.addEventListener('click', () => setErrorBanner(null));
  elements.startOverBtn?.addEventListener('click', startOver);
  document.querySelectorAll('[data-target]').forEach((btn) => btn.addEventListener('click', handleVerifyClick));
  document.querySelectorAll('.btn-export[data-file]').forEach((btn) => btn.addEventListener('click', handleDownload));
  elements.anilistImportBtn?.addEventListener('click', handleAniListImportClick);
  elements.librarySearch?.addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    state.visibleLimit = PAGE_SIZE;
    renderLibrary();
  });
  elements.librarySort?.addEventListener('change', (e) => {
    state.sort = e.target.value;
    state.visibleLimit = PAGE_SIZE;
    renderLibrary();
  });
  elements.viewTargetToggle?.querySelectorAll('[data-view-target]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.viewTarget;
      state.viewTarget = next;
      if (next === 'mangaupdates' && state.filter === 'mal') state.filter = 'all';
      state.visibleLimit = PAGE_SIZE;
      syncActionButtons();
      renderStats();
      renderLibrary();
    });
  });
  elements.loadMoreBtn?.addEventListener('click', () => {
    state.visibleLimit += PAGE_SIZE;
    renderLibrary();
  });
  elements.showAllBtn?.addEventListener('click', () => {
    const filtered = filterAndSortSubscriptions(state.subscriptions, {
      query: state.searchQuery,
      filter: state.filter,
      sort: state.sort,
      viewTarget: state.viewTarget
    });
    state.visibleLimit = Math.max(PAGE_SIZE, filtered.length);
    renderLibrary();
  });
}

function setUrlValidation(message) {
  if (!elements.urlValidationHint || !elements.urlInput) return;
  if (!message) {
    elements.urlInput.classList.remove('invalid');
    elements.urlValidationHint.textContent = DEFAULT_URL_HINT;
    elements.urlValidationHint.classList.remove('error');
    return;
  }
  elements.urlInput.classList.add('invalid');
  elements.urlValidationHint.textContent = message;
  elements.urlValidationHint.classList.add('error');
}

function handleUrlInput() {
  const hasValue = elements.urlInput.value.trim().length > 0;
  elements.clearUrlBtn?.classList.toggle('hidden', !hasValue);
  if (elements.urlInput.classList.contains('invalid')) {
    const check = isValidProfileUrlInput(elements.urlInput.value);
    setUrlValidation(check.ok || !hasValue ? null : check.reason);
  }
}

function handleUrlBlur() {
  const raw = elements.urlInput.value;
  if (!raw.trim()) { setUrlValidation(null); return; }
  const check = isValidProfileUrlInput(raw);
  setUrlValidation(check.ok ? null : check.reason);
}

function clearUrlInput() {
  elements.urlInput.value = '';
  elements.clearUrlBtn?.classList.add('hidden');
  setUrlValidation(null);
  elements.urlInput.focus();
}

function safeHttpUrl(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = new URL(raw, window.location.origin);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.href;
  } catch { return null; }
  return null;
}

async function readJsonSafe(res) {
  try {
    const data = await res.json();
    return data && typeof data === 'object' ? data : {};
  } catch { return {}; }
}

function setErrorBanner(message) {
  if (!elements.errorBanner) return;
  const target = elements.errorBannerText || elements.errorBanner;
  if (!message) {
    target.textContent = '';
    elements.errorBanner.classList.add('hidden');
    return;
  }
  target.textContent = message;
  elements.errorBanner.classList.remove('hidden');
}

function setImportBanner(message, variant = 'ok') {
  if (!elements.importBanner) return;
  elements.importBanner.classList.remove('error', 'warning');
  if (!message) {
    elements.importBanner.textContent = '';
    elements.importBanner.classList.add('hidden');
    return;
  }
  elements.importBanner.textContent = message;
  elements.importBanner.classList.remove('hidden');
  if (variant === true || variant === 'error') elements.importBanner.classList.add('error');
  else if (variant === 'warning') elements.importBanner.classList.add('warning');
}

function stopScrapePolling() { if (state.scrapePollTimer) { clearInterval(state.scrapePollTimer); state.scrapePollTimer = null; } }
function stopEnrichPolling() { if (state.enrichPollTimer) { clearInterval(state.enrichPollTimer); state.enrichPollTimer = null; } }
function stopImportPolling() { if (state.importPollTimer) { clearInterval(state.importPollTimer); state.importPollTimer = null; } }

function hydrateSessionState(data) {
  state.userId = data.userId || state.userId;
  state.subscriptions = Array.isArray(data.subscriptions) ? data.subscriptions : [];
  state.enrichment = data.enrichment || {};
  state.importStatus = data.import?.anilist || null;
  state.anilistConnected = Boolean(data.anilistConnected);
  state.viewTarget = resolveActiveViewTarget(state.enrichment, state.viewTarget);
}

async function loadConfig() {
  try {
    const res = await fetch('/api/config');
    const cfg = await readJsonSafe(res);
    if (res.ok) state.anilistOAuthEnabled = Boolean(cfg.anilistOAuthEnabled);
  } catch { state.anilistOAuthEnabled = false; }
  syncActionButtons();
}

async function handleOAuthQueryParams(sessionIdParam, anilistParam) {
  if (sessionIdParam && UUID_RE.test(sessionIdParam)) {
    await restoreSessionAfterOAuth(sessionIdParam, anilistParam);
  } else if (anilistParam === 'expired') {
    setErrorBanner('Your AniList login expired or was already used. Please try again.');
  } else if (anilistParam === 'error' || anilistParam === 'denied') {
    setErrorBanner('AniList authorization did not complete. Please extract or try again.');
  }
}

async function restoreSavedSession(savedId) {
  try {
    const res = await fetch(`/api/session/${savedId}`);
    if (!res.ok) { removeStorage(sessionStorage, SESSION_STORAGE_KEY); return; }
    const data = await readJsonSafe(res);
    if (!data || data.status === 'error') { removeStorage(sessionStorage, SESSION_STORAGE_KEY); return; }
    state.sessionId = data.sessionId || savedId;
    state.userId = data.userId || null;
    if (data.status === 'queued' || data.status === 'scraping') {
      state.isExtracting = true;
      updateUIState('extracting');
      setExtractProgress(data);
      startScrapePolling(state.sessionId);
      return;
    }
    hydrateSessionState(data);
    updateUIState('success');
    displayResults(true);
    if (data.enrichment?.anilist?.status === 'enriching') {
      openEnrichModal('anilist');
      startEnrichPolling('anilist');
    } else if (data.enrichment?.mangaupdates?.status === 'enriching') {
      openEnrichModal('mangaupdates');
      startEnrichPolling('mangaupdates');
    }
    if (data.import?.anilist?.status === 'importing') {
      state.isImporting = true;
      openImportModal();
      syncActionButtons();
      startImportPolling();
    }
  } catch { removeStorage(sessionStorage, SESSION_STORAGE_KEY); }
}

async function restoreSessionAfterOAuth(sessionId, anilistParam) {
  try {
    const res = await fetch(`/api/session/${sessionId}`);
    const data = await readJsonSafe(res);
    if (!res.ok) throw new Error(data?.error || 'Your session expired during AniList sign-in. Please extract again.');
    state.sessionId = data.sessionId || sessionId;
    writeStorage(sessionStorage, SESSION_STORAGE_KEY, state.sessionId);
    hydrateSessionState(data);
    updateUIState('success');
    displayResults(true);
    elements.resultsSection?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (anilistParam === 'connected') { setErrorBanner(null); await startAniListImport(); }
    else if (anilistParam === 'denied') setErrorBanner('AniList authorization was cancelled.');
    else if (anilistParam === 'expired') setErrorBanner('AniList authorization expired. Click Import Directly to AniList to try again.');
    else if (anilistParam === 'error') setErrorBanner('Could not complete AniList sign-in. Please try again.');
  } catch (err) {
    setErrorBanner(err.message);
    showNotification(err.message, 'error');
  }
}

function startOver() {
  stopScrapePolling();
  stopEnrichPolling();
  stopImportPolling();
  removeStorage(sessionStorage, SESSION_STORAGE_KEY);
  Object.assign(state, {
    sessionId: null, userId: null, subscriptions: [], enrichment: {}, importStatus: null,
    anilistConnected: false, isExtracting: false, isImporting: false, viewTarget: null,
    searchQuery: '', filter: 'all', sort: 'original', visibleLimit: PAGE_SIZE
  });
  elements.urlInput.value = '';
  elements.clearUrlBtn?.classList.add('hidden');
  setUrlValidation(null);
  if (elements.librarySearch) elements.librarySearch.value = '';
  if (elements.librarySort) elements.librarySort.value = 'original';
  setErrorBanner(null);
  setImportBanner(null);
  elements.subscriptionsList.replaceChildren();
  elements.libraryEmpty?.classList.add('hidden');
  elements.resultsSection.classList.add('hidden');
  elements.heroSection?.classList.remove('collapsed');
  elements.step2Group.classList.add('hidden');
  elements.loadMoreBar?.classList.add('hidden');
  elements.viewTargetToggle?.classList.add('hidden');
  updateUIState('idle');
  syncActionButtons();
  elements.urlInput.focus();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function syncActionButtons() {
  const stats = computeLibraryStats(state.subscriptions, state.enrichment, state.viewTarget);
  const { alComplete, muComplete, alMatchedIds, alMalUnique, muMatchedIds } = stats;
  const alEnriching = state.enrichment?.anilist?.status === 'enriching';
  const muEnriching = state.enrichment?.mangaupdates?.status === 'enriching';
  const isAnyEnriching = alEnriching || muEnriching;
  const showStep2 = alComplete || muComplete;

  if (elements.pipeStepVerify) {
    elements.pipeStepVerify.textContent = showStep2 ? '✓ 01 Verify' : '01 Verify';
    elements.pipeStepVerify.classList.toggle('done', showStep2);
    elements.pipeStepVerify.classList.toggle('active', !showStep2 && state.subscriptions.length > 0);
  }
  if (elements.pipeStepExport) {
    const importDone = state.importStatus?.status === 'complete';
    elements.pipeStepExport.textContent = importDone ? '✓ 02 Import / Export' : '02 Import / Export';
    elements.pipeStepExport.classList.toggle('locked', !showStep2);
    elements.pipeStepExport.classList.toggle('active', showStep2 && !importDone);
    elements.pipeStepExport.classList.toggle('done', importDone);
  }

  document.querySelectorAll('[data-target]').forEach((btn) => {
    const target = btn.dataset.target;
    const done = state.enrichment?.[target]?.status === 'complete';
    const otherEnriching = target === 'anilist' ? muEnriching : alEnriching;
    btn.classList.toggle('verified', done);
    btn.disabled = state.subscriptions.length === 0 || state.isImporting || otherEnriching;
    const titleSpan = btn.querySelector('span:first-child');
    if (titleSpan) {
      const base = target === 'anilist' ? 'Verify with AniList' : 'Verify with MangaUpdates';
      titleSpan.textContent = done ? `✓ ${base} (Verified)` : base;
    }
  });

  elements.step2Group?.classList.toggle('hidden', !showStep2);
  elements.pipelineGrid?.classList.toggle('single-col', !showStep2);

  if (elements.downloadMalXmlBtn) {
    elements.downloadMalXmlBtn.disabled = !alComplete || alMalUnique === 0;
    const sub = elements.downloadMalXmlBtn.querySelector('.label-secondary');
    if (sub) {
      sub.textContent = !alComplete
        ? 'For MyAnimeList & Mangafire (.xml)'
        : alMalUnique === 0
          ? '0 entries with MAL IDs'
          : `${alMalUnique} unique MAL ID${alMalUnique === 1 ? '' : 's'} • MyAnimeList & Mangafire (.xml)`;
    }
  }
  if (elements.downloadMuTxtBtn) {
    elements.downloadMuTxtBtn.disabled = !muComplete || muMatchedIds === 0;
    const sub = elements.downloadMuTxtBtn.querySelector('.label-secondary');
    if (sub) {
      sub.textContent = !muComplete
        ? 'For Comix (.txt file)'
        : muMatchedIds === 0
          ? '0 matched MangaUpdates links'
          : `${muMatchedIds} matched link${muMatchedIds === 1 ? '' : 's'} • Comix (.txt)`;
    }
  }
  const plainBtn = document.querySelector('.btn-export[data-file="plainTxt"]');
  if (plainBtn) plainBtn.disabled = state.subscriptions.length === 0;

  if (elements.anilistImportBtn) {
    const sub = elements.anilistImportBtn.querySelector('.label-secondary');
    if (!state.anilistOAuthEnabled) {
      elements.anilistImportBtn.disabled = true;
      if (sub) sub.textContent = 'OAuth not configured on server';
    } else if (!alComplete) {
      elements.anilistImportBtn.disabled = true;
      if (sub) sub.textContent = 'Run Verify with AniList first';
    } else if (alMatchedIds === 0) {
      elements.anilistImportBtn.disabled = true;
      if (sub) sub.textContent = '0 matched AniList titles to import';
    } else if (state.isImporting) {
      elements.anilistImportBtn.disabled = true;
      if (sub) sub.textContent = 'Import running...';
    } else {
      elements.anilistImportBtn.disabled = isAnyEnriching;
      if (sub) sub.textContent = `1-Click OAuth • ${alMatchedIds} ready (skip existing)`;
    }
  }

  const scoreOpt = elements.librarySort?.querySelector('option[value="score-asc"]');
  if (scoreOpt) {
    scoreOpt.disabled = !showStep2;
    if (!showStep2 && state.sort === 'score-asc') {
      state.sort = 'original';
      elements.librarySort.value = 'original';
    }
  }
  if (elements.viewTargetToggle) {
    elements.viewTargetToggle.classList.toggle('hidden', !(alComplete && muComplete));
    elements.viewTargetToggle.querySelectorAll('[data-view-target]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.viewTarget === state.viewTarget);
    });
  }
}

function setExtractProgress(summary) {
  if (summary.status === 'queued') {
    elements.progressFill.style.width = '5%';
    elements.progressText.textContent = 'Waiting in queue...';
    return;
  }
  const current = summary.scrape?.current || 0;
  const total = summary.scrape?.total;
  if (typeof total === 'number' && total > 0) {
    elements.progressFill.style.width = `${Math.min(95, Math.max(10, Math.round((current / total) * 100)))}%`;
    elements.progressText.textContent = `Extracting ${current} / ${total} subscriptions...`;
  } else {
    elements.progressFill.style.width = '40%';
    elements.progressText.textContent = `Extracting ${current} subscriptions...`;
  }
}

async function handleExtract(e) {
  e.preventDefault();
  if (state.isExtracting) return;
  setErrorBanner(null);
  setImportBanner(null);
  const check = isValidProfileUrlInput(elements.urlInput.value);
  if (!check.ok) { setUrlValidation(check.reason); elements.urlInput.focus(); return; }
  setUrlValidation(null);

  Object.assign(state, {
    isExtracting: true, sessionId: null, userId: check.userId, subscriptions: [], enrichment: {},
    importStatus: null, anilistConnected: false, viewTarget: null, searchQuery: '',
    filter: 'all', sort: 'original', visibleLimit: PAGE_SIZE
  });
  stopScrapePolling();
  stopEnrichPolling();
  stopImportPolling();
  removeStorage(sessionStorage, SESSION_STORAGE_KEY);
  elements.resultsSection.classList.add('hidden');
  elements.heroSection?.classList.remove('collapsed');
  updateUIState('extracting');

  try {
    const response = await fetch('/api/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileUrl: check.normalizedUrl })
    });
    const data = await readJsonSafe(response);
    if (!response.ok) {
      const retryNote = data?.retryAfterSeconds ? ` (retry in ${data.retryAfterSeconds}s)` : '';
      throw new Error((data?.error || `Extraction failed (HTTP ${response.status}).`) + retryNote);
    }
    state.sessionId = data.sessionId;
    writeStorage(sessionStorage, SESSION_STORAGE_KEY, state.sessionId);
    elements.progressText.textContent = 'Queued...';
    startScrapePolling(data.sessionId);
  } catch (err) {
    state.isExtracting = false;
    updateUIState('error');
    setErrorBanner(err.message);
    showNotification(err.message, 'error');
  }
}

function startScrapePolling(sessionId) {
  stopScrapePolling();
  let inFlight = false;
  let consecutiveErrors = 0;
  state.scrapePollTimer = setInterval(async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const res = await fetch(`/api/session/${sessionId}?summary=1`);
      if (res.status === 404) {
        stopScrapePolling();
        removeStorage(sessionStorage, SESSION_STORAGE_KEY);
        state.isExtracting = false;
        updateUIState('error');
        const msg = 'Session expired or not found. Please extract again.';
        setErrorBanner(msg);
        showNotification(msg, 'error');
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      consecutiveErrors = 0;
      const data = await readJsonSafe(res);
      if (data.status === 'queued' || data.status === 'scraping') setExtractProgress(data);
      else if (data.status === 'ready' || data.status === 'complete') { stopScrapePolling(); await loadCompletedSession(sessionId); }
      else if (data.status === 'error') {
        stopScrapePolling();
        state.isExtracting = false;
        updateUIState('error');
        const msg = data.error || 'Extraction failed.';
        setErrorBanner(msg);
        showNotification(msg, 'error');
      }
    } catch {
      consecutiveErrors++;
      if (consecutiveErrors >= MAX_POLL_ERRORS) {
        stopScrapePolling();
        state.isExtracting = false;
        updateUIState('error');
        const msg = 'Lost connection to server while checking progress.';
        setErrorBanner(msg);
        showNotification(msg, 'error');
      }
    } finally { inFlight = false; }
  }, 1000);
}

async function loadCompletedSession(sessionId) {
  try {
    const res = await fetch(`/api/session/${sessionId}`);
    const sessionData = await readJsonSafe(res);
    if (!res.ok) throw new Error(sessionData?.error || `Failed to load extracted subscriptions (HTTP ${res.status}).`);
    hydrateSessionState(sessionData);
    state.isExtracting = false;
    updateUIState('success');
    displayResults(false);
    showNotification(`${state.subscriptions.length} titles pulled. Don't get used to it.`, 'success');
  } catch (err) {
    state.isExtracting = false;
    updateUIState('error');
    setErrorBanner(err.message);
    showNotification(err.message, 'error');
  }
}

function displayResults(skipScroll = false) {
  if (elements.profileIdBadge) {
    elements.profileIdBadge.textContent = truncateUserId(state.userId) || 'profile';
    elements.profileIdBadge.title = state.userId || '';
  }
  if (elements.librarySearch) elements.librarySearch.value = state.searchQuery;
  if (elements.librarySort) elements.librarySort.value = state.sort;
  elements.resultsSection.classList.remove('hidden');
  elements.heroSection?.classList.add('collapsed');
  elements.step1Group.classList.remove('hidden');
  syncActionButtons();
  renderStats();
  renderLibrary();
  if (!skipScroll) setTimeout(() => elements.resultsSection.scrollIntoView({ behavior: 'smooth', block: 'start' }), 220);
}

function renderStats() {
  if (!elements.statsStrip) return;
  const stats = computeLibraryStats(state.subscriptions, state.enrichment, state.viewTarget);
  const frag = document.createDocumentFragment();
  const makeStat = (label, value, key, opts = {}) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `stat-item${opts.isActive ? ' active' : ''}`;
    btn.dataset.stat = key;
    if (opts.title) btn.title = opts.title;
    const lbl = document.createElement('span');
    lbl.className = 'stat-label';
    lbl.textContent = label;
    const val = document.createElement('span');
    val.className = `stat-value${opts.cls ? ` ${opts.cls}` : ''}`;
    if (key === 'all') val.id = 'totalCount';
    val.textContent = String(value);
    btn.append(lbl, val);
    btn.addEventListener('click', () => {
      opts.onClick();
      state.visibleLimit = PAGE_SIZE;
      renderStats();
      renderLibrary();
      elements.libraryControls?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    return btn;
  };
  frag.appendChild(makeStat('Total Found', stats.total, 'all', { isActive: state.filter === 'all', onClick: () => { state.filter = 'all'; } }));
  if (stats.alComplete) {
    frag.appendChild(makeStat('AniList Matched', stats.alMatchedIds, 'al-matched', { isActive: state.filter === 'matched' && state.viewTarget === 'anilist', onClick: () => { state.viewTarget = 'anilist'; state.filter = 'matched'; syncActionButtons(); } }));
    const tip = stats.alMalEntries !== stats.alMalUnique ? `Distinct MAL IDs included in MAL XML export (${stats.alMalEntries} rows)` : 'Distinct MAL IDs included in MAL XML export';
    frag.appendChild(makeStat('MAL IDs Ready', stats.alMalUnique, 'mal', { isActive: state.filter === 'mal', title: tip, onClick: () => { state.viewTarget = 'anilist'; state.filter = 'mal'; syncActionButtons(); } }));
  }
  if (stats.muComplete) {
    frag.appendChild(makeStat('MU Matched', stats.muMatchedIds, 'mu-matched', { isActive: state.filter === 'matched' && state.viewTarget === 'mangaupdates', onClick: () => { state.viewTarget = 'mangaupdates'; state.filter = 'matched'; syncActionButtons(); } }));
  }
  if (stats.alComplete || stats.muComplete) {
    frag.appendChild(makeStat('Needs Review', stats.activeReview, 'review', { isActive: state.filter === 'review', cls: stats.activeReview > 0 ? 'warn' : '', onClick: () => { state.filter = 'review'; } }));
    frag.appendChild(makeStat('Unmatched', stats.activeUnmatched, 'unmatched', { isActive: state.filter === 'unmatched', cls: stats.activeUnmatched > 0 ? 'blush' : '', onClick: () => { state.filter = 'unmatched'; } }));
  }
  elements.statsStrip.replaceChildren(frag);
  elements.totalCount = document.getElementById('totalCount');
}

function renderFilterChips(stats) {
  if (!elements.filterChips) return;
  const frag = document.createDocumentFragment();
  const makeChip = (label, key, active, onClick) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `chip${active ? ' active' : ''}`;
    btn.dataset.filter = key;
    btn.textContent = label;
    btn.addEventListener('click', onClick);
    return btn;
  };
  const apply = (f) => { state.filter = f; state.visibleLimit = PAGE_SIZE; renderStats(); renderLibrary(); };
  frag.appendChild(makeChip(`All (${stats.total})`, 'all', state.filter === 'all', () => apply('all')));
  if (stats.alComplete || stats.muComplete) {
    frag.appendChild(makeChip(`Matched (${stats.activeMatched})`, 'matched', state.filter === 'matched', () => apply('matched')));
    frag.appendChild(makeChip(`Needs Review (${stats.activeReview})`, 'review', state.filter === 'review', () => apply('review')));
    frag.appendChild(makeChip(`Unmatched (${stats.activeUnmatched})`, 'unmatched', state.filter === 'unmatched', () => apply('unmatched')));
  }
  if (state.filter === 'mal') frag.appendChild(makeChip(`MAL IDs (${stats.alMalEntries}) ×`, 'mal', true, () => apply('all')));
  elements.filterChips.replaceChildren(frag);
}

function renderLibrary() {
  const stats = computeLibraryStats(state.subscriptions, state.enrichment, state.viewTarget);
  if (state.subscriptions.length === 0) {
    elements.libraryControls?.classList.add('hidden');
    elements.loadMoreBar?.classList.add('hidden');
    elements.subscriptionsList.replaceChildren();
    if (elements.libraryMetaCount) elements.libraryMetaCount.textContent = 'Showing 0 of 0';
    renderEmptyState('No subscriptions found.', "...this profile doesn't have any public manga subscriptions yet.", 'Try Another Profile', startOver);
    return;
  }
  elements.libraryControls?.classList.remove('hidden');
  renderFilterChips(stats);
  const filtered = filterAndSortSubscriptions(state.subscriptions, {
    query: state.searchQuery, filter: state.filter, sort: state.sort, viewTarget: state.viewTarget
  });
  const shown = filtered.slice(0, state.visibleLimit);
  if (elements.libraryMetaCount) {
    elements.libraryMetaCount.textContent = filtered.length !== stats.total
      ? `Showing ${shown.length} of ${filtered.length} (${stats.total} total)`
      : `Showing ${shown.length} of ${stats.total}`;
  }
  if (filtered.length === 0) {
    elements.subscriptionsList.replaceChildren();
    elements.loadMoreBar?.classList.add('hidden');
    renderEmptyState('Nothing here.', `...I checked all ${stats.total} titles, okay? Try clearing your filters.`, 'Reset Filters', () => {
      state.searchQuery = ''; state.filter = 'all'; state.sort = 'original'; state.visibleLimit = PAGE_SIZE;
      if (elements.librarySearch) elements.librarySearch.value = '';
      if (elements.librarySort) elements.librarySort.value = 'original';
      renderStats(); renderLibrary();
    });
    return;
  }
  elements.libraryEmpty?.classList.add('hidden');
  const frag = document.createDocumentFragment();
  shown.forEach(({ sub }, i) => frag.appendChild(createSubscriptionCard(sub, i, stats.alComplete, stats.muComplete)));
  elements.subscriptionsList.replaceChildren(frag);
  const remaining = filtered.length - shown.length;
  if (elements.loadMoreBar) {
    elements.loadMoreBar.classList.toggle('hidden', remaining <= 0);
    if (remaining > 0) {
      if (elements.loadMoreBtn) elements.loadMoreBtn.textContent = `Show ${Math.min(PAGE_SIZE, remaining)} more (${remaining} remaining)`;
      if (elements.showAllBtn) elements.showAllBtn.textContent = `Show all (${filtered.length})`;
    }
  }
}

function renderEmptyState(title, sub, actionLabel, onAction) {
  if (!elements.libraryEmpty) return;
  const h = document.createElement('p'); h.className = 'empty-state-title'; h.textContent = title;
  const p = document.createElement('p'); p.className = 'empty-state-sub'; p.textContent = sub;
  const b = document.createElement('button'); b.type = 'button'; b.className = 'btn-outline'; b.textContent = actionLabel; b.addEventListener('click', onAction);
  elements.libraryEmpty.replaceChildren(h, p, b);
  elements.libraryEmpty.classList.remove('hidden');
}

function createCoverFallback(title) {
  const f = document.createElement('div'); f.className = 'cover-fallback';
  const m = document.createElement('span'); m.className = 'cover-monogram'; m.textContent = getCoverMonogram(title);
  const l = document.createElement('span'); l.className = 'cover-fallback-label'; l.textContent = 'NO COVER';
  f.append(m, l); return f;
}

function createBadge(text, cls, rawUrl, titleText) {
  const safeUrl = safeHttpUrl(rawUrl);
  const el = document.createElement(safeUrl ? 'a' : 'span');
  el.className = `badge ${cls}`;
  el.textContent = text;
  if (titleText) el.title = titleText;
  if (safeUrl) {
    el.href = safeUrl; el.target = '_blank'; el.rel = 'noopener noreferrer';
    el.addEventListener('click', (ev) => ev.stopPropagation());
    el.addEventListener('keydown', (ev) => ev.stopPropagation());
  }
  return el;
}

function createSubscriptionCard(subscription, renderIdx, alComplete, muComplete) {
  const card = document.createElement('div');
  card.className = 'subscription-card';
  card.style.animationDelay = `${Math.min(renderIdx, 18) * 20}ms`;
  const cover = document.createElement('div');
  cover.className = 'card-cover';
  const safeImg = safeHttpUrl(subscription.imageUrl);
  if (safeImg) {
    const img = document.createElement('img');
    img.className = 'subscription-image img-loading';
    img.alt = subscription.title || '';
    img.loading = 'lazy';
    img.addEventListener('load', () => { img.classList.remove('img-loading'); img.classList.add('img-loaded'); });
    img.addEventListener('error', () => { cover.replaceChildren(createCoverFallback(subscription.title)); });
    img.src = safeImg;
    cover.appendChild(img);
  } else {
    cover.appendChild(createCoverFallback(subscription.title));
  }
  const info = document.createElement('div');
  info.className = 'subscription-info';
  const title = document.createElement('div');
  title.className = 'subscription-title';
  title.title = subscription.title || '';
  title.textContent = subscription.title || 'Untitled';
  info.appendChild(title);
  if (alComplete || muComplete) {
    const badges = document.createElement('div');
    badges.className = 'card-badges';
    if (alComplete) {
      const st = getSubscriptionMatchState(subscription, 'anilist');
      const pct = Math.round((Number(subscription.al_score) || 0) * 100);
      if (st === 'matched') badges.appendChild(createBadge('AL', 'badge-ok', subscription.al_url, `AniList: ${subscription.al_title || subscription.title} (${pct}%)`));
      else if (st === 'review') badges.appendChild(createBadge('REVIEW', 'badge-warn', subscription.al_url, `Review: ${subscription.al_title || subscription.title} (${pct}%)`));
      else badges.appendChild(createBadge('MISS', 'badge-err', null, 'No AniList match'));
      if (Number.isInteger(subscription.al_id_mal) && subscription.al_id_mal > 0) {
        badges.appendChild(createBadge('MAL', 'badge-muted', null, `MAL ID ${subscription.al_id_mal} (included in MAL XML)`));
      }
    }
    if (muComplete) {
      const st = getSubscriptionMatchState(subscription, 'mangaupdates');
      const pct = Math.round((Number(subscription.mu_score) || 0) * 100);
      if (st === 'matched') badges.appendChild(createBadge('MU', 'badge-ok', subscription.mu_url, `MangaUpdates: ${subscription.mu_title || subscription.title} (${pct}%)`));
      else if (st === 'review') badges.appendChild(createBadge('MU?', 'badge-warn', subscription.mu_url, `Review: ${subscription.mu_title || subscription.title} (${pct}%)`));
      else badges.appendChild(createBadge('MU–', 'badge-err', null, 'No MangaUpdates match'));
    }
    info.appendChild(badges);
  }
  card.append(cover, info);
  const safeLink = safeHttpUrl(subscription.link);
  if (safeLink) {
    card.setAttribute('role', 'link');
    card.tabIndex = 0;
    card.setAttribute('aria-label', subscription.title || 'Open manga');
    card.addEventListener('click', () => window.open(safeLink, '_blank', 'noopener,noreferrer'));
    card.addEventListener('keydown', (e) => {
      if (e.target !== card) return;
      if (e.key === 'Enter' || e.key === ' ') {
        if (e.key === ' ') e.preventDefault();
        window.open(safeLink, '_blank', 'noopener,noreferrer');
      }
    });
  }
  return card;
}

async function handleVerifyClick(e) {
  const target = e.currentTarget.dataset.target;
  if (!state.subscriptions.length) { showNotification('No subscriptions to verify.', 'error'); return; }
  const other = target === 'anilist' ? 'mangaupdates' : 'anilist';
  if (state.isImporting) { showNotification('Cannot verify titles while AniList import is running.', 'warning'); return; }
  if (state.enrichment?.[other]?.status === 'enriching') { showNotification('Another verification job is already in progress.', 'warning'); return; }
  setErrorBanner(null);
  const status = await checkEnrichmentStatus(target);
  if (status === 'complete') {
    await refreshSessionData();
    state.viewTarget = target;
    syncActionButtons(); renderStats(); renderLibrary();
    showNotification(`${target === 'anilist' ? 'AniList' : 'MangaUpdates'} verification already complete!`, 'success');
    return;
  }
  await startEnrichment(target);
}

function handleDownload(e) {
  const fmt = e.currentTarget.dataset.file;
  if (!fmt || !state.subscriptions.length) { showNotification('No subscriptions to export.', 'error'); return; }
  triggerDownload(fmt);
}

async function handleAniListImportClick() {
  if (state.isImporting || !state.sessionId) return;
  if (state.anilistConnected) { await startAniListImport(); return; }
  window.location.assign(`/api/auth/anilist/login?sessionId=${encodeURIComponent(state.sessionId)}`);
}

async function checkEnrichmentStatus(target) {
  if (!state.sessionId) return 'idle';
  try {
    const res = await fetch(`/api/session/${state.sessionId}?summary=1`);
    if (!res.ok) return 'error';
    const data = await readJsonSafe(res);
    state.enrichment = data.enrichment || state.enrichment;
    return data.enrichment?.[target]?.status || 'idle';
  } catch { return 'error'; }
}

async function refreshSessionData() {
  if (!state.sessionId) return null;
  const res = await fetch(`/api/session/${state.sessionId}`);
  const data = await readJsonSafe(res);
  if (res.ok && data.subscriptions) hydrateSessionState(data);
  return data;
}

function triggerDownload(format) {
  if (!state.sessionId) { showNotification('Session expired. Please extract again.', 'error'); return; }
  const link = document.createElement('a');
  link.href = `/api/download/${state.sessionId}/${format}`;
  link.target = '_blank'; link.rel = 'noopener noreferrer';
  document.body.appendChild(link); link.click(); document.body.removeChild(link);
  showNotification('Download started.', 'success');
}

function openEnrichModal(target) {
  if (elements.enrichModalTitle) elements.enrichModalTitle.textContent = target === 'anilist' ? 'Verifying with AniList...' : 'Verifying with MangaUpdates...';
  if (elements.enrichModalDesc) elements.enrichModalDesc.textContent = target === 'anilist' ? 'Finding best matches on AniList (resolving AniList & MAL IDs).' : 'Finding best matches on MangaUpdates.';
  elements.enrichModalCaption?.classList.toggle('hidden', target !== 'anilist');
  elements.enrichmentFill.style.width = '0%';
  elements.enrichmentCount.textContent = 'Starting...';
  elements.enrichmentEta.textContent = 'Estimating...';
  elements.enrichModal.classList.remove('hidden');
  syncBodyModalLock();
  elements.enrichModalTitle?.focus();
}

function closeEnrichModal() { elements.enrichModal.classList.add('hidden'); syncBodyModalLock(); }

async function startEnrichment(target) {
  if (!state.sessionId) { showNotification('No active session. Please extract again.', 'error'); return; }
  openEnrichModal(target);
  try {
    const startRes = await fetch('/api/enrich', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: state.sessionId, target })
    });
    const startData = await readJsonSafe(startRes);
    if (!startRes.ok) throw new Error(startData?.error || 'Failed to start verification.');
    if (startData.status?.status === 'complete') {
      closeEnrichModal();
      state.viewTarget = target; state.filter = 'all'; state.visibleLimit = PAGE_SIZE;
      await checkReviewNeeded(target);
      return;
    }
    state.enrichment = { ...state.enrichment, [target]: { status: 'enriching', current: 0, total: state.subscriptions.length, error: null } };
    syncActionButtons();
    startEnrichPolling(target);
  } catch (err) {
    closeEnrichModal();
    setErrorBanner(err.message || 'Failed to start verification.');
    showNotification(err.message || 'Failed to start verification.', 'error');
  }
}

function startEnrichPolling(target) {
  stopEnrichPolling();
  let inFlight = false;
  let consecutiveErrors = 0;
  let etaSamples = [];
  state.enrichPollTimer = setInterval(async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const res = await fetch(`/api/session/${state.sessionId}?summary=1`);
      if (res.status === 404) {
        stopEnrichPolling(); removeStorage(sessionStorage, SESSION_STORAGE_KEY); closeEnrichModal();
        const msg = 'Session expired. Please extract again.'; setErrorBanner(msg); showNotification(msg, 'error'); return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      consecutiveErrors = 0;
      const data = await readJsonSafe(res);
      state.enrichment = data.enrichment || state.enrichment;
      const status = data.enrichment?.[target];
      if (!status) return;
      if (status.status === 'complete') {
        stopEnrichPolling();
        state.viewTarget = target; state.filter = 'all'; state.visibleLimit = PAGE_SIZE;
        closeEnrichModal();
        await checkReviewNeeded(target);
      } else if (status.status === 'error') {
        stopEnrichPolling(); closeEnrichModal(); syncActionButtons();
        const msg = status.error || 'Verification failed. Please try again.';
        setErrorBanner(msg); showNotification(msg, 'error');
      } else {
        const current = Number(status.current) || 0;
        const total = Number(status.total) || 0;
        elements.enrichmentFill.style.width = `${total > 0 ? Math.round((current / total) * 100) : 0}%`;
        elements.enrichmentCount.textContent = `Processing ${current}/${total}`;
        etaSamples = updateEtaSamples(etaSamples, Date.now(), current);
        elements.enrichmentEta.textContent = formatEta(computeSmoothedEta(etaSamples, current, total));
      }
    } catch {
      consecutiveErrors++;
      if (consecutiveErrors >= MAX_POLL_ERRORS) {
        stopEnrichPolling(); closeEnrichModal(); syncActionButtons();
        const msg = 'Lost connection to server while verifying matches.';
        setErrorBanner(msg); showNotification(msg, 'error');
      }
    } finally { inFlight = false; }
  }, 1000);
}

function openImportModal() {
  elements.importFill.style.width = '0%';
  elements.importCount.textContent = 'Starting 0/0';
  if (elements.importEta) elements.importEta.textContent = 'Estimating...';
  elements.importAdded.textContent = 'Added: 0';
  elements.importSkipped.textContent = 'Skipped: 0';
  elements.importFailed.textContent = 'Failed: 0';
  elements.importAdded.classList.remove('stat-ok');
  elements.importFailed.classList.remove('stat-err');
  elements.importModal.classList.remove('hidden');
  syncBodyModalLock();
  elements.importModalTitle?.focus();
}

function closeImportModal() { elements.importModal.classList.add('hidden'); syncBodyModalLock(); }

async function startAniListImport() {
  if (!state.sessionId || state.isImporting) return;
  setErrorBanner(null); setImportBanner(null);
  state.isImporting = true; syncActionButtons(); openImportModal();
  try {
    const startRes = await fetch('/api/import/anilist', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: state.sessionId })
    });
    const startData = await readJsonSafe(startRes);
    if (!startRes.ok) {
      if (startRes.status === 401) state.anilistConnected = false;
      throw new Error(startData?.error || 'Could not start AniList import.');
    }
    startImportPolling();
  } catch (err) {
    state.isImporting = false; closeImportModal(); syncActionButtons();
    setImportBanner(err.message, 'error'); showNotification(err.message, 'error');
  }
}

function startImportPolling() {
  stopImportPolling();
  let inFlight = false;
  let consecutiveErrors = 0;
  let etaSamples = [];
  state.importPollTimer = setInterval(async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const res = await fetch(`/api/session/${state.sessionId}?summary=1`);
      if (res.status === 404) {
        stopImportPolling(); removeStorage(sessionStorage, SESSION_STORAGE_KEY);
        state.isImporting = false; closeImportModal(); syncActionButtons();
        const msg = 'Session expired during import.'; setImportBanner(msg, 'error'); showNotification(msg, 'error'); return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      consecutiveErrors = 0;
      const data = await readJsonSafe(res);
      const imp = data.import?.anilist;
      state.anilistConnected = Boolean(data.anilistConnected);
      state.importStatus = imp || state.importStatus;
      if (!imp) return;
      const current = Number(imp.current) || 0;
      const total = Number(imp.total) || 0;
      const added = Number(imp.added) || 0;
      const skipped = Number(imp.skipped) || 0;
      const failed = Number(imp.failed) || 0;
      elements.importFill.style.width = `${total > 0 ? Math.round((current / total) * 100) : 100}%`;
      elements.importCount.textContent = `Processing ${current}/${total}`;
      if (elements.importEta) {
        if (total === 0) elements.importEta.textContent = 'Almost done...';
        else { etaSamples = updateEtaSamples(etaSamples, Date.now(), current); elements.importEta.textContent = formatEta(computeSmoothedEta(etaSamples, current, total)); }
      }
      elements.importAdded.textContent = `Added: ${added}`;
      elements.importSkipped.textContent = `Skipped: ${skipped}`;
      elements.importFailed.textContent = `Failed: ${failed}`;
      elements.importAdded.classList.toggle('stat-ok', added > 0);
      elements.importFailed.classList.toggle('stat-err', failed > 0);
      if (imp.status === 'complete') {
        stopImportPolling(); state.isImporting = false; closeImportModal(); syncActionButtons();
        if (failed > 0 && added === 0 && skipped === 0) {
          const msg = `AniList import failed: Added 0, Skipped 0 existing, Failed ${failed}.`;
          setImportBanner(msg, 'error'); showNotification(msg, 'error');
        } else if (failed > 0) {
          const msg = `AniList import complete with errors: Added ${added}, Skipped ${skipped} existing, Failed ${failed}.`;
          setImportBanner(msg, 'warning'); showNotification(msg, 'warning');
        } else {
          const msg = `AniList import complete: Added ${added}, Skipped ${skipped} existing, Failed ${failed}.`;
          setImportBanner(msg, 'ok'); showNotification(msg, 'success');
        }
      } else if (imp.status === 'error') {
        stopImportPolling(); state.isImporting = false; closeImportModal(); syncActionButtons();
        const msg = `${imp.error || 'AniList import stopped.'} (Added ${added}, Skipped ${skipped}, Failed ${failed})`;
        setImportBanner(msg, 'error'); showNotification(imp.error || 'AniList import failed.', 'error');
      }
    } catch {
      consecutiveErrors++;
      if (consecutiveErrors >= MAX_POLL_ERRORS) {
        stopImportPolling(); state.isImporting = false; closeImportModal(); syncActionButtons();
        const msg = 'Lost connection to server while importing.';
        setImportBanner(msg, 'error'); showNotification(msg, 'error');
      }
    } finally { inFlight = false; }
  }, 1000);
}

async function checkReviewNeeded(target = 'mangaupdates') {
  try {
    await refreshSessionData();
    const low = state.subscriptions.map((sub, index) => ({ sub, index })).filter((it) => getSubscriptionMatchState(it.sub, target) === 'review');
    if (low.length > 0) showReviewModal(low, target);
    else finalizeEnrichment(target);
  } catch {
    showNotification('Could not load review matches. Showing current results.', 'warning');
    finalizeEnrichment(target);
  }
}

function closeReviewModal() {
  elements.reviewModal.classList.add('hidden');
  if (activeReviewKeydown) { document.removeEventListener('keydown', activeReviewKeydown); activeReviewKeydown = null; }
  elements.reviewSearch.oninput = null;
  elements.reviewSelectAllBtn.onclick = null;
  elements.reviewDeselectAllBtn.onclick = null;
  elements.reviewUncheckLowBtn.onclick = null;
  elements.reviewModalClose.onclick = null;
  elements.confirmReviewBtn.onclick = null;
  syncBodyModalLock();
  if (lastReviewFocusEl && lastReviewFocusEl !== document.body && document.contains(lastReviewFocusEl) && !lastReviewFocusEl.disabled && typeof lastReviewFocusEl.focus === 'function') {
    lastReviewFocusEl.focus();
  } else {
    (elements.step2Group?.querySelector('button:not([disabled])') || elements.startOverBtn)?.focus();
  }
  lastReviewFocusEl = null;
}

function showReviewModal(items, target = 'mangaupdates') {
  const prefix = target === 'anilist' ? 'al' : 'mu';
  const checkedState = new Map(items.map((item) => [item.index, true]));
  lastReviewFocusEl = document.activeElement;
  elements.reviewSearch.value = '';

  const updateCounters = () => {
    let kept = 0;
    for (const v of checkedState.values()) if (v) kept++;
    const rejected = items.length - kept;
    elements.reviewCounter.textContent = `Keeping ${kept} of ${items.length}`;
    elements.confirmReviewBtn.textContent = rejected > 0 ? `Confirm (Reject ${rejected})` : 'Confirm & Continue';
  };

  const renderRows = () => {
    const q = elements.reviewSearch.value.trim().toLowerCase();
    const visible = q ? items.filter(({ sub }) => `${sub.title || ''} ${sub[`${prefix}_title`] || ''}`.toLowerCase().includes(q)) : items;
    if (visible.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'review-empty';
      empty.textContent = `No items match "${elements.reviewSearch.value.trim()}".`;
      elements.reviewList.replaceChildren(empty);
      return;
    }
    const frag = document.createDocumentFragment();
    for (const item of visible) {
      const div = document.createElement('div'); div.className = 'review-item';
      const cb = document.createElement('input');
      cb.type = 'checkbox'; cb.className = 'review-checkbox'; cb.dataset.index = String(item.index);
      cb.checked = Boolean(checkedState.get(item.index));
      cb.setAttribute('aria-label', `Keep match for ${item.sub.title}`);
      cb.addEventListener('change', () => { checkedState.set(item.index, cb.checked); updateCounters(); });
      const titleCell = document.createElement('div'); titleCell.className = 'title-cell'; titleCell.title = item.sub.title || ''; titleCell.textContent = item.sub.title || '';
      const arrowCell = document.createElement('div'); arrowCell.className = 'arrow-cell'; arrowCell.textContent = '→';
      const matchCell = document.createElement('div'); matchCell.className = 'match-cell';
      const matchedTitle = item.sub[`${prefix}_title`] || '';
      const safeMatchUrl = safeHttpUrl(item.sub[`${prefix}_url`]);
      const matchLink = document.createElement(safeMatchUrl ? 'a' : 'span');
      matchLink.className = 'match-title'; matchLink.title = matchedTitle; matchLink.textContent = matchedTitle;
      if (safeMatchUrl) { matchLink.href = safeMatchUrl; matchLink.target = '_blank'; matchLink.rel = 'noopener noreferrer'; }
      const matchMeta = document.createElement('span'); matchMeta.className = 'match-meta';
      matchMeta.textContent = `${item.sub[`${prefix}_year`] || '?'} • ${formatMediaKind(target === 'anilist' ? item.sub.al_format : item.sub.mu_type)}`;
      matchCell.append(matchLink, matchMeta);
      const score = Number(item.sub[`${prefix}_score`]) || 0;
      const scoreCell = document.createElement('div'); scoreCell.className = 'score-cell';
      const scoreBadge = document.createElement('span');
      scoreBadge.className = `match-score ${score > 0.8 ? 'score-high' : score > 0.6 ? 'score-med' : 'score-low'}`;
      scoreBadge.textContent = `${Math.round(score * 100)}%`;
      scoreCell.appendChild(scoreBadge);
      if (target === 'anilist' && item.sub.al_match_type === 'fuzzy' && Math.abs(score - 0.85) < 0.001) {
        const cue = document.createElement('span'); cue.className = 'score-cue';
        cue.title = 'Multiple AniList entries shared this synonym — verify this is the right series';
        cue.textContent = 'check'; scoreCell.appendChild(cue);
      }
      div.append(cb, titleCell, arrowCell, matchCell, scoreCell);
      div.addEventListener('click', (ev) => {
        let node = ev.target;
        while (node && node !== div) {
          if (node === cb || node.tagName === 'A') return;
          node = node.parentNode;
        }
        cb.checked = !cb.checked;
        checkedState.set(item.index, cb.checked);
        updateCounters();
      });
      frag.appendChild(div);
    }
    elements.reviewList.replaceChildren(frag);
  };

  elements.reviewSearch.oninput = renderRows;
  elements.reviewSelectAllBtn.onclick = () => { for (const it of items) checkedState.set(it.index, true); updateCounters(); renderRows(); };
  elements.reviewDeselectAllBtn.onclick = () => { for (const it of items) checkedState.set(it.index, false); updateCounters(); renderRows(); };
  elements.reviewUncheckLowBtn.onclick = () => { for (const it of items) if ((Number(it.sub[`${prefix}_score`]) || 0) < 0.7) checkedState.set(it.index, false); updateCounters(); renderRows(); };
  const dismissWithoutChanges = () => { closeReviewModal(); finalizeEnrichment(target); };
  elements.reviewModalClose.onclick = dismissWithoutChanges;
  activeReviewKeydown = (e) => {
    if (e.key === 'Tab') { trapFocusInModal(elements.reviewModal, e); return; }
    if (e.key === 'Escape') {
      if (e.target === elements.reviewSearch && elements.reviewSearch.value.length > 0) {
        e.preventDefault(); elements.reviewSearch.value = ''; renderRows(); return;
      }
      e.preventDefault(); dismissWithoutChanges();
    }
  };
  document.addEventListener('keydown', activeReviewKeydown);
  elements.confirmReviewBtn.onclick = async () => {
    const rejectedIndices = [];
    for (const [idx, keep] of checkedState.entries()) if (!keep) rejectedIndices.push(idx);
    try {
      elements.confirmReviewBtn.textContent = 'Updating...'; elements.confirmReviewBtn.disabled = true;
      const response = await fetch('/api/update', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: state.sessionId, rejectedIndices, target })
      });
      const errData = await readJsonSafe(response);
      if (!response.ok) throw new Error(errData?.error || 'Failed to update selections.');
      await refreshSessionData();
      closeReviewModal();
      finalizeEnrichment(target);
    } catch (err) {
      showNotification(err.message || 'Error updating selections.', 'error');
      elements.confirmReviewBtn.disabled = false;
      updateCounters();
    }
  };
  updateCounters(); renderRows();
  elements.reviewModal.classList.remove('hidden');
  syncBodyModalLock();
  elements.reviewSearch.focus();
}

function finalizeEnrichment(target = 'mangaupdates') {
  syncActionButtons(); renderStats(); renderLibrary();
  showNotification(`${target === 'anilist' ? 'AniList' : 'MangaUpdates'} matches ready. Go ahead and check them.`, 'success');
}

function updateUIState(uiState) {
  if (uiState === 'extracting') {
    elements.extractBtn.disabled = true; elements.extractBtn.textContent = 'Extracting...';
    elements.progressContainer.classList.remove('hidden');
    elements.progressFill.style.width = '5%';
    elements.progressText.textContent = 'Starting extraction...';
  } else if (uiState === 'success') {
    elements.extractBtn.disabled = false; elements.extractBtn.textContent = 'Extract';
    elements.progressContainer.classList.add('hidden');
    elements.progressFill.style.width = '100%';
  } else {
    elements.extractBtn.disabled = false; elements.extractBtn.textContent = 'Extract';
    elements.progressContainer.classList.add('hidden');
    elements.progressFill.style.width = '0%';
  }
}

function showNotification(message, type = 'info') {
  if (!elements.toastContainer) return;
  const text = String(message ?? '').trim();
  if (!text) return;
  while (elements.toastContainer.children.length >= MAX_TOASTS) {
    const oldest = elements.toastContainer.firstElementChild;
    if (oldest._dismiss) oldest._dismiss(true); else oldest.remove();
  }
  const toast = document.createElement('div');
  const variant = ['info', 'success', 'warning', 'error'].includes(type) ? type : 'info';
  toast.className = `toast toast-${variant}`;
  toast.textContent = text;
  let autoTimer = null; let removeTimer = null; let dismissed = false;
  const dismiss = (immediate = false) => {
    if (dismissed) return;
    dismissed = true;
    if (autoTimer) clearTimeout(autoTimer);
    if (removeTimer) clearTimeout(removeTimer);
    if (immediate || prefersReducedMotion()) { toast.remove(); return; }
    toast.classList.add('leaving');
    removeTimer = setTimeout(() => toast.remove(), 220);
  };
  toast._dismiss = dismiss;
  toast.addEventListener('click', () => dismiss(false));
  elements.toastContainer.appendChild(toast);
  autoTimer = setTimeout(() => dismiss(false), variant === 'error' ? 4500 : 3000);
}
