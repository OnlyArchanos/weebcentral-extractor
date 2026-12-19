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
  formatMediaKind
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
