import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const appJs = fs.readFileSync(path.resolve('public/app.js'), 'utf8');
const indexHtml = fs.readFileSync(path.resolve('public/index.html'), 'utf8');
const stylesCss = fs.readFileSync(path.resolve('public/styles.css'), 'utf8');

test('frontend uses XSS-safe DOM APIs, persistent error banner, and safe external URLs', () => {
  assert.equal(appJs.includes('div.innerHTML'), false);
  assert.ok(appJs.includes('safeHttpUrl('));
  assert.ok(appJs.includes('noopener,noreferrer'));
  assert.ok(appJs.includes('?summary=1'));
  assert.equal(appJs.includes('/api/job/'), false);
  assert.ok(indexHtml.includes('id="errorBanner"'));
  assert.ok(stylesCss.includes('.error-banner'));
});

test('index.html uses rel="noopener noreferrer" on all external target="_blank" links', () => {
  const blankMatches = indexHtml.match(/target="_blank"/g) || [];
  const relMatches = indexHtml.match(/rel="noopener noreferrer"/g) || [];
  assert.ok(blankMatches.length >= 3);
  assert.equal(relMatches.length, blankMatches.length);
});

test('frontend uses readJsonSafe instead of unguarded response.json() / startRes.json() before .ok checks', () => {
  assert.ok(appJs.includes('async function readJsonSafe('));
  assert.ok(appJs.includes('readJsonSafe(response)'));
  assert.ok(appJs.includes('readJsonSafe(startRes)'));
  assert.equal(appJs.includes('await response.json()'), false);
  assert.equal(appJs.includes('await startRes.json()'), false);
});

test('frontend includes AniList dual verification, MAL XML button, OAuth redirect handling, and import modal safely', () => {
  for (const id of [
    'id="anilistImportBtn"',
    'id="downloadMalXmlBtn"',
    'id="downloadMuTxtBtn"',
    'id="importModal"',
    'id="importBanner"',
    'data-target="mangaupdates"',
    'data-target="anilist"'
  ]) {
    assert.ok(indexHtml.includes(id), `Missing ${id} in public/index.html`);
  }
  for (const sym of [
    '/api/config',
    '/api/auth/anilist/login',
    '/api/import/anilist',
    'history.replaceState',
    'readJsonSafe('
  ]) {
    assert.ok(appJs.includes(sym), `Missing ${sym} in public/app.js`);
  }
  assert.equal(/\binnerHTML\b/.test(appJs), false);
});

test('Phase 4 matrix: frontend DOM contracts, security rules, and docs/gitignore checks (25 cases)', async (t) => {
  const readme = fs.readFileSync(path.resolve('README.md'), 'utf8');
  const gitignore = fs.readFileSync(path.resolve('.gitignore'), 'utf8');

  const htmlIds = [
    'id="step1Group"', 'id="step2Group"', 'id="anilistImportBtn"', 'id="downloadMalXmlBtn"',
    'id="downloadMuTxtBtn"', 'id="importModal"', 'id="importFill"', 'id="importCount"',
    'id="importAdded"', 'id="importSkipped"', 'id="importFailed"', 'id="importBanner"',
    'id="enrichModalDesc"', 'https://anilist.co', 'https://myanimelist.net/import.php',
    'https://mangafire.to/user/list/import', 'https://comix.to/user/bookmarks?tab=import'
  ];
  for (const needle of htmlIds) {
    await t.test(`index.html contains ${needle}`, () => assert.ok(indexHtml.includes(needle)));
  }

  for (const rule of ['.verify-grid', '.btn-export.verified', '.import-banner', '.import-stats', '.guide-header.anilist']) {
    await t.test(`styles.css defines ${rule}`, () => assert.ok(stylesCss.includes(rule)));
  }

  await t.test('.gitignore ignores cache_anilist.json', () => assert.ok(gitignore.includes('cache_anilist.json')));
  await t.test('README documents ANILIST_CLIENT_ID and ANILIST_REDIRECT_URI', () => {
    assert.ok(readme.includes('ANILIST_CLIENT_ID'));
    assert.ok(readme.includes('ANILIST_REDIRECT_URI'));
  });
  await t.test('app.js scopes downloads to .btn-export[data-file]', () => {
    assert.ok(appJs.includes('.btn-export[data-file]'));
    assert.ok(appJs.includes('syncActionButtons()'));
  });
});

test('Phase 2 matrix: HTML IDs, CSS token parity, hex-leak audit, ARIA, and cleanup (125 cases)', async (t) => {
  // 35 ID presence + uniqueness checks
  const requiredIds = [
    'siteHeader', 'themeToggle', 'extractForm', 'profileUrl', 'clearUrlBtn',
    'urlValidationHint', 'extractBtn', 'progressContainer', 'progressFill', 'progressText',
    'errorBanner', 'errorBannerText', 'errorBannerClose', 'resultsSection', 'profileIdBadge',
    'startOverBtn', 'statsStrip', 'totalCount', 'pipeStepVerify', 'pipeStepExport',
    'pipelineGrid', 'step1Group', 'step2Group', 'anilistImportBtn', 'downloadMalXmlBtn',
    'downloadMuTxtBtn', 'importBanner', 'libraryControls', 'librarySearch', 'filterChips',
    'viewTargetToggle', 'librarySort', 'libraryMetaCount', 'subscriptionsList', 'libraryEmpty'
  ];
  for (const id of requiredIds) {
    await t.test(`unique id="${id}"`, () => {
      const hits = indexHtml.match(new RegExp(`id="${id}"`, 'g')) || [];
      assert.equal(hits.length, 1, `Expected 1 occurrence of id="${id}", found ${hits.length}`);
    });
  }

  // 30 CSS custom property parity & undefined var() checks
  const rootMatch = stylesCss.match(/:root\s*\{([^}]+)\}/);
  const lightMatch = stylesCss.match(/\[data-theme="light"\]\s*\{([^}]+)\}/);
  assert.ok(rootMatch && lightMatch);
  const rootProps = new Set([...rootMatch[1].matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]));
  const lightProps = new Set([...lightMatch[1].matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]));
  const themeTokens = [
    '--bg', '--surface', '--surface2', '--border', '--text', '--muted', '--accent',
    '--accent2', '--accent-ink', '--danger', '--blush', '--ok-bg', '--ok-fg',
    '--ok-border', '--warn-bg', '--warn-fg', '--warn-border', '--err-bg', '--err-fg',
    '--err-border', '--overlay-bg', '--card-shadow', '--header-shadow'
  ];
  for (const tok of themeTokens) {
    await t.test(`token parity ${tok}`, () => {
      assert.ok(rootProps.has(tok), `Missing ${tok} in :root`);
      assert.ok(lightProps.has(tok), `Missing ${tok} in [data-theme="light"]`);
    });
  }
  const usedVars = [...new Set([...stylesCss.matchAll(/var\((--[a-z0-9-]+)\)/gi)].map((m) => m[1]))];
  for (let i = 0; i < 7; i++) {
    const v = usedVars[i];
    await t.test(`used var resolves (${v})`, () => {
      assert.ok(rootProps.has(v), `Undefined CSS var: ${v}`);
    });
  }
  assert.ok(usedVars.every((v) => rootProps.has(v)), `Undefined vars: ${usedVars.filter((v) => !rootProps.has(v))}`);

  // 25 component-block hex-leak checks (zero hexes outside :root / [data-theme="light"])
  const cssAfterTokens = stylesCss.slice(stylesCss.indexOf('*, *::before'));
  const sections = [
    '/* Header */', '/* Hero */', '/* Buttons */', '/* Progress & Banners */',
    '/* Shared Section Widths */', '/* Stats Strip */', '/* Pipeline */',
    '/* Divider & Guides & Footer */', '/* Library Toolbar & Chips */',
    '/* Poster Grid & Cards */', '/* Empty & Load More */', '/* Modals */',
    '/* Review Modal */', '/* Toasts */', '/* Scrollbar & Keyframes */',
    '/* Responsive & Reduced Motion */'
  ];
  for (const marker of sections) {
    await t.test(`section exists & zero hex leaks: ${marker}`, () => {
      const start = cssAfterTokens.indexOf(marker);
      assert.ok(start >= 0, `Missing marker ${marker}`);
      const next = cssAfterTokens.indexOf('\n/* ', start + marker.length);
      const slice = next >= 0 ? cssAfterTokens.slice(start, next) : cssAfterTokens.slice(start);
      assert.deepEqual(slice.match(/#[0-9a-fA-F]{3,8}\b/g) || [], []);
    });
  }
  const requiredClasses = [
    '.cover-fallback', '.cover-monogram', '.badge-ok', '.badge-warn', '.badge-err',
    '.toast-container', '.import-banner.warning', 'body.modal-open', '.score-cue'
  ];
  for (const cls of requiredClasses) {
    await t.test(`class defined: ${cls}`, () => assert.ok(stylesCss.includes(cls)));
  }

  // 20 ARIA, link & inline hygiene checks
  const ariaChecks = [
    () => assert.equal(/<style[\s>]/i.test(indexHtml), false),
    () => assert.equal(/\son[a-z]+=/i.test(indexHtml), false),
    () => assert.ok(indexHtml.includes('tsun_sync_theme')),
    () => assert.ok(indexHtml.includes('<script type="module" src="app.js"></script>')),
    () => assert.equal((indexHtml.match(/<script\b/gi) || []).length, 2),
    () => assert.ok(indexHtml.includes('Cormorant+Garamond')),
    () => assert.ok(indexHtml.includes('DM+Mono')),
    () => assert.equal((indexHtml.match(/target="_blank"/g) || []).length, 4),
    () => assert.equal((indexHtml.match(/rel="noopener noreferrer"/g) || []).length, 4),
    () => {
      const dialogs = indexHtml.match(/<div[^>]*role="dialog"[^>]*>/g) || [];
      assert.equal(dialogs.length, 3);
      for (const d of dialogs) {
        assert.ok(d.includes('aria-modal="true"'));
        const m = d.match(/aria-labelledby="([^"]+)"/);
        assert.ok(m && indexHtml.includes(`id="${m[1]}"`));
      }
    },
    () => assert.ok(indexHtml.includes('aria-describedby="urlValidationHint"')),
    () => assert.ok(indexHtml.includes('for="profileUrl"')),
    () => assert.ok(indexHtml.includes('id="loadMoreBar"')),
    () => assert.ok(indexHtml.includes('id="loadMoreBtn"')),
    () => assert.ok(indexHtml.includes('id="showAllBtn"')),
    () => assert.ok(indexHtml.includes('id="reviewSearch"')),
    () => assert.ok(indexHtml.includes('id="reviewSelectAllBtn"')),
    () => assert.ok(indexHtml.includes('id="reviewDeselectAllBtn"')),
    () => assert.ok(indexHtml.includes('id="reviewUncheckLowBtn"')),
    () => assert.ok(indexHtml.includes('id="toastContainer"'))
  ];
  for (let i = 0; i < ariaChecks.length; i++) {
    await t.test(`aria/link hygiene #${i + 1}`, ariaChecks[i]);
  }

  // 15 responsive, motion, keyframe & legacy cleanup checks
  const miscChecks = [
    () => assert.ok(stylesCss.includes('@media (min-width: 1400px)')),
    () => assert.ok(stylesCss.includes('@media (max-width: 768px)')),
    () => assert.ok(stylesCss.includes('@media (max-width: 640px)')),
    () => assert.ok(stylesCss.includes('@media (max-width: 420px)')),
    () => assert.ok(stylesCss.includes('prefers-reduced-motion')),
    () => assert.ok(stylesCss.includes(':focus-visible')),
    () => assert.ok(stylesCss.includes('grid-template-areas')),
    () => assert.ok(stylesCss.includes('tabular-nums')),
    () => assert.equal(stylesCss.includes('.export-grid'), false),
    () => assert.equal(stylesCss.includes('.guide-header.mangafire'), false),
    () => assert.ok(stylesCss.includes('.guide-header.anilist')),
    () => assert.ok(stylesCss.includes('@keyframes fadeUp')),
    () => assert.ok(stylesCss.includes('@keyframes cardEnter')),
    () => assert.ok(stylesCss.includes('@keyframes modalPop')),
    () => assert.ok(stylesCss.includes('@keyframes notifOut'))
  ];
  for (let i = 0; i < miscChecks.length; i++) {
    await t.test(`responsive/cleanup #${i + 1}`, miscChecks[i]);
  }
});
