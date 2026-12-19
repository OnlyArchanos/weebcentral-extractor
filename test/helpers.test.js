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

test('Phase 1 matrix: URL, match state, stats, filter/sort, formatting, and ETA (150 cases)', async (t) => {
  // 40 URL cases (20 valid, 20 invalid)
  const validUrls = Array.from({ length: 20 }, (_, i) => [
    i % 4 === 0
      ? `https://weebcentral.com/users/User_${i}-aB/profiles`
      : i % 4 === 1
        ? `http://www.weebcentral.com/users/User_${i}-aB/profiles?tab=wall&p=${i}`
        : i % 4 === 2
          ? `weebcentral.com/users/User_${i}-aB/profiles/subscriptions`
          : `  https://WWW.WEEBCENTRAL.COM/users/User_${i}-aB/profiles/  `,
    `User_${i}-aB`
  ]);
  for (let i = 0; i < validUrls.length; i++) {
    await t.test(`url valid #${i + 1}`, () => {
      const r = isValidProfileUrlInput(validUrls[i][0]);
      assert.equal(r.ok, true);
      assert.equal(r.userId, validUrls[i][1]);
      assert.equal(r.normalizedUrl, `https://weebcentral.com/users/${validUrls[i][1]}/profiles`);
    });
  }

  const invalidUrls = [
    '', ' ', '\t\n', null, undefined, 0, 42, {}, [],
    'https://evil.com/users/abc/profiles',
    'https://weebcentral.com.evil.com/users/abc/profiles',
    'https://sub.weebcentral.com/users/abc/profiles',
    'https://weebcentral.com/series/01ABC/Berserk',
    'https://weebcentral.com/users/abc',
    'https://weebcentral.com/users//profiles',
    'https://weebcentral.com/users/a$b/profiles',
    'ftp://weebcentral.com/users/abc/profiles',
    'javascript:alert(1)',
    'http://[invalid',
    'not a url at all'
  ];
  for (let i = 0; i < invalidUrls.length; i++) {
    await t.test(`url invalid #${i + 1}`, () => {
      assert.equal(isValidProfileUrlInput(invalidUrls[i]).ok, false);
    });
  }

  // 35 match-state & target-resolution cases
  const stateCases = [
    [{}, 'anilist', 'pending'],
    [{ al_id: undefined }, 'anilist', 'pending'],
    [{ mu_id: undefined }, 'mangaupdates', 'pending'],
    [{ al_id: 10 }, 'kitsu', 'pending'],
    [{ al_id: 10 }, null, 'pending'],
    [{ al_id: null }, 'anilist', 'unmatched'],
    [{ al_id: 0 }, 'anilist', 'unmatched'],
    [{ al_id: -1 }, 'anilist', 'unmatched'],
    [{ al_id: 1.5 }, 'anilist', 'unmatched'],
    [{ al_id: '10' }, 'anilist', 'unmatched'],
    [{ al_id: NaN }, 'anilist', 'unmatched'],
    [{ al_id: Infinity }, 'anilist', 'unmatched'],
    [{ mu_id: null }, 'mangaupdates', 'unmatched'],
    [{ mu_id: 0 }, 'mangaupdates', 'unmatched'],
    [{ al_id: 1, al_match_type: 'exact', al_score: 1 }, 'anilist', 'matched'],
    [{ al_id: 1, al_match_type: 'exact', al_score: 0 }, 'anilist', 'matched'],
    [{ al_id: 1, al_match_type: 'fuzzy', al_score: 0.9 }, 'anilist', 'matched'],
    [{ al_id: 1, al_match_type: 'fuzzy', al_score: 0.982 }, 'anilist', 'matched'],
    [{ al_id: 1, al_match_type: 'fuzzy', al_score: 1 }, 'anilist', 'matched'],
    [{ al_id: 1, al_match_type: 'fuzzy', al_score: 0.899 }, 'anilist', 'review'],
    [{ al_id: 1, al_match_type: 'fuzzy', al_score: 0.85 }, 'anilist', 'review'],
    [{ al_id: 1, al_match_type: 'fuzzy', al_score: 0.4 }, 'anilist', 'review'],
    [{ al_id: 1, al_match_type: 'fuzzy', al_score: 0 }, 'anilist', 'review'],
    [{ al_id: 1, al_match_type: 'fuzzy', al_score: NaN }, 'anilist', 'review'],
    [{ al_id: 1, al_match_type: 'fuzzy', al_score: Infinity }, 'anilist', 'review'],
    [{ mu_id: 5, mu_match_type: 'exact', mu_score: 1 }, 'mangaupdates', 'matched'],
    [{ mu_id: 5, mu_match_type: 'fuzzy', mu_score: 0.7 }, 'mangaupdates', 'review'],
    [null, 'anilist', 'pending'],
    [undefined, 'mangaupdates', 'pending']
  ];
  for (let i = 0; i < stateCases.length; i++) {
    await t.test(`match state #${i + 1}`, () => {
      assert.equal(getSubscriptionMatchState(stateCases[i][0], stateCases[i][1]), stateCases[i][2]);
    });
  }
  const targetCases = [
    [{}, null, null],
    [{ anilist: { status: 'enriching' } }, 'anilist', null],
    [{ anilist: { status: 'complete' } }, null, 'anilist'],
    [{ mangaupdates: { status: 'complete' } }, 'anilist', 'mangaupdates'],
    [{ anilist: { status: 'complete' }, mangaupdates: { status: 'complete' } }, 'mangaupdates', 'mangaupdates'],
    [{ anilist: { status: 'complete' }, mangaupdates: { status: 'complete' } }, 'bad', 'anilist']
  ];
  for (let i = 0; i < targetCases.length; i++) {
    await t.test(`resolve target #${i + 1}`, () => {
      assert.equal(resolveActiveViewTarget(targetCases[i][0], targetCases[i][1]), targetCases[i][2]);
    });
  }

  // 35 stats + filter/sort cases
  const dataset = [
    { title: 'One Piece', al_title: 'One Piece', mu_title: 'ONE PIECE', al_id: 30013, al_id_mal: 13, al_match_type: 'exact', al_score: 1, mu_id: 100, mu_match_type: 'exact', mu_score: 1 },
    { title: 'One Piece Alt', al_title: 'One Piece', mu_title: 'OP', al_id: 30013, al_id_mal: 13, al_match_type: 'fuzzy', al_score: 0.91, mu_id: 101, mu_match_type: 'fuzzy', mu_score: 0.65 },
    { title: 'Re:Zero', al_title: 'Chapter 2', mu_title: 'Re:Zero MU', al_id: 85814, al_id_mal: 80719, al_match_type: 'fuzzy', al_score: 0.85, mu_id: 102, mu_match_type: 'exact', mu_score: 1 },
    { title: 'Unmatched A', al_id: null, al_id_mal: null, al_match_type: 'none', al_score: 0, mu_id: null, mu_match_type: 'none', mu_score: 0 },
    { title: 'No MAL', al_title: 'Unique', al_id: 999, al_id_mal: null, al_match_type: 'fuzzy', al_score: 0.6, mu_id: 103, mu_match_type: 'fuzzy', mu_score: 0.95 }
  ];
  const enr = { anilist: { status: 'complete' }, mangaupdates: { status: 'complete' } };
  const filters = ['all', 'matched', 'review', 'unmatched', 'mal'];
  const sorts = ['original', 'az', 'za', 'score-asc'];
  let comboIdx = 0;
  for (const f of filters) {
    for (const s of sorts) {
      comboIdx++;
      await t.test(`filter=${f} sort=${s} #${comboIdx}`, () => {
        const res = filterAndSortSubscriptions(dataset, { filter: f, sort: s, viewTarget: 'anilist' });
        assert.ok(Array.isArray(res));
        if (f === 'mal') assert.equal(res.length, 3);
        if (f === 'review') assert.equal(res.length, 2);
        if (f === 'unmatched') assert.equal(res.length, 1);
        if (f === 'matched') assert.equal(res.length, 2);
      });
    }
  }
  const extraQueries = [
    ['one piece', 2], ['chapter 2', 1], ['re:zero mu', 1], ['UNIQUE', 1], ['zzz', 0],
    ['  op  ', 1], ['', 5], ['   ', 5]
  ];
  for (let i = 0; i < extraQueries.length; i++) {
    await t.test(`query #${i + 1} (${extraQueries[i][0]})`, () => {
      assert.equal(filterAndSortSubscriptions(dataset, { query: extraQueries[i][0], viewTarget: 'anilist' }).length, extraQueries[i][1]);
    });
  }
  await t.test('stats null/empty array resilience', () => {
    assert.equal(computeLibraryStats(null, {}, null).total, 0);
    assert.equal(computeLibraryStats([], enr, 'anilist').alMalUnique, 0);
  });
  await t.test('stats duplicate MAL IDs count', () => {
    const st = computeLibraryStats(dataset, enr, 'anilist');
    assert.equal(st.alMalUnique, 2);
    assert.equal(st.alMalEntries, 3);
  });
  await t.test('stats MU partition invariant', () => {
    const st = computeLibraryStats(dataset, enr, 'mangaupdates');
    assert.equal(st.activeMatched + st.activeReview + st.activeUnmatched, 5);
  });
  await t.test('filterAndSort null input returns []', () => assert.deepEqual(filterAndSortSubscriptions(null), []));
  await t.test('score-asc places unmatched last', () => {
    const res = filterAndSortSubscriptions(dataset, { sort: 'score-asc', viewTarget: 'anilist' });
    assert.equal(res[res.length - 1].index, 3);
  });
  await t.test('score-asc tie-breaks by index', () => {
    const tied = [
      { title: 'B', al_id: 1, al_match_type: 'exact', al_score: 1 },
      { title: 'A', al_id: 2, al_match_type: 'exact', al_score: 1 }
    ];
    assert.deepEqual(filterAndSortSubscriptions(tied, { sort: 'score-asc', viewTarget: 'anilist' }).map((r) => r.index), [0, 1]);
  });
  await t.test('656-item filter+sort finishes in < 50ms', () => {
    const big = Array.from({ length: 656 }, (_, i) => ({
      title: `Title ${656 - i}`,
      al_id: i % 10 === 0 ? null : i + 1,
      al_id_mal: i % 10 === 0 ? null : i + 100,
      al_match_type: i % 4 === 0 ? 'fuzzy' : 'exact',
      al_score: i % 4 === 0 ? 0.7 : 1
    }));
    const t0 = performance.now();
    const out = filterAndSortSubscriptions(big, { query: 'title', filter: 'review', sort: 'score-asc', viewTarget: 'anilist' });
    assert.ok(out.length > 0);
    assert.ok(performance.now() - t0 < 50);
  });

  // 20 monogram / userId / media-kind cases
  const fmtCases = [
    () => assert.equal(getCoverMonogram('Berserk'), 'B'),
    () => assert.equal(getCoverMonogram('!bang'), 'B'),
    () => assert.equal(getCoverMonogram('99'), '9'),
    () => assert.equal(getCoverMonogram('   '), '?'),
    () => assert.equal(getCoverMonogram(null), '?'),
    () => assert.equal(getCoverMonogram('日本語'), '?'),
    () => assert.equal(getCoverMonogram('★ One'), 'O'),
    () => assert.equal(truncateUserId(undefined), ''),
    () => assert.equal(truncateUserId('abc'), 'abc'),
    () => assert.equal(truncateUserId('1234567890123456'), '1234567890123456'),
    () => assert.equal(truncateUserId('12345678901234567'), '12345678…4567'),
    () => assert.equal(truncateUserId('KdDp1vJGRGTG2gRqorwEaIokYnl1'), 'KdDp1vJG…Ynl1'),
    () => assert.equal(formatMediaKind('MANGA'), 'Manga'),
    () => assert.equal(formatMediaKind('ONE_SHOT'), 'One Shot'),
    () => assert.equal(formatMediaKind('NOVEL'), 'Novel'),
    () => assert.equal(formatMediaKind('MANHWA'), 'Manhwa'),
    () => assert.equal(formatMediaKind('MANHUA'), 'Manhua'),
    () => assert.equal(formatMediaKind('WEB_COMIC'), 'Web Comic'),
    () => assert.equal(formatMediaKind('   '), 'Manga'),
    () => assert.equal(formatMediaKind(undefined), 'Manga')
  ];
  for (let i = 0; i < fmtCases.length; i++) {
    await t.test(`format helper #${i + 1}`, fmtCases[i]);
  }

  // 20 ETA cases
  const etaCases = [
    () => assert.deepEqual(updateEtaSamples(null, 100, 1), [{ t: 100, c: 1 }]),
    () => assert.equal(updateEtaSamples([{ t: 100, c: 2 }], 200, 2).length, 1),
    () => assert.equal(updateEtaSamples([{ t: 100, c: 2 }], 200, 1).length, 1),
    () => assert.equal(updateEtaSamples([], -10, 1).length, 0),
    () => assert.equal(updateEtaSamples([], 10, -1).length, 0),
    () => assert.equal(updateEtaSamples([], Infinity, 1).length, 0),
    () => assert.equal(computeSmoothedEta([], 0, 10), null),
    () => assert.equal(computeSmoothedEta([{ t: 0, c: 1 }, { t: 1000, c: 2 }], 2, 10), null),
    () => assert.equal(computeSmoothedEta([{ t: 0, c: 1 }, { t: 1000, c: 2 }, { t: 2000, c: 3 }], 10, 10), null),
    () => assert.equal(computeSmoothedEta([{ t: 0, c: 1 }, { t: 1000, c: 2 }, { t: 2000, c: 3 }], 3, 0), null),
    () => assert.equal(computeSmoothedEta([{ t: 1000, c: 1 }, { t: 1000, c: 2 }, { t: 1000, c: 3 }], 3, 10), null),
    () => assert.equal(computeSmoothedEta([{ t: 0, c: 1 }, { t: 1000, c: 2 }, { t: 2000, c: 3 }], 3, 13), 10),
    () => assert.equal(formatEta(null), 'Estimating...'),
    () => assert.equal(formatEta(undefined), 'Estimating...'),
    () => assert.equal(formatEta(Infinity), 'Estimating...'),
    () => assert.equal(formatEta(0), 'Almost done...'),
    () => assert.equal(formatEta(-5), 'Almost done...'),
    () => assert.equal(formatEta(1), '< 15s left'),
    () => assert.equal(formatEta(15), '~15s left'),
    () => assert.equal(formatEta(120), '~2m left')
  ];
  for (let i = 0; i < etaCases.length; i++) {
    await t.test(`eta #${i + 1}`, etaCases[i]);
  }
});
