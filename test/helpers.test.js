import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PAGE_SIZE,
  REVIEW_SCORE_THRESHOLD,
  PROFILE_PATH_RE,
  VALID_TARGETS,
  VALID_FILTERS,
  VALID_SORTS,
  isValidProfileUrlInput,
  getCoverMonogram,
  truncateUserId,
  formatMediaKind,
  getSubscriptionMatchState,
  resolveActiveViewTarget,
  computeLibraryStats,
  filterAndSortSubscriptions,
  updateEtaSamples,
  computeSmoothedEta,
  formatEta
} from '../public/helpers.js';

test('Task 1.1: constants match spec', () => {
  assert.equal(PAGE_SIZE, 60);
  assert.equal(REVIEW_SCORE_THRESHOLD, 0.9);
  assert.ok(PROFILE_PATH_RE instanceof RegExp);
  assert.deepEqual(VALID_TARGETS, ['anilist', 'mangaupdates']);
  assert.deepEqual(VALID_FILTERS, ['all', 'matched', 'review', 'unmatched', 'mal']);
  assert.deepEqual(VALID_SORTS, ['original', 'az', 'za', 'score-asc']);
});

test('Task 1.1: isValidProfileUrlInput validates WeebCentral profile URLs', () => {
  assert.deepEqual(isValidProfileUrlInput('https://weebcentral.com/users/abc_123-Z/profiles'), {
    ok: true,
    userId: 'abc_123-Z',
    normalizedUrl: 'https://weebcentral.com/users/abc_123-Z/profiles',
    reason: null
  });
  assert.equal(isValidProfileUrlInput('weebcentral.com/users/u1/profiles?tab=wall').ok, true);
  assert.equal(isValidProfileUrlInput('').ok, false);
  assert.equal(isValidProfileUrlInput('https://weebcentral.com.evil.com/users/u1/profiles').ok, false);
  assert.equal(isValidProfileUrlInput('https://weebcentral.com/users/u1').ok, false);
  assert.equal(isValidProfileUrlInput('http://[bad').ok, false);
});

test('Task 1.1: getCoverMonogram, truncateUserId, and formatMediaKind handle edge cases', () => {
  assert.equal(getCoverMonogram('  "xxxHOLIC"'), 'X');
  assert.equal(getCoverMonogram('20th Century Boys'), '2');
  assert.equal(getCoverMonogram('東京喰種'), '?');
  assert.equal(truncateUserId(''), '');
  assert.equal(truncateUserId('1234567890123456'), '1234567890123456');
  assert.equal(truncateUserId('uGjE4hTJ9Jf3mdnSLOUObcd4ou53'), 'uGjE4hTJ…ou53');
  assert.equal(formatMediaKind('ONE_SHOT'), 'One Shot');
  assert.equal(formatMediaKind('LIGHT_NOVEL'), 'Light Novel');
  assert.equal(formatMediaKind(null), 'Manga');
});

test('Task 1.2: getSubscriptionMatchState and resolveActiveViewTarget classify accurately', () => {
  assert.equal(getSubscriptionMatchState({ al_id: 10 }, 'invalid'), 'pending');
  assert.equal(getSubscriptionMatchState({ title: 'A' }, 'anilist'), 'pending');
  assert.equal(getSubscriptionMatchState({ al_id: null }, 'anilist'), 'unmatched');
  assert.equal(getSubscriptionMatchState({ al_id: 0 }, 'anilist'), 'unmatched');
  assert.equal(getSubscriptionMatchState({ al_id: 30002, al_match_type: 'exact', al_score: 1 }, 'anilist'), 'matched');
  assert.equal(getSubscriptionMatchState({ al_id: 100, al_match_type: 'fuzzy', al_score: 0.9 }, 'anilist'), 'matched');
  assert.equal(getSubscriptionMatchState({ al_id: 85814, al_match_type: 'fuzzy', al_score: 0.85 }, 'anilist'), 'review');
  assert.equal(getSubscriptionMatchState({ al_id: 99, al_match_type: 'fuzzy', al_score: undefined }, 'anilist'), 'review');

  const both = { anilist: { status: 'complete' }, mangaupdates: { status: 'complete' } };
  const muOnly = { anilist: { status: 'idle' }, mangaupdates: { status: 'complete' } };
  assert.equal(resolveActiveViewTarget(both, null), 'anilist');
  assert.equal(resolveActiveViewTarget(both, 'mangaupdates'), 'mangaupdates');
  assert.equal(resolveActiveViewTarget(muOnly, 'anilist'), 'mangaupdates');
  assert.equal(resolveActiveViewTarget({}, 'anilist'), null);
});

test('Task 1.2: computeLibraryStats separates unique MAL IDs and keeps invariant', () => {
  const subs = [
    { title: 'Berserk', al_id: 30002, al_id_mal: 2, al_match_type: 'exact', al_score: 1, mu_id: 1, mu_match_type: 'exact', mu_score: 1 },
    { title: 'Berserk Alt', al_id: 30002, al_id_mal: 2, al_match_type: 'fuzzy', al_score: 0.95, mu_id: 2, mu_match_type: 'fuzzy', mu_score: 0.7 },
    { title: 'Re:Zero', al_id: 85814, al_id_mal: 80719, al_match_type: 'fuzzy', al_score: 0.85, mu_id: null, mu_match_type: 'none', mu_score: 0 },
    { title: 'Missed', al_id: null, al_id_mal: null, al_match_type: 'none', al_score: 0, mu_id: null, mu_match_type: 'none', mu_score: 0 }
  ];
  const st = computeLibraryStats(subs, { anilist: { status: 'complete' }, mangaupdates: { status: 'complete' } }, 'anilist');
  assert.equal(st.alMatchedIds, 3);
  assert.equal(st.alMalUnique, 2);
  assert.equal(st.alMalEntries, 3);
  assert.equal(st.activeMatched, 2);
  assert.equal(st.activeReview, 1);
  assert.equal(st.activeUnmatched, 1);
  assert.equal(st.activeMatched + st.activeReview + st.activeUnmatched, st.total);
});

test('Task 1.2: filterAndSortSubscriptions handles queries, chips, sorts, and immutability', () => {
  const subs = [
    { title: 'Zebra', al_title: 'Alpha Match', al_id: 1, al_id_mal: 10, al_match_type: 'fuzzy', al_score: 0.72 },
    { title: 'alpha', mu_title: 'Gamma MU', al_id: 2, al_id_mal: null, al_match_type: 'exact', al_score: 1 },
    { title: 'Middle', al_id: null, al_id_mal: null, al_match_type: 'none', al_score: 0 },
    { title: 'Beta', al_id: 3, al_id_mal: 30, al_match_type: 'fuzzy', al_score: 0.5 }
  ];
  const before = JSON.stringify(subs);
  assert.deepEqual(filterAndSortSubscriptions(subs, { query: 'alpha match', viewTarget: 'anilist' }).map((r) => r.index), [0]);
  assert.deepEqual(filterAndSortSubscriptions(subs, { query: 'gamma mu', viewTarget: 'anilist' }).map((r) => r.index), [1]);
  assert.deepEqual(filterAndSortSubscriptions(subs, { filter: 'review', viewTarget: 'anilist' }).map((r) => r.index), [0, 3]);
  assert.deepEqual(filterAndSortSubscriptions(subs, { filter: 'mal', viewTarget: 'anilist' }).map((r) => r.index), [0, 3]);
  assert.deepEqual(filterAndSortSubscriptions(subs, { sort: 'az', viewTarget: 'anilist' }).map((r) => r.index), [1, 3, 2, 0]);
  assert.deepEqual(filterAndSortSubscriptions(subs, { sort: 'score-asc', viewTarget: 'anilist' }).map((r) => r.index), [3, 0, 1, 2]);
  assert.equal(JSON.stringify(subs), before);
});

test('Task 1.3: rolling ETA helpers ignore stalls, cap window at 6, and format calmly', () => {
  let s = [];
  s = updateEtaSamples(s, 1000, 1);
  s = updateEtaSamples(s, 2000, 1);
  s = updateEtaSamples(s, Number.NaN, 2);
  s = updateEtaSamples(s, 3000, -1);
  assert.equal(s.length, 1);
  s = updateEtaSamples(s, 3000, 2);
  assert.equal(computeSmoothedEta(s, 2, 10), null);
  s = updateEtaSamples(s, 5000, 3);
  assert.equal(computeSmoothedEta(s, 3, 10), 14);
  for (let i = 4; i <= 10; i++) s = updateEtaSamples(s, 5000 + (i - 3) * 2000, i);
  assert.equal(s.length, 6);
  assert.equal(s[0].c, 5);
  assert.equal(formatEta(null), 'Estimating...');
  assert.equal(formatEta(0), 'Almost done...');
  assert.equal(formatEta(14), '< 15s left');
  assert.equal(formatEta(16), '~20s left');
  assert.equal(formatEta(60), '~1m left');
  assert.equal(formatEta(125), '~2m 5s left');
});
