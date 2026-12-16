const state = {
  sessionId: null,
  subscriptions: [],
  isExtracting: false,
  scrapePollTimer: null,
  enrichPollTimer: null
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
  subscriptionsList: document.getElementById('subscriptionsList')
};

document.addEventListener('DOMContentLoaded', () => {
  setupEventListeners();
});

function setupEventListeners() {
  elements.form.addEventListener('submit', handleExtract);
  document.querySelectorAll('.btn-export').forEach((btn) => {
    btn.addEventListener('click', handleDownload);
  });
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

  try {
    state.isExtracting = true;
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
  state.scrapePollTimer = setInterval(async () => {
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
    state.isExtracting = false;
    updateUIState('success');
    displayResults();
    showNotification(`Successfully extracted ${state.subscriptions.length} subscriptions`, 'success');
  } catch (err) {
    state.isExtracting = false;
    updateUIState('error');
    setErrorBanner(err.message);
    showNotification(err.message, 'error');
  }
}

function displayResults() {
  elements.totalCount.textContent = state.subscriptions.length;
  elements.subscriptionsList.textContent = '';

  state.subscriptions.forEach((sub) => {
    elements.subscriptionsList.appendChild(createSubscriptionCard(sub));
  });

  elements.resultsSection.classList.remove('hidden');
  document.getElementById('step1Group').classList.remove('hidden');
  document.getElementById('step2Group').classList.add('hidden');

  setTimeout(() => {
    elements.resultsSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, 300);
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

async function handleDownload(e) {
  const fileFormat = e.currentTarget.dataset.file;
  if (!state.subscriptions || state.subscriptions.length === 0) {
    showNotification('No subscriptions to export.', 'error');
    return;
  }

  if (fileFormat === 'enrichment') {
    const status = await checkEnrichmentStatus('mangaupdates');
    if (status === 'complete') {
      document.getElementById('step1Group').classList.add('hidden');
      document.getElementById('step2Group').classList.remove('hidden');
      showNotification('Verification already complete!', 'success');
    } else {
      startEnrichment('mangaupdates');
    }
    return;
  }

  triggerDownload(fileFormat);
}

async function checkEnrichmentStatus(target) {
  if (!state.sessionId) return 'idle';
  try {
    const res = await fetch(`/api/session/${state.sessionId}?summary=1`);
    if (!res.ok) return 'error';
    const data = await res.json();
    return data.enrichment?.[target]?.status || 'idle';
  } catch {
    return 'error';
  }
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
  const fill = document.getElementById('enrichmentFill');
  const count = document.getElementById('enrichmentCount');
  const eta = document.getElementById('enrichmentEta');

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
  state.enrichPollTimer = setInterval(async () => {
    try {
      const res = await fetch(`/api/session/${state.sessionId}?summary=1`);
      if (!res.ok) {
        stopEnrichPolling();
        modal.classList.add('hidden');
        showNotification('Session expired. Please extract again.', 'error');
        return;
      }

      const data = await res.json();
      const status = data.enrichment?.[target];
      if (!status) return;

      if (status.status === 'complete') {
        stopEnrichPolling();
        modal.classList.add('hidden');
        await checkReviewNeeded();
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

async function checkReviewNeeded() {
  try {
    const res = await fetch(`/api/session/${state.sessionId}`);
    if (!res.ok) {
      finalizeEnrichment();
      return;
    }
    const data = await res.json();
    const subs = data.subscriptions || [];
    state.subscriptions = subs;

    const lowConfidence = subs
      .map((sub, index) => ({ sub, index }))
      .filter((item) => item.sub.mu_id && item.sub.mu_match_type !== 'exact' && item.sub.mu_score < 0.9);

    if (lowConfidence.length > 0) {
      showReviewModal(lowConfidence);
    } else {
      finalizeEnrichment();
    }
  } catch {
    finalizeEnrichment();
  }
}

function showReviewModal(items) {
  const modal = document.getElementById('reviewModal');
  const list = document.getElementById('reviewList');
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

    const safeMuUrl = safeHttpUrl(item.sub.mu_url);
    const matchLink = document.createElement(safeMuUrl ? 'a' : 'span');
    matchLink.className = 'match-title';
    matchLink.title = item.sub.mu_title || '';
    matchLink.textContent = item.sub.mu_title || '';
    if (safeMuUrl) {
      matchLink.href = safeMuUrl;
      matchLink.target = '_blank';
      matchLink.rel = 'noopener noreferrer';
    }

    const matchMeta = document.createElement('span');
    matchMeta.className = 'match-meta';
    matchMeta.textContent = `${item.sub.mu_year || '?'} • ${item.sub.mu_type || 'Manga'}`;

    matchCell.append(matchLink, matchMeta);

    const scoreCell = document.createElement('div');
    scoreCell.className = 'score-cell';
    const scoreBadge = document.createElement('span');
    const scoreClass = item.sub.mu_score > 0.8 ? 'score-high' : item.sub.mu_score > 0.6 ? 'score-med' : 'score-low';
    scoreBadge.className = `match-score ${scoreClass}`;
    scoreBadge.textContent = `${Math.round(item.sub.mu_score * 100)}%`;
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

      const res = await fetch('/api/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: state.sessionId, rejectedIndices })
      });
      if (!res.ok) throw new Error('Failed to update selections');

      modal.classList.add('hidden');
      finalizeEnrichment();
    } catch {
      showNotification('Error updating selections', 'error');
    } finally {
      confirmBtn.textContent = 'Confirm & Continue';
      confirmBtn.disabled = false;
    }
  };
}

function finalizeEnrichment() {
  document.getElementById('step1Group').classList.add('hidden');
  document.getElementById('step2Group').classList.remove('hidden');
  showNotification('Verification complete! You can now download exports.', 'success');
}
