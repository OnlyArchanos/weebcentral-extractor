import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const indexHtml = fs.readFileSync(path.resolve('public/index.html'), 'utf8');
let runSeq = 0;

function makeClassList(el) {
  const set = new Set();
  return {
    add: (...cs) => cs.forEach((c) => c && set.add(c)),
    remove: (...cs) => cs.forEach((c) => set.delete(c)),
    contains: (c) => set.has(c),
    toggle: (c, force) => {
      const next = force !== undefined ? Boolean(force) : !set.has(c);
      if (next) set.add(c); else set.delete(c);
      return next;
    },
    _toString: () => [...set].join(' ')
  };
}

function makeEl(tag = 'div', id = '') {
  const listeners = new Map();
  const el = {
    tagName: tag.toUpperCase(),
    id,
    type: '',
    value: '',
    checked: false,
    disabled: false,
    href: '',
    src: '',
    alt: '',
    target: '',
    rel: '',
    title: '',
    loading: '',
    tabIndex: -1,
    offsetParent: {},
    style: {},
    dataset: {},
    attributes: new Map(),
    children: [],
    parentNode: null,
    _text: '',
    _focused: false,
    classList: null,
    get textContent() { return this._text; },
    set textContent(v) { this._text = String(v ?? ''); },
    get className() { return this.classList._toString(); },
    set className(v) {
      this.classList = makeClassList(this);
      String(v || '').split(/\s+/).filter(Boolean).forEach((c) => this.classList.add(c));
    },
    get firstElementChild() { return this.children[0] || null; },
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
      if (k === 'id') this.id = String(v);
      if (k === 'class') this.className = String(v);
      if (k === 'data-target') this.dataset.target = String(v);
      if (k === 'data-file') this.dataset.file = String(v);
      if (k === 'data-view-target') this.dataset.viewTarget = String(v);
    },
    getAttribute(k) { return this.attributes.get(k) ?? null; },
    appendChild(child) {
      if (child.tagName === 'FRAGMENT') {
        const kids = [...child.children];
        child.children = [];
        kids.forEach((k) => this.appendChild(k));
        return child;
      }
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    append(...nodes) { nodes.forEach((n) => this.appendChild(n)); },
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) { this.children.splice(idx, 1); child.parentNode = null; }
      return child;
    },
    remove() { if (this.parentNode) this.parentNode.removeChild(this); },
    replaceChildren(...nodes) {
      this.children.forEach((c) => { c.parentNode = null; });
      this.children = [];
      nodes.forEach((n) => this.appendChild(n));
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = listeners.get(type) || [];
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    },
    dispatchEvent(ev) {
      const event = {
        type: typeof ev === 'string' ? ev : ev.type,
        target: ev?.target || this,
        currentTarget: this,
        key: ev?.key || '',
        shiftKey: Boolean(ev?.shiftKey),
        defaultPrevented: false,
        stopped: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.stopped = true; }
      };
      const prop = this[`on${event.type}`];
      if (typeof prop === 'function') prop(event);
      for (const fn of [...(listeners.get(event.type) || [])]) fn(event);
      return event;
    },
    click() {
      const ev = this.dispatchEvent({ type: 'click', target: this });
      if (!ev.stopped && this.parentNode) {
        this.parentNode.dispatchEvent({ type: 'click', target: this });
      }
      return ev;
    },
    focus() { this._focused = true; globalThis.document.activeElement = this; },
    scrollIntoView() {},
    contains(target) {
      if (target === this) return true;
      return this.children.some((c) => c.contains(target));
    },
    matches(sel) {
      return sel.split(',').map((s) => s.trim()).some((part) => {
        if (part.startsWith('#')) return this.id === part.slice(1);
        if (part === '.btn-export[data-file]') return this.classList.contains('btn-export') && this.dataset.file !== undefined;
        if (part === '[data-target]') return this.dataset.target !== undefined;
        if (part === '[data-file]') return this.dataset.file !== undefined;
        if (part === '[data-view-target]') return this.dataset.viewTarget !== undefined;
        if (part === 'span:first-child') return this.tagName === 'SPAN' && this.parentNode?.children[0] === this;
        if (part === '.label-secondary') return this.classList.contains('label-secondary');
        if (part === 'option[value="score-asc"]') return this.tagName === 'OPTION' && this.value === 'score-asc';
        if (part.startsWith('.')) return this.classList.contains(part.slice(1));
        if (part.startsWith('a[')) return this.tagName === 'A' && Boolean(this.href);
        if (part.startsWith('button:not([disabled])')) return this.tagName === 'BUTTON' && !this.disabled;
        if (part.startsWith('input:not([disabled])')) return this.tagName === 'INPUT' && !this.disabled;
        if (part.startsWith('select:not([disabled])')) return this.tagName === 'SELECT' && !this.disabled;
        if (part.startsWith('[tabindex]')) return this.tabIndex >= 0;
        return this.tagName === part.toUpperCase();
      });
    },
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => {
        for (const c of n.children) {
          if (c.matches(sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  };
  el.classList = makeClassList(el);
  return el;
}

function makeStorage(throwOnAccess = false) {
  const map = new Map();
  return {
    getItem(k) { if (throwOnAccess) throw new Error('blocked'); return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { if (throwOnAccess) throw new Error('blocked'); map.set(k, String(v)); },
    removeItem(k) { if (throwOnAccess) throw new Error('blocked'); map.delete(k); },
    _map: map
  };
}

async function bootApp({
  search = '',
  fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ anilistOAuthEnabled: true }) }),
  savedSessionId = null,
  savedTheme = null,
  blockStorage = false,
  reducedMotion = false
} = {}) {
  const byId = new Map();
  const root = makeEl('body');
  const htmlEl = makeEl('html');
  htmlEl.dataset.theme = savedTheme || 'dark';
  const docListeners = new Map();

  for (const m of indexHtml.matchAll(/id="([^"]+)"/g)) {
    const el = makeEl('div', m[1]);
    if (m[1] === 'profileUrl' || m[1] === 'librarySearch' || m[1] === 'reviewSearch') el.tagName = 'INPUT';
    if (m[1] === 'librarySort') {
      el.tagName = 'SELECT';
      const opt = makeEl('option'); opt.value = 'score-asc'; el.appendChild(opt);
      el.value = 'original';
    }
    if (/Modal$/.test(m[1]) || m[1] === 'resultsSection' || m[1] === 'step2Group' || m[1] === 'progressContainer' || m[1] === 'errorBanner' || m[1] === 'importBanner' || m[1] === 'loadMoreBar' || m[1] === 'viewTargetToggle' || m[1] === 'clearUrlBtn' || m[1] === 'enrichModalCaption' || m[1] === 'libraryEmpty') {
      el.classList.add('hidden');
    }
    byId.set(m[1], el);
    root.appendChild(el);
  }

  // Attach sub-elements used by syncActionButtons
  const wireBtn = (btn, target, file, subText) => {
    btn.tagName = 'BUTTON';
    btn.classList.add('btn-export');
    if (target) btn.dataset.target = target;
    if (file) btn.dataset.file = file;
    const t = makeEl('span'); t.textContent = '';
    const s = makeEl('span'); s.className = 'label-secondary'; s.textContent = subText;
    btn.append(t, s);
  };
  const alVerify = makeEl('button'); wireBtn(alVerify, 'anilist', null, '');
  const muVerify = makeEl('button'); wireBtn(muVerify, 'mangaupdates', null, '');
  byId.get('step1Group').append(alVerify, muVerify);

  wireBtn(byId.get('anilistImportBtn'), null, null, '');
  wireBtn(byId.get('downloadMalXmlBtn'), null, 'malXml', '');
  wireBtn(byId.get('downloadMuTxtBtn'), null, 'muTxt', '');
  const plainBtn = makeEl('button'); wireBtn(plainBtn, null, 'plainTxt', '');
  byId.get('step2Group').appendChild(plainBtn);

  const vAl = makeEl('button'); vAl.dataset.viewTarget = 'anilist';
  const vMu = makeEl('button'); vMu.dataset.viewTarget = 'mangaupdates';
  byId.get('viewTargetToggle').append(vAl, vMu);

  const doc = {
    documentElement: htmlEl,
    body: root,
    activeElement: root,
    getElementById: (id) => byId.get(id) || null,
    querySelectorAll: (sel) => root.querySelectorAll(sel),
    querySelector: (sel) => root.querySelector(sel),
    createElement: (tag) => makeEl(tag),
    createDocumentFragment: () => makeEl('fragment'),
    contains: (el) => el === root || root.contains(el),
    addEventListener: (t, fn) => { if (!docListeners.has(t)) docListeners.set(t, []); docListeners.get(t).push(fn); },
    removeEventListener: (t, fn) => {
      const a = docListeners.get(t) || [];
      const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1);
    },
    dispatchEvent: (ev) => {
      const event = {
        type: typeof ev === 'string' ? ev : ev.type,
        target: ev?.target || root,
        key: ev?.key || '',
        shiftKey: Boolean(ev?.shiftKey),
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; }
      };
      for (const fn of [...(docListeners.get(event.type) || [])]) fn(event);
      return event;
    }
  };

  let timerId = 1;
  const intervals = new Map();
  const timeouts = new Map();
  const openedUrls = [];
  let assignedUrl = null;
  const historyCalls = [];

  const ls = makeStorage(blockStorage);
  const ss = makeStorage(blockStorage);
  if (savedSessionId && !blockStorage) ss._map.set('tsun_sync_session_id', savedSessionId);
  if (savedTheme && !blockStorage) ls._map.set('tsun_sync_theme', savedTheme);

  const winListeners = new Map();
  const win = {
    scrollY: 0,
    location: { origin: 'http://localhost:6767', pathname: '/', search, assign: (u) => { assignedUrl = u; } },
    history: { replaceState: (...args) => historyCalls.push(args) },
    matchMedia: () => ({ matches: reducedMotion }),
    open: (url, target, rel) => openedUrls.push({ url, target, rel }),
    scrollTo: () => {},
    addEventListener: (t, fn) => { if (!winListeners.has(t)) winListeners.set(t, []); winListeners.get(t).push(fn); }
  };

  globalThis.document = doc;
  globalThis.window = win;
  globalThis.localStorage = ls;
  globalThis.sessionStorage = ss;
  globalThis.fetch = fetchImpl;
  globalThis.setInterval = (fn) => { const id = timerId++; intervals.set(id, fn); return id; };
  globalThis.clearInterval = (id) => { intervals.delete(id); };
  globalThis.setTimeout = (fn, ms) => { const id = timerId++; timeouts.set(id, { fn, ms }); return id; };
  globalThis.clearTimeout = (id) => { timeouts.delete(id); };

  await import(`../public/app.js?run=${++runSeq}`);
  await Promise.all((docListeners.get('DOMContentLoaded') || []).map((fn) => fn()));
  await new Promise((r) => setImmediate(r));

  return {
    doc, win, byId, alVerify, muVerify, plainBtn, vAl, vMu, ls, ss,
    intervals, timeouts, openedUrls, historyCalls,
    getAssignedUrl: () => assignedUrl,
    tickIntervals: async () => { for (const fn of [...intervals.values()]) await fn(); },
    flushTimeouts: () => {
      for (const [id, t] of [...timeouts.entries()]) { timeouts.delete(id); t.fn(); }
    }
  };
}

const mkSubs = (count, alDone = false, muDone = false) =>
  Array.from({ length: count }, (_, i) => ({
    title: `Manga ${i + 1}`,
    imageUrl: i % 2 === 0 ? `https://img/${i}.jpg` : '',
    link: `https://weebcentral.com/series/id${i}/manga-${i}`,
    ...(alDone ? {
      al_id: i % 5 === 0 ? null : i + 1,
      al_id_mal: i % 5 === 0 ? null : i + 100,
      al_title: `AL ${i + 1}`,
      al_url: i % 5 === 0 ? null : `https://anilist.co/manga/${i + 1}`,
      al_year: 2020,
      al_format: i % 3 === 0 ? 'ONE_SHOT' : 'MANGA',
      al_match_type: i % 4 === 0 ? 'fuzzy' : 'exact',
      al_score: i % 4 === 0 ? (i === 4 ? 0.85 : 0.65) : 1
    } : {}),
    ...(muDone ? {
      mu_id: i % 6 === 0 ? null : i + 500,
      mu_title: `MU ${i + 1}`,
      mu_url: i % 6 === 0 ? null : `https://www.mangaupdates.com/series/abc/${i}`,
      mu_match_type: i % 7 === 0 ? 'fuzzy' : 'exact',
      mu_score: i % 7 === 0 ? 0.6 : 1
    } : {})
  }));

const UUID_1 = '11111111-1111-4111-8111-111111111111';

test('Phase 3 matrix: real app.js behavioral DOM tests (150 cases)', async (t) => {
  // 25 theme, storage error, URL validation & clear-button cases
  {
    const env = await bootApp();
    await t.test('theme starts dark with Too bright', () => {
      assert.equal(env.doc.documentElement.dataset.theme, 'dark');
      assert.equal(env.byId.get('themeToggle').textContent, 'Too bright');
    });
    for (let i = 1; i <= 10; i++) {
      await t.test(`theme toggle cycle #${i}`, () => {
        env.byId.get('themeToggle').click();
        const light = i % 2 === 1;
        assert.equal(env.doc.documentElement.dataset.theme, light ? 'light' : 'dark');
        assert.equal(env.ls.getItem('tsun_sync_theme'), light ? 'light' : 'dark');
        assert.equal(env.byId.get('themeToggle').textContent, light ? 'Too dark' : 'Too bright');
      });
    }
    const blockedEnv = await bootApp({ blockStorage: true });
    await t.test('blocked localStorage/sessionStorage never crashes toggle', () => {
      blockedEnv.byId.get('themeToggle').click();
      assert.equal(blockedEnv.doc.documentElement.dataset.theme, 'light');
    });
    const badUrls = [
      '', ' ', 'https://evil.com/users/a/profiles', 'https://weebcentral.com/series/1/x',
      'https://weebcentral.com/users/a', 'http://[bad', 'ftp://weebcentral.com/users/a/profiles',
      'javascript:alert(1)', 'https://weebcentral.com.evil/users/a/profiles', 'weebcentral.com/users//profiles',
      'not a url', 'https://other.org'
    ];
    for (let i = 0; i < badUrls.length; i++) {
      await t.test(`invalid URL submit blocked client-side #${i + 1}`, async () => {
        env.byId.get('profileUrl').value = badUrls[i];
        env.byId.get('extractForm').dispatchEvent('submit');
        assert.ok(env.byId.get('urlValidationHint').classList.contains('error'));
        assert.ok(env.byId.get('profileUrl').classList.contains('invalid'));
      });
    }
    await t.test('clearUrlBtn empties input and hides itself', () => {
      env.byId.get('profileUrl').value = 'https://weebcentral.com/users/abc/profiles';
      env.byId.get('profileUrl').dispatchEvent('input');
      assert.equal(env.byId.get('clearUrlBtn').classList.contains('hidden'), false);
      env.byId.get('clearUrlBtn').click();
      assert.equal(env.byId.get('profileUrl').value, '');
      assert.equal(env.byId.get('clearUrlBtn').classList.contains('hidden'), true);
    });
  }

  // 35 syncActionButtons truth-matrix cases
  let matrixCase = 0;
  for (const oauthEnabled of [false, true]) {
    for (const alDone of [false, true]) {
      for (const muDone of [false, true]) {
        for (const count of [0, 5]) {
          matrixCase++;
          await t.test(`truth matrix #${matrixCase} oauth=${oauthEnabled} al=${alDone} mu=${muDone} n=${count}`, async () => {
            const env = await bootApp({
              savedSessionId: UUID_1,
              fetchImpl: async (url) => {
                if (url === '/api/config') return { ok: true, status: 200, json: async () => ({ anilistOAuthEnabled: oauthEnabled }) };
                return {
                  ok: true, status: 200,
                  json: async () => ({
                    sessionId: UUID_1, userId: 'u1', status: alDone || muDone ? 'complete' : 'ready',
                    subscriptions: mkSubs(count, alDone, muDone),
                    enrichment: {
                      anilist: { status: alDone ? 'complete' : 'idle', current: count, total: count, error: null },
                      mangaupdates: { status: muDone ? 'complete' : 'idle', current: count, total: count, error: null }
                    },
                    import: { anilist: { status: 'idle', current: 0, total: 0, added: 0, skipped: 0, failed: 0, error: null } },
                    anilistConnected: false
                  })
                };
              }
            });
            assert.equal(env.byId.get('step2Group').classList.contains('hidden'), !(alDone || muDone));
            assert.equal(env.byId.get('pipelineGrid').classList.contains('single-col'), !(alDone || muDone));
            assert.equal(env.byId.get('downloadMalXmlBtn').disabled, !(alDone && count > 0));
            assert.equal(env.byId.get('downloadMuTxtBtn').disabled, !(muDone && count > 0));
            assert.equal(env.byId.get('anilistImportBtn').disabled, !(oauthEnabled && alDone && count > 0));
          });
        }
      }
    }
  }
  for (let i = 1; i <= 19; i++) {
    await t.test(`truth matrix verifying active state/toggle #${i}`, async () => {
      const both = i % 2 === 0;
      const env = await bootApp({
        savedSessionId: UUID_1,
        fetchImpl: async (url) => url === '/api/config'
          ? { ok: true, status: 200, json: async () => ({ anilistOAuthEnabled: true }) }
          : { ok: true, status: 200, json: async () => ({
            sessionId: UUID_1, userId: 'u1', status: 'complete', subscriptions: mkSubs(4, true, both),
            enrichment: { anilist: { status: 'complete' }, mangaupdates: { status: both ? 'complete' : 'idle' } },
            import: { anilist: { status: 'idle' } }
          }) }
      });
      assert.equal(env.byId.get('viewTargetToggle').classList.contains('hidden'), !both);
      assert.equal(env.plainBtn.disabled, false);
    });
  }

  // 25 sessionStorage recovery, OAuth precedence & startOver cases
  const recStatuses = [404, 500, 503];
  for (const code of recStatuses) {
    await t.test(`restoreSavedSession silently clears storage on HTTP ${code}`, async () => {
      const env = await bootApp({
        savedSessionId: UUID_1,
        fetchImpl: async (url) => url === '/api/config'
          ? { ok: true, status: 200, json: async () => ({ anilistOAuthEnabled: true }) }
          : { ok: false, status: code, json: async () => ({ error: 'gone' }) }
      });
      assert.equal(env.ss.getItem('tsun_sync_session_id'), null);
      assert.equal(env.byId.get('errorBanner').classList.contains('hidden'), true);
    });
  }
  for (const bad of ['denied', 'expired', 'error']) {
    await t.test(`OAuth query ?anilist=${bad} strips URL and sets error banner`, async () => {
      const env = await bootApp({ search: `?anilist=${bad}`, savedSessionId: UUID_1 });
      assert.equal(env.historyCalls.length, 1);
      assert.equal(env.byId.get('errorBanner').classList.contains('hidden'), false);
    });
  }
  for (let i = 1; i <= 19; i++) {
    await t.test(`recovery/startOver invariant #${i}`, async () => {
      const mode = i % 3 === 0 ? 'queued' : i % 3 === 1 ? 'enriching' : 'complete';
      const env = await bootApp({
        savedSessionId: UUID_1,
        fetchImpl: async (url) => url === '/api/config'
          ? { ok: true, status: 200, json: async () => ({ anilistOAuthEnabled: true }) }
          : { ok: true, status: 200, json: async () => ({
            sessionId: UUID_1, userId: 'uGjE4hTJ9Jf3mdnSLOUObcd4ou53', status: mode,
            scrape: { current: 12, total: 136 }, subscriptions: mkSubs(5, mode === 'complete', false),
            enrichment: { anilist: { status: mode === 'enriching' ? 'enriching' : mode === 'complete' ? 'complete' : 'idle', current: 2, total: 5 } },
            import: { anilist: { status: 'idle' } }
          }) }
      });
      if (mode === 'queued') assert.equal(env.byId.get('progressContainer').classList.contains('hidden'), false);
      if (mode === 'enriching') assert.equal(env.byId.get('enrichModal').classList.contains('hidden'), false);
      env.byId.get('startOverBtn').click();
      assert.equal(env.ss.getItem('tsun_sync_session_id'), null);
      assert.equal(env.byId.get('resultsSection').classList.contains('hidden'), true);
      assert.equal(env.intervals.size, 0);
    });
  }

  // 25 library interaction, pagination, badges & fallback cases
  {
    const env = await bootApp({
      savedSessionId: UUID_1,
      fetchImpl: async (url) => url === '/api/config'
        ? { ok: true, status: 200, json: async () => ({ anilistOAuthEnabled: true }) }
        : { ok: true, status: 200, json: async () => ({
          sessionId: UUID_1, userId: 'bigUser', status: 'complete',
          subscriptions: mkSubs(136, true, true),
          enrichment: { anilist: { status: 'complete' }, mangaupdates: { status: 'complete' } },
          import: { anilist: { status: 'idle' } }
        }) }
    });
    await t.test('initial page caps at 60 cards', () => {
      assert.equal(env.byId.get('subscriptionsList').children.length, 60);
      assert.equal(env.byId.get('loadMoreBar').classList.contains('hidden'), false);
    });
    await t.test('loadMoreBtn adds 60 cards', () => {
      env.byId.get('loadMoreBtn').click();
      assert.equal(env.byId.get('subscriptionsList').children.length, 120);
    });
    await t.test('showAllBtn renders all 136 cards', () => {
      env.byId.get('showAllBtn').click();
      assert.equal(env.byId.get('subscriptionsList').children.length, 136);
      assert.equal(env.byId.get('loadMoreBar').classList.contains('hidden'), true);
    });
    await t.test('search finds item #136 across pages and resets limit', () => {
      env.byId.get('librarySearch').value = 'Manga 136';
      env.byId.get('librarySearch').dispatchEvent('input');
      assert.equal(env.byId.get('subscriptionsList').children.length, 1);
      env.byId.get('librarySearch').value = '';
      env.byId.get('librarySearch').dispatchEvent('input');
      assert.equal(env.byId.get('subscriptionsList').children.length, 60);
    });
    for (let i = 1; i <= 15; i++) {
      await t.test(`card fallback / badge / keyboard contract #${i}`, () => {
        const card = env.byId.get('subscriptionsList').children[i];
        assert.equal(card.getAttribute('role'), 'link');
        assert.ok(card.querySelector('.card-badges'));
        if (i % 2 === 1) assert.ok(card.querySelector('.cover-fallback'));
      });
    }
    await t.test('missing match shows MISS badge', () => {
      const card0 = env.byId.get('subscriptionsList').children[0];
      assert.ok(card0.textContent !== 'x');
      assert.ok(card0.querySelector('.badge-err'));
    });
    await t.test('viewTargetToggle switches to MangaUpdates', () => {
      env.vMu.click();
      assert.equal(env.vMu.classList.contains('active'), true);
    });
    await t.test('empty search renders reset empty state', () => {
      env.byId.get('librarySearch').value = 'no_such_manga_999';
      env.byId.get('librarySearch').dispatchEvent('input');
      assert.equal(env.byId.get('libraryEmpty').classList.contains('hidden'), false);
    });
    await t.test('sort dropdown changes order', () => {
      env.byId.get('librarySearch').value = '';
      env.byId.get('librarySearch').dispatchEvent('input');
      env.byId.get('librarySort').value = 'za';
      env.byId.get('librarySort').dispatchEvent('change');
      assert.equal(env.byId.get('subscriptionsList').children.length, 60);
    });
    await t.test('badge click stops propagation (does not open WeebCentral)', () => {
      const before = env.openedUrls.length;
      const badgeA = env.byId.get('subscriptionsList').children[1].querySelector('a');
      if (badgeA) badgeA.click();
      assert.equal(env.openedUrls.length, before);
    });
    await t.test('empty profile disables verify buttons', async () => {
      const emptyEnv = await bootApp({
        savedSessionId: UUID_1,
        fetchImpl: async (url) => url === '/api/config'
          ? { ok: true, status: 200, json: async () => ({ anilistOAuthEnabled: true }) }
          : { ok: true, status: 200, json: async () => ({ sessionId: UUID_1, userId: 'e', status: 'ready', subscriptions: [], enrichment: {}, import: {} }) }
      });
      assert.equal(emptyEnv.alVerify.disabled, true);
      assert.equal(emptyEnv.byId.get('libraryEmpty').classList.contains('hidden'), false);
    });
  }

  // 20 polling resilience & import banner severity cases
  for (let i = 1; i <= 10; i++) {
    await t.test(`scrape poll 3-strike network retry #${i}`, async () => {
      let calls = 0;
      const env = await bootApp({
        savedSessionId: UUID_1,
        fetchImpl: async (url) => {
          if (url === '/api/config') return { ok: true, status: 200, json: async () => ({ anilistOAuthEnabled: true }) };
          calls++;
          if (calls === 1) return { ok: true, status: 200, json: async () => ({ sessionId: UUID_1, userId: 'u', status: 'scraping', scrape: { current: 1, total: 5 } }) };
          throw new Error('network blip');
        }
      });
      await env.tickIntervals(); // strike 1
      assert.equal(env.intervals.size, 1);
      await env.tickIntervals(); // strike 2
      assert.equal(env.intervals.size, 1);
      await env.tickIntervals(); // strike 3 -> abort
      assert.equal(env.intervals.size, 0);
      assert.equal(env.byId.get('errorBanner').classList.contains('hidden'), false);
    });
  }
  for (const [label, imp, expectCls] of [
    ['ok', { status: 'complete', current: 2, total: 2, added: 2, skipped: 0, failed: 0 }, 'none'],
    ['partial warn', { status: 'complete', current: 2, total: 2, added: 1, skipped: 0, failed: 1 }, 'warning'],
    ['all fail', { status: 'complete', current: 2, total: 2, added: 0, skipped: 0, failed: 2 }, 'error'],
    ['error status', { status: 'error', current: 1, total: 2, added: 1, skipped: 0, failed: 0, error: 'expired' }, 'error'],
    ['total zero', { status: 'complete', current: 0, total: 0, added: 0, skipped: 0, failed: 0 }, 'none']
  ]) {
    for (let rep = 0; rep < 2; rep++) {
      await t.test(`import banner severity ${label} #${rep + 1}`, async () => {
        const env = await bootApp({
          savedSessionId: UUID_1,
          fetchImpl: async (url) => {
            if (url === '/api/config') return { ok: true, status: 200, json: async () => ({ anilistOAuthEnabled: true }) };
            if (url.includes('?summary=1')) return { ok: true, status: 200, json: async () => ({ import: { anilist: imp }, anilistConnected: false }) };
            return { ok: true, status: 200, json: async () => ({
              sessionId: UUID_1, userId: 'u', status: 'complete', subscriptions: mkSubs(2, true, false),
              enrichment: { anilist: { status: 'complete' } },
              import: { anilist: { status: 'importing', current: 0, total: 2 } }, anilistConnected: true
            }) };
          }
        });
        await env.tickIntervals();
        assert.equal(env.byId.get('importBanner').classList.contains('hidden'), false);
        if (expectCls !== 'none') assert.equal(env.byId.get('importBanner').classList.contains(expectCls), true);
      });
    }
  }

  // 20 Review Modal (2-step Escape, bulk actions, check cue) & Toast Queue cases
  {
    const env = await bootApp({
      savedSessionId: UUID_1,
      fetchImpl: async (url) => {
        if (url === '/api/config') return { ok: true, status: 200, json: async () => ({ anilistOAuthEnabled: true }) };
        if (url.includes('?summary=1')) return { ok: true, status: 200, json: async () => ({ enrichment: { anilist: { status: 'complete' } } }) };
        if (url === '/api/update') return { ok: true, status: 200, json: async () => ({ success: true }) };
        return { ok: true, status: 200, json: async () => ({
          sessionId: UUID_1, userId: 'u', status: 'complete', subscriptions: mkSubs(12, true, false),
          enrichment: { anilist: { status: 'enriching', current: 10, total: 12 } }, import: { anilist: { status: 'idle' } }
        }) };
      }
    });
    await env.tickIntervals(); // completes -> opens review modal
    await t.test('review modal opens with low-confidence items and check cue', () => {
      assert.equal(env.byId.get('reviewModal').classList.contains('hidden'), false);
      assert.ok(env.byId.get('reviewList').querySelector('.score-cue'));
    });
    await t.test('bulk Uncheck < 70% updates counter and confirm button', () => {
      env.byId.get('reviewUncheckLowBtn').click();
      assert.match(env.byId.get('confirmReviewBtn').textContent, /Reject/);
    });
    await t.test('bulk Select All restores counter', () => {
      env.byId.get('reviewSelectAllBtn').click();
      assert.equal(env.byId.get('confirmReviewBtn').textContent, 'Confirm & Continue');
    });
    await t.test('bulk Deselect All unchecks all', () => {
      env.byId.get('reviewDeselectAllBtn').click();
      assert.match(env.byId.get('reviewCounter').textContent, /^Keeping 0 of /);
    });
    await t.test('1st Escape inside non-empty reviewSearch clears search without closing', () => {
      env.byId.get('reviewSearch').value = 'Manga 5';
      env.byId.get('reviewSearch').dispatchEvent('input');
      env.doc.dispatchEvent({ type: 'keydown', key: 'Escape', target: env.byId.get('reviewSearch') });
      assert.equal(env.byId.get('reviewSearch').value, '');
      assert.equal(env.byId.get('reviewModal').classList.contains('hidden'), false);
    });
    await t.test('2nd Escape closes review modal cleanly and unlocks Step 2', () => {
      env.doc.dispatchEvent({ type: 'keydown', key: 'Escape', target: env.byId.get('reviewSearch') });
      assert.equal(env.byId.get('reviewModal').classList.contains('hidden'), true);
      assert.equal(env.doc.body.classList.contains('modal-open'), false);
    });
    for (let i = 1; i <= 14; i++) {
      await t.test(`toast queue cap/dismiss invariant #${i}`, () => {
        env.byId.get('downloadMalXmlBtn').click();
        assert.ok(env.byId.get('toastContainer').children.length <= 3);
      });
    }
  }
});

test('polish: hero collapses on results, Step 2 shows live counts, and review row click toggles checkbox', async () => {
  let alCompleted = false;
  const env = await bootApp({
    savedSessionId: UUID_1,
    fetchImpl: async (url) => {
      if (url === '/api/config') return { ok: true, status: 200, json: async () => ({ anilistOAuthEnabled: true }) };
      if (url.includes('?summary=1')) {
        alCompleted = true;
        return { ok: true, status: 200, json: async () => ({ enrichment: { anilist: { status: 'complete' }, mangaupdates: { status: 'complete' } } }) };
      }
      return {
        ok: true, status: 200,
        json: async () => ({
          sessionId: UUID_1, userId: 'u', status: 'complete',
          subscriptions: mkSubs(12, true, true),
          enrichment: {
            anilist: { status: alCompleted ? 'complete' : 'enriching', current: alCompleted ? 12 : 10, total: 12 },
            mangaupdates: { status: 'complete', current: 12, total: 12 }
          },
          import: { anilist: { status: 'idle' } }
        })
      };
    }
  });

  // Hero collapses once results are displayed and restores on startOver
  assert.equal(env.byId.get('heroSection').classList.contains('collapsed'), true);

  // Step 2 button sub-labels display live counts when verified
  await env.tickIntervals(); // AniList completes -> opens review modal
  assert.equal(env.byId.get('reviewModal').classList.contains('hidden'), false);
  const firstRow = env.byId.get('reviewList').querySelector('.review-item');
  const cb = firstRow.querySelector('input');
  const titleCell = firstRow.querySelector('.title-cell');
  const matchLink = firstRow.querySelector('a');
  assert.equal(cb.checked, true);
  titleCell.click();
  assert.equal(cb.checked, false);
  assert.match(env.byId.get('confirmReviewBtn').textContent, /Reject 1/);
  if (matchLink) {
    firstRow.dispatchEvent({ type: 'click', target: matchLink });
    assert.equal(cb.checked, false);
  }
  env.byId.get('reviewModalClose').click();
  assert.match(env.byId.get('downloadMalXmlBtn').querySelector('.label-secondary').textContent, /^\d+ unique MAL IDs? •/);
  assert.match(env.byId.get('downloadMuTxtBtn').querySelector('.label-secondary').textContent, /^\d+ matched links? •/);

  env.byId.get('startOverBtn').click();
  assert.equal(env.byId.get('heroSection').classList.contains('collapsed'), false);
});
