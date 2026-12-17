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
