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
  assert.equal(calculateSimilarity('Spy x Family', 'SPY×FAMILY'), 1.0);
  assert.equal(calculateSimilarity, reexportedSimilarity);
});

test('Phase 1 matrix: similarity normalization, Jaccard, Levenshtein, short strings & CJK safety (70 cases)', async (t) => {
  const exactPairs = [
    ['One Piece', 'one piece'], ['Solo Leveling', 'SOLO-LEVELING!'], ['Re:Zero', 'Re: Zero'],
    ['D.Gray-man', 'D Gray Man'], ['86--EIGHTY-SIX', '86: Eighty Six'], ['Kaguya-sama', 'Kaguya sama'],
    ['Spy x Family', 'Spy × Family'], ['JoJo', 'jojo'], ['0', 0], ['20th Century Boys', '20th-Century-Boys'],
    ['Berserk (Deluxe)', 'berserk deluxe'], ['Vinland Saga?', 'Vinland Saga!!'],
    ['Hunter x Hunter', 'Hunter × Hunter'], ['Fullmetal Alchemist', 'Full-Metal Alchemist'],
    ['Attack on Titan', 'ATTACK  ON  TITAN'], ['Mob Psycho 100', 'Mob Psycho: 100'],
    ['Steins;Gate', 'Steins Gate'], ['Oshi no Ko', 'Oshi no Ko!!!'],
    ['Blue Lock', 'blue_lock'], ['Chainsaw Man', 'Chainsaw-Man']
  ];
  for (const [a, b] of exactPairs) {
    await t.test(`exact ${JSON.stringify(a)} === ${JSON.stringify(b)}`, () => {
      const n1 = normalizeAlphanumeric(a);
      const n2 = normalizeAlphanumeric(b);
      assert.ok(n1.length > 0 && n1 === n2);
    });
  }

  const nonAsciiEmpty = [
    '東京喰種', '進撃の巨人', '鬼滅の刃', '呪術廻戦', 'ワンピース',
    '나 혼자만 레벨업', '신의 탑', '全知讀者視角', '???', '---!!!---',
    '   \t\n ', null, undefined, '', '...'
  ];
  for (const raw of nonAsciiEmpty) {
    await t.test(`zero ASCII empty ${JSON.stringify(raw)}`, () => {
      assert.equal(normalizeAlphanumeric(raw), '');
      assert.equal(calculateSimilarity(raw, 'One Piece'), 0);
    });
  }

  for (let i = 1; i <= 20; i++) {
    await t.test(`token subset partial score ${i}`, () => {
      const a = `Chronicles Of Fantasy Hero Volume ${i}`;
      const b = `Fantasy Hero Volume ${i}`;
      const score = calculateSimilarity(a, b);
      assert.ok(score >= 0.6 && score < 1.0);
    });
  }

  const shortCases = [
    ['ab', 'ab', 1], ['ab', 'ac', 0.5], ['abc', 'abd', 2 / 3],
    ['abc', 'abcd', 0.75], ['ab', 'abcdefgh', 0],
    ['xy', 'zw', 0], ['cat', 'bat', 2 / 3], ['a', 'b', 0],
    ['four', 'four', 1], ['nine', 'mine', 0.75],
    ['test', 'best', 0.75], ['ok', 'no', 0],
    ['12', '12', 1], ['12', '13', 0.5], ['1234', '123456789', 0]
  ];
  for (const [a, b, minExpected] of shortCases) {
    await t.test(`short guard (${a}, ${b})`, () => {
      const s = calculateSimilarity(a, b);
      assert.ok(Math.abs(s - minExpected) < 1e-6 || s >= minExpected);
    });
  }
});
