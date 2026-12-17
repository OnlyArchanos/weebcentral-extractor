const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const state = {
  sessionId: null,
  subscriptions: [],
  enrichment: {},
  anilistConnected: false,
  anilistOAuthEnabled: false,
  isExtracting: false,
  isImporting: false,
  scrapePollTimer: null,
  enrichPollTimer: null,
  importPollTimer: null
};

const elements = {
  form: document.getElementById('extractForm'),
  urlInput: document.getElementById('profileUrl'),
  extractBtn: document.getElementById('extractBtn'),
  progressContainer: document.getElementById('progressContainer'),
  progressFill: document.getElementById('progressFill'),
  progressText: document.getElementById('progressText'),
  errorBanner: document.getElementById('errorBanner'),
  resultsSection: document.getElementById('resultsSection'),
  totalCount: document.getElementById('totalCount'),
  subscriptionsList: document.getElementById('subscriptionsList'),
  step1Group: document.getElementById('step1Group'),
  step2Group: document.getElementById('step2Group'),
  anilistImportBtn: document.getElementById('anilistImportBtn'),
  downloadMalXmlBtn: document.getElementById('downloadMalXmlBtn'),
  downloadMuTxtBtn: document.getElementById('downloadMuTxtBtn'),
  importBanner: document.getElementById('importBanner')
};

document.addEventListener('DOMContentLoaded', async () => {
  setupEventListeners();
  await loadConfig();
  await handleInitialQueryParams();
});

function setupEventListeners() {
  elements.form.addEventListener('submit', handleExtract);
  document.querySelectorAll('[data-target]').forEach((btn) => {
    btn.addEventListener('click', handleVerifyClick);
  });
  document.querySelectorAll('.btn-export[data-file]').forEach((btn) => {
    btn.addEventListener('click', handleDownload);
  });
  if (elements.anilistImportBtn) {
    elements.anilistImportBtn.addEventListener('click', handleAniListImportClick);
  }
}

async function loadConfig() {
  try {
    const res = await fetch('/api/config');
    const cfg = await readJsonSafe(res);
    if (res.ok) {
      state.anilistOAuthEnabled = Boolean(cfg.anilistOAuthEnabled);
    }
  } catch {
    state.anilistOAuthEnabled = false;
  }
  syncActionButtons();
}

async function handleInitialQueryParams() {
  const params = new URLSearchParams(window.location.search);
  const sessionIdParam = params.get('sessionId');
  const anilistParam = params.get('anilist');

  if (sessionIdParam || anilistParam) {
    window.history.replaceState({}, '', window.location.pathname);
  }

  if (sessionIdParam && UUID_RE.test(sessionIdParam)) {
    await restoreSessionAfterOAuth(sessionIdParam, anilistParam);
  } else if (anilistParam === 'expired') {
    setErrorBanner('Your AniList login expired or was already used. Please try again.');
  } else if (anilistParam === 'error' || anilistParam === 'denied') {
    setErrorBanner('AniList authorization did not complete. Please extract or try again.');
  }
}

async function restoreSessionAfterOAuth(sessionId, anilistParam) {
  try {
    const res = await fetch(`/api/session/${sessionId}`);
    const data = await readJsonSafe(res);
    if (!res.ok) {
      throw new Error(data?.error || 'Your session expired during AniList sign-in. Please extract again.');
    }

    state.sessionId = data.sessionId || sessionId;
    state.subscriptions = data.subscriptions || [];
    state.enrichment = data.enrichment || {};
    state.anilistConnected = Boolean(data.anilistConnected);

    updateUIState('success');
    displayResults(true);
    syncActionButtons();

    if (anilistParam === 'connected') {
      await startAniListImport();
    } else if (anilistParam === 'denied') {
      setErrorBanner('AniList authorization was cancelled.');
    } else if (anilistParam === 'expired') {
      setErrorBanner('AniList authorization expired. Click Import Directly to AniList to try again.');
    } else if (anilistParam === 'error') {
      setErrorBanner('Could not complete AniList sign-in. Please try again.');
    }
  } catch (err) {
    setErrorBanner(err.message);
    showNotification(err.message, 'error');
  }
}

function safeHttpUrl(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = new URL(raw, window.location.origin);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
  } catch {
    return null;
  }
  return null;
}

async function readJsonSafe(res) {
  try {
    const data = await res.json();
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

function setErrorBanner(message) {
  if (!elements.errorBanner) return;
  if (!message) {
    elements.errorBanner.textContent = '';
    elements.errorBanner.classList.add('hidden');
    return;
  }
  elements.errorBanner.textContent = message;
  elements.errorBanner.classList.remove('hidden');
}

function setImportBanner(message, isError = false) {
  if (!elements.importBanner) return;
  if (!message) {
    elements.importBanner.textContent = '';
    elements.importBanner.classList.add('hidden');
    elements.importBanner.classList.remove('error');
    return;
  }
  elements.importBanner.textContent = message;
  elements.importBanner.classList.remove('hidden');
  elements.importBanner.classList.toggle('error', isError);
}

function stopScrapePolling() {
  if (state.scrapePollTimer) {
    clearInterval(state.scrapePollTimer);
    state.scrapePollTimer = null;
  }
}

function stopEnrichPolling() {
  if (state.enrichPollTimer) {
    clearInterval(state.enrichPollTimer);
    state.enrichPollTimer = null;
  }
}

function stopImportPolling() {
  if (state.importPollTimer) {
    clearInterval(state.importPollTimer);
    state.importPollTimer = null;
  }
}

function syncActionButtons() {
  const alComplete = state.enrichment?.anilist?.status === 'complete';
  const muComplete = state.enrichment?.mangaupdates?.status === 'complete';
  const alMatchCount = state.subscriptions.filter((s) => Number.isInteger(s.al_id) && s.al_id > 0).length;

  document.querySelectorAll('[data-target]').forEach((btn) => {
    const target = btn.dataset.target;
    const done = state.enrichment?.[target]?.status === 'complete';
    btn.classList.toggle('verified', done);
    const titleSpan = btn.querySelector('span:first-child');
    if (titleSpan) {
      const baseLabel = target === 'anilist' ? 'Verify with AniList' : 'Verify with MangaUpdates';
      titleSpan.textContent = done ? `✓ ${baseLabel} (Verified)` : baseLabel;
    }
  });

  if (alComplete || muComplete) {
    elements.step2Group?.classList.remove('hidden');
  } else {
    elements.step2Group?.classList.add('hidden');
  }

  if (elements.downloadMalXmlBtn) {
    elements.downloadMalXmlBtn.disabled = !alComplete;
  }
  if (elements.downloadMuTxtBtn) {
    elements.downloadMuTxtBtn.disabled = !muComplete;
  }
  if (elements.anilistImportBtn) {
    const subLabel = elements.anilistImportBtn.querySelector('.label-secondary');
    if (!state.anilistOAuthEnabled) {
      elements.anilistImportBtn.disabled = true;
      if (subLabel) subLabel.textContent = 'OAuth not configured on server';
    } else if (!alComplete) {
      elements.anilistImportBtn.disabled = true;
      if (subLabel) subLabel.textContent = 'Run Verify with AniList first';
    } else if (alMatchCount === 0) {
      elements.anilistImportBtn.disabled = true;
      if (subLabel) subLabel.textContent = '0 matched AniList titles to import';
    } else {
      elements.anilistImportBtn.disabled = state.isImporting;
      if (subLabel) subLabel.textContent = `1-Click OAuth • ${alMatchCount} ready (skip existing)`;
    }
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
    const pct = Math.min(95, Math.max(10, Math.round((current / total) * 100)));
    elements.progressFill.style.width = `${pct}%`;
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
  const profileUrl = elements.urlInput.value.trim();
  if (!profileUrl) {
    setErrorBanner('Please enter a valid WeebCentral profile URL.');
    showNotification('Please enter a valid WeebCentral profile URL', 'error');
    return;
  }

  const profilePattern = /^(https?:\/\/)?(www\.)?weebcentral\.com\/users\/[A-Za-z0-9_-]+\/profiles(\/.*)?(\?.*)?(#.*)?$/i;
  if (!profilePattern.test(profileUrl)) {
    const msg = 'Invalid URL. Expected format: https://weebcentral.com/users/{id}/profiles';
    setErrorBanner(msg);
    showNotification(msg, 'error');
    return;
  }

  stopScrapePolling();
  stopEnrichPolling();
  stopImportPolling();

  try {
    state.isExtracting = true;
    state.enrichment = {};
    state.anilistConnected = false;
    updateUIState('extracting');

    const response = await fetch('/api/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileUrl })
    });
    const data = await readJsonSafe(response);

    if (!response.ok) {
      throw new Error(data?.error || `Extraction failed (HTTP ${response.status})`);
    }

    state.sessionId = data.sessionId;
    startScrapePolling(data.sessionId);
  } catch (error) {
    setErrorBanner(error.message);
    showNotification(error.message, 'error');
    updateUIState('error');
    state.isExtracting = false;
  }
}

function startScrapePolling(sessionId) {
  stopScrapePolling();
  let inFlight = false;
  state.scrapePollTimer = setInterval(async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const res = await fetch(`/api/session/${sessionId}?summary=1`);
      if (!res.ok) {
        stopScrapePolling();
        state.isExtracting = false;
        updateUIState('error');
        const msg = 'Session expired or not found. Please extract again.';
        setErrorBanner(msg);
        showNotification(msg, 'error');
        return;
      }

      const data = await res.json();
      if (data.status === 'queued' || data.status === 'scraping') {
        setExtractProgress(data);
      } else if (data.status === 'ready' || data.status === 'complete') {
        stopScrapePolling();
        await loadCompletedSession(sessionId);
      } else if (data.status === 'error') {
        stopScrapePolling();
        state.isExtracting = false;
        updateUIState('error');
        const msg = data.error || 'Extraction failed.';
        setErrorBanner(msg);
        showNotification(msg, 'error');
      }
    } catch {
      stopScrapePolling();
      state.isExtracting = false;
      updateUIState('error');
      const msg = 'Lost connection to server while checking progress.';
      setErrorBanner(msg);
      showNotification(msg, 'error');
    } finally {
      inFlight = false;
    }
  }, 1000);
}

async function loadCompletedSession(sessionId) {
  try {
    const res = await fetch(`/api/session/${sessionId}`);
    if (!res.ok) {
      const errData = await readJsonSafe(res);
      throw new Error(errData?.error || `Failed to load extracted subscriptions (HTTP ${res.status}).`);
    }
    const sessionData = await res.json();
    state.subscriptions = sessionData.subscriptions || [];
    state.enrichment = sessionData.enrichment || {};
    state.anilistConnected = Boolean(sessionData.anilistConnected);
    state.isExtracting = false;
    updateUIState('success');
    displayResults(false);
    syncActionButtons();
    showNotification(`Successfully extracted ${state.subscriptions.length} subscriptions`, 'success');
  } catch (err) {
    state.isExtracting = false;
    updateUIState('error');
    setErrorBanner(err.message);
    showNotification(err.message, 'error');
  }
}

function displayResults(skipScroll = false) {
  elements.totalCount.textContent = state.subscriptions.length;
  elements.subscriptionsList.textContent = '';

  state.subscriptions.forEach((sub) => {
    elements.subscriptionsList.appendChild(createSubscriptionCard(sub));
  });

  elements.resultsSection.classList.remove('hidden');
  elements.step1Group.classList.remove('hidden');
  syncActionButtons();

  if (!skipScroll) {
    setTimeout(() => {
      elements.resultsSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 300);
  }
}

function createSubscriptionCard(subscription) {
  const card = document.createElement('div');
  card.className = 'subscription-card';

  const safeImg = safeHttpUrl(subscription.imageUrl);
  if (safeImg) {
    const img = document.createElement('img');
    img.className = 'subscription-image';
    img.src = safeImg;
    img.alt = subscription.title;
    img.loading = 'lazy';
    img.onerror = () => { img.style.display = 'none'; };
    card.appendChild(img);
  }

  const info = document.createElement('div');
  info.className = 'subscription-info';

  const title = document.createElement('div');
  title.className = 'subscription-title';
  title.textContent = subscription.title;

  info.appendChild(title);
  card.appendChild(info);

  const safeLink = safeHttpUrl(subscription.link);
  if (safeLink) {
    card.style.cursor = 'pointer';
    card.addEventListener('click', () => {
      window.open(safeLink, '_blank', 'noopener,noreferrer');
    });
  }

  return card;
}

async function handleVerifyClick(e) {
  const target = e.currentTarget.dataset.target;
  if (!state.subscriptions || state.subscriptions.length === 0) {
    showNotification('No subscriptions to verify.', 'error');
    return;
  }

  const status = await checkEnrichmentStatus(target);
  if (status === 'complete') {
    await refreshSessionData();
    syncActionButtons();
    showNotification(`${target === 'anilist' ? 'AniList' : 'MangaUpdates'} verification already complete!`, 'success');
    return;
  }
  await startEnrichment(target);
}

function handleDownload(e) {
  const fileFormat = e.currentTarget.dataset.file;
  if (!fileFormat || !state.subscriptions || state.subscriptions.length === 0) {
    showNotification('No subscriptions to export.', 'error');
    return;
  }
  triggerDownload(fileFormat);
}

async function handleAniListImportClick() {
  if (state.isImporting || !state.sessionId) return;
  if (state.anilistConnected) {
    await startAniListImport();
    return;
  }
  window.location.assign(`/api/auth/anilist/login?sessionId=${encodeURIComponent(state.sessionId)}`);
}

async function checkEnrichmentStatus(target) {
  if (!state.sessionId) return 'idle';
  try {
    const res = await fetch(`/api/session/${state.sessionId}?summary=1`);
    if (!res.ok) return 'error';
    const data = await res.json();
    state.enrichment = data.enrichment || state.enrichment;
    return data.enrichment?.[target]?.status || 'idle';
  } catch {
    return 'error';
  }
}

async function refreshSessionData() {
  if (!state.sessionId) return null;
  const res = await fetch(`/api/session/${state.sessionId}`);
  const data = await readJsonSafe(res);
  if (res.ok && data.subscriptions) {
    state.subscriptions = data.subscriptions;
    state.enrichment = data.enrichment || state.enrichment;
    state.anilistConnected = Boolean(data.anilistConnected);
  }
  return data;
}

function triggerDownload(format) {
  if (!state.sessionId) {
    showNotification('Session expired. Please extract again.', 'error');
    return;
  }
  const link = document.createElement('a');
  link.href = `/api/download/${state.sessionId}/${format}`;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  showNotification('Download started', 'success');
}

async function startEnrichment(target) {
  const modal = document.getElementById('enrichModal');
  const desc = document.getElementById('enrichModalDesc');
  const fill = document.getElementById('enrichmentFill');
  const count = document.getElementById('enrichmentCount');
  const eta = document.getElementById('enrichmentEta');

  if (desc) {
    desc.textContent =
      target === 'anilist'
        ? 'Finding best matches on AniList (resolving AniList & MAL IDs).'
        : 'Finding best matches on MangaUpdates.';
  }

  fill.style.width = '0%';
  count.textContent = 'Starting...';
  eta.textContent = 'Please wait...';
  modal.classList.remove('hidden');

  try {
    if (!state.sessionId) throw new Error('No active session');

    const startRes = await fetch('/api/enrich', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: state.sessionId, target })
    });
    const startData = await readJsonSafe(startRes);
    if (!startRes.ok) {
      throw new Error(startData?.error || `Failed to start enrichment (HTTP ${startRes.status})`);
    }

    startEnrichPolling(target, modal, fill, count, eta);
  } catch (err) {
    modal.classList.add('hidden');
    showNotification(err.message || 'Failed to start enrichment', 'error');
  }
}

function startEnrichPolling(target, modal, fill, count, eta) {
  stopEnrichPolling();
  let inFlight = false;
  state.enrichPollTimer = setInterval(async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const res = await fetch(`/api/session/${state.sessionId}?summary=1`);
      if (!res.ok) {
        stopEnrichPolling();
        modal.classList.add('hidden');
        showNotification('Session expired. Please extract again.', 'error');
        return;
      }

      const data = await res.json();
      state.enrichment = data.enrichment || state.enrichment;
      const status = data.enrichment?.[target];
      if (!status) return;

      if (status.status === 'complete') {
        stopEnrichPolling();
        modal.classList.add('hidden');
        await checkReviewNeeded(target);
      } else if (status.status === 'error') {
        stopEnrichPolling();
        modal.classList.add('hidden');
        showNotification(status.error || 'Verification failed. Please try again.', 'error');
      } else {
        const percent = status.total > 0 ? Math.round((status.current / status.total) * 100) : 0;
        fill.style.width = `${percent}%`;
        count.textContent = `Processing ${status.current}/${status.total}`;
        eta.textContent = 'Please wait...';
      }
    } catch {
      stopEnrichPolling();
      modal.classList.add('hidden');
      showNotification('Lost connection to server.', 'error');
    } finally {
      inFlight = false;
    }
  }, 1000);
}

async function startAniListImport() {
  if (state.isImporting || !state.sessionId) return;
  const modal = document.getElementById('importModal');
  const fill = document.getElementById('importFill');
  const count = document.getElementById('importCount');
  const addedEl = document.getElementById('importAdded');
  const skippedEl = document.getElementById('importSkipped');
  const failedEl = document.getElementById('importFailed');

  state.isImporting = true;
  syncActionButtons();
  setErrorBanner(null);
  setImportBanner(null);

  fill.style.width = '0%';
  count.textContent = 'Connecting...';
  addedEl.textContent = 'Added: 0';
  skippedEl.textContent = 'Skipped: 0';
  failedEl.textContent = 'Failed: 0';
  modal.classList.remove('hidden');

  try {
    const startRes = await fetch('/api/import/anilist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: state.sessionId })
    });
    const startData = await readJsonSafe(startRes);
    if (!startRes.ok) {
      throw new Error(startData?.error || `Failed to start AniList import (HTTP ${startRes.status})`);
    }
    startImportPolling(modal, fill, count, addedEl, skippedEl, failedEl);
  } catch (err) {
    state.isImporting = false;
    state.anilistConnected = false;
    syncActionButtons();
    modal.classList.add('hidden');
    setImportBanner(err.message, true);
    showNotification(err.message, 'error');
  }
}

function startImportPolling(modal, fill, count, addedEl, skippedEl, failedEl) {
  stopImportPolling();
  let inFlight = false;
  state.importPollTimer = setInterval(async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const res = await fetch(`/api/session/${state.sessionId}?summary=1`);
      if (!res.ok) {
        stopImportPolling();
        state.isImporting = false;
        syncActionButtons();
        modal.classList.add('hidden');
        setImportBanner('Session expired during import.', true);
        return;
      }

      const data = await res.json();
      const imp = data.import?.anilist;
      state.anilistConnected = Boolean(data.anilistConnected);
      if (!imp) return;

      const percent = imp.total > 0 ? Math.round((imp.current / imp.total) * 100) : 100;
      fill.style.width = `${percent}%`;
      count.textContent = `Processing ${imp.current}/${imp.total}`;
      addedEl.textContent = `Added: ${imp.added || 0}`;
      skippedEl.textContent = `Skipped: ${imp.skipped || 0}`;
      failedEl.textContent = `Failed: ${imp.failed || 0}`;

      if (imp.status === 'complete') {
        stopImportPolling();
        state.isImporting = false;
        syncActionButtons();
        modal.classList.add('hidden');
        const msg = `AniList import complete: Added ${imp.added}, Skipped ${imp.skipped} existing, Failed ${imp.failed}.`;
        setImportBanner(msg, false);
        showNotification(msg, 'success');
      } else if (imp.status === 'error') {
        stopImportPolling();
        state.isImporting = false;
        syncActionButtons();
        modal.classList.add('hidden');
        const msg = `${imp.error || 'AniList import stopped.'} (Added ${imp.added || 0}, Skipped ${imp.skipped || 0}, Failed ${imp.failed || 0})`;
        setImportBanner(msg, true);
        showNotification(imp.error || 'AniList import failed', 'error');
      }
    } catch {
      stopImportPolling();
      state.isImporting = false;
      syncActionButtons();
      modal.classList.add('hidden');
      setImportBanner('Lost connection to server while importing.', true);
    } finally {
      inFlight = false;
    }
  }, 1000);
}

function updateUIState(uiState) {
  if (uiState === 'extracting') {
    elements.extractBtn.disabled = true;
    elements.extractBtn.textContent = 'Extracting...';
    elements.progressContainer.classList.remove('hidden');
    elements.progressFill.style.width = '5%';
    elements.progressText.textContent = 'Starting extraction...';
  } else if (uiState === 'success') {
    elements.extractBtn.disabled = false;
    elements.extractBtn.textContent = 'Extract';
    elements.progressContainer.classList.add('hidden');
    elements.progressFill.style.width = '100%';
  } else {
    elements.extractBtn.disabled = false;
    elements.extractBtn.textContent = 'Extract';
    elements.progressContainer.classList.add('hidden');
  }
}

function showNotification(message, type = 'info') {
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.textContent = message;

  const bgColor = type === 'success' ? '#ffffff' : type === 'error' ? '#ff4444' : type === 'warning' ? '#ffaa00' : '#ffffff';
  const textColor = type === 'success' || type === 'info' ? '#0a0a0a' : '#ffffff';

  Object.assign(toast.style, {
    position: 'fixed',
    bottom: '2rem',
    right: '2rem',
    padding: '1rem 1.5rem',
    background: bgColor,
    color: textColor,
    borderRadius: '6px',
    fontSize: '0.875rem',
    fontWeight: '500',
    zIndex: '1000',
    transform: 'translateY(100px)',
    opacity: '0',
    transition: 'all 0.3s ease',
    maxWidth: '400px'
  });

  document.body.appendChild(toast);
  setTimeout(() => {
    toast.style.transform = 'translateY(0)';
    toast.style.opacity = '1';
  }, 10);
  setTimeout(() => {
    toast.style.transform = 'translateY(100px)';
    toast.style.opacity = '0';
    setTimeout(() => toast.remove(), 300);
  }, 3000);
}

async function checkReviewNeeded(target = 'mangaupdates') {
  try {
    const data = await refreshSessionData();
    const subs = data?.subscriptions || state.subscriptions || [];
    const prefix = target === 'anilist' ? 'al' : 'mu';

    const lowConfidence = subs
      .map((sub, index) => ({ sub, index }))
      .filter((item) => {
        const id = item.sub[`${prefix}_id`];
        const matchType = item.sub[`${prefix}_match_type`];
        const score = item.sub[`${prefix}_score`];
        return id && matchType !== 'exact' && score < 0.9;
      });

    if (lowConfidence.length > 0) {
      showReviewModal(lowConfidence, target);
    } else {
      finalizeEnrichment(target);
    }
  } catch {
    finalizeEnrichment(target);
  }
}

function showReviewModal(items, target = 'mangaupdates') {
  const modal = document.getElementById('reviewModal');
  const list = document.getElementById('reviewList');
  const prefix = target === 'anilist' ? 'al' : 'mu';
  list.textContent = '';

  items.forEach((item) => {
    const div = document.createElement('div');
    div.className = 'review-item';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'review-checkbox';
    checkbox.dataset.index = String(item.index);
    checkbox.checked = true;

    const titleCell = document.createElement('div');
    titleCell.className = 'title-cell';
    titleCell.title = item.sub.title;
    titleCell.textContent = item.sub.title;

    const arrowCell = document.createElement('div');
    arrowCell.className = 'arrow-cell';
    arrowCell.textContent = '→';

    const matchCell = document.createElement('div');
    matchCell.className = 'match-cell';

    const matchedTitle = item.sub[`${prefix}_title`] || '';
    const safeMatchUrl = safeHttpUrl(item.sub[`${prefix}_url`]);
    const matchLink = document.createElement(safeMatchUrl ? 'a' : 'span');
    matchLink.className = 'match-title';
    matchLink.title = matchedTitle;
    matchLink.textContent = matchedTitle;
    if (safeMatchUrl) {
      matchLink.href = safeMatchUrl;
      matchLink.target = '_blank';
      matchLink.rel = 'noopener noreferrer';
    }

    const year = item.sub[`${prefix}_year`] || '?';
    const kind = (target === 'anilist' ? item.sub.al_format : item.sub.mu_type) || 'Manga';
    const matchMeta = document.createElement('span');
    matchMeta.className = 'match-meta';
    matchMeta.textContent = `${year} • ${kind}`;

    matchCell.append(matchLink, matchMeta);

    const score = item.sub[`${prefix}_score`] || 0;
    const scoreCell = document.createElement('div');
    scoreCell.className = 'score-cell';
    const scoreBadge = document.createElement('span');
    const scoreClass = score > 0.8 ? 'score-high' : score > 0.6 ? 'score-med' : 'score-low';
    scoreBadge.className = `match-score ${scoreClass}`;
    scoreBadge.textContent = `${Math.round(score * 100)}%`;
    scoreCell.appendChild(scoreBadge);

    div.append(checkbox, titleCell, arrowCell, matchCell, scoreCell);
    list.appendChild(div);
  });

  modal.classList.remove('hidden');

  const confirmBtn = document.getElementById('confirmReviewBtn');
  confirmBtn.onclick = async () => {
    const rejectedIndices = [];
    list.querySelectorAll('.review-checkbox').forEach((cb) => {
      if (!cb.checked) rejectedIndices.push(Number(cb.dataset.index));
    });

    try {
      confirmBtn.textContent = 'Updating...';
      confirmBtn.disabled = true;

      const response = await fetch('/api/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: state.sessionId, rejectedIndices, target })
      });
      const errData = await readJsonSafe(response);
      if (!response.ok) throw new Error(errData?.error || 'Failed to update selections');

      await refreshSessionData();
      modal.classList.add('hidden');
      finalizeEnrichment(target);
    } catch {
      showNotification('Error updating selections', 'error');
    } finally {
      confirmBtn.textContent = 'Confirm & Continue';
      confirmBtn.disabled = false;
    }
  };
}

function finalizeEnrichment(target = 'mangaupdates') {
  syncActionButtons();
  const label = target === 'anilist' ? 'AniList' : 'MangaUpdates';
  showNotification(`${label} verification complete! Ready to import or download.`, 'success');
}
