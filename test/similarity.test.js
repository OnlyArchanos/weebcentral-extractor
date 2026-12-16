import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAlphanumeric, calculateSimilarity } from '../src/utils/similarity.js';
import { calculateSimilarity as reexportedSimilarity } from '../src/utils/enricher.js';

test('normalizeAlphanumeric strips punctuation/spaces/non-ASCII and preserves numeric titles including 0', () => {
  assert.equal(normalizeAlphanumeric('Solo Leveling!!'), 'sololeveling');
  assert.equal(normalizeAlphanumeric('Re:ZERO -Starting Life-'), 'rezerostartinglife');
  assert.equal(normalizeAlphanumeric(0), '0');
  assert.equal(normalizeAlphanumeric('  100%  '), '100');
  assert.equal(normalizeAlphanumeric('東京喰種'), '');
  assert.equal(normalizeAlphanumeric(null), '');
  assert.equal(normalizeAlphanumeric(undefined), '');
  assert.equal(normalizeAlphanumeric('   '), '');
});

test('calculateSimilarity handles exact, Jaccard, Levenshtein, short strings, numeric 0, and re-export parity', () => {
  assert.equal(calculateSimilarity('One Piece!', 'one piece'), 1.0);
  assert.equal(calculateSimilarity(0, '0'), 1.0);
  assert.ok(calculateSimilarity('The Seven Deadly Sins', 'Seven Deadly Sins') >= 0.75);
  assert.ok(calculateSimilarity('Berserk', 'Bersrk') > 0.7);
  assert.equal(calculateSimilarity('ab', 'ac'), 0.5);
  assert.equal(calculateSimilarity('ab', 'abcdefg'), 0);
  assert.equal(calculateSimilarity('東京喰種', '???'), 0);
  assert.equal(calculateSimilarity('', 'Berserk'), 0);
  assert.equal(calculateSimilarity, reexportedSimilarity);
});
