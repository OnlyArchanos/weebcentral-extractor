import test from 'node:test';
import assert from 'node:assert/strict';
import { exportToMUTxt, exportToPlainTxt, exportToMalXml, escapeCdata } from '../src/exporters/mangaupdates.js';

test('Phase 3 matrix: exporters Base36, slugification, filtering, and edge cases (50+ cases)', async (t) => {
  const slugCases = [
    [8690952745, 'Pandora Hearts', '3zqda21', 'pandora-hearts'],
    [20546760497, 'Hajime no Ippo', '9ft0dv5', 'hajime-no-ippo'],
    [13, 'One Piece!!', 'd', 'one-piece'],
    [100, '---Foo   Bar---', '2s', 'foo-bar'],
    [36, 'A & B: Part 2', '10', 'a-b-part-2'],
    [255, 'Re:Zero', '73', 're-zero'],
    [1, '999', '1', '999'],
    [123456, 'Title (2024) [Official]', '2n9c', 'title-2024-official']
  ];

  for (const [id, title, b36, slug] of slugCases) {
    await t.test(`exportToMUTxt(${id}, ${title})`, () => {
      assert.equal(
        exportToMUTxt([{ title, mu_id: id, mu_title: title }]),
        `https://www.mangaupdates.com/series/${b36}/${slug}`
      );
    });
  }

  for (let i = 1; i <= 40; i++) {
    await t.test(`batch export item ${i}`, () => {
      const id = 36 + i * 19;
      const mu = exportToMUTxt([
        { title: `Series ${i}`, mu_id: id, mu_title: `MU Series ${i}` },
        { title: `Unmatched ${i}`, mu_id: null }
      ]);
      assert.equal(mu, `https://www.mangaupdates.com/series/${id.toString(36)}/mu-series-${i}`);
      const plain = exportToPlainTxt([
        { title: `Series ${i}`, mu_id: id, mu_title: `MU Series ${i}` },
        { title: `Unmatched ${i}`, mu_id: null }
      ]);
      assert.equal(plain, `MU Series ${i}\nUnmatched ${i}`);
    });
  }

  await t.test('empty subscription list returns empty strings', () => {
    assert.equal(exportToMUTxt([]), '');
    assert.equal(exportToPlainTxt([]), '');
  });

  await t.test('exportToMUTxt filters out null, undefined, and falsy mu_id', () => {
    assert.equal(
      exportToMUTxt([
        { title: 'Null ID', mu_id: null },
        { title: 'Undefined ID' },
        { title: 'Zero ID', mu_id: 0 }
      ]),
      ''
    );
  });

  await t.test('exporters fall back to sub.title when mu_title is missing', () => {
    const subs = [{ title: 'Fallback Title!', mu_id: 36 }];
    assert.equal(exportToMUTxt(subs), 'https://www.mangaupdates.com/series/10/fallback-title');
    assert.equal(exportToPlainTxt(subs), 'Fallback Title!');
  });

  await t.test('exportToMUTxt handles non-ASCII / punctuation-only title slug', () => {
    assert.equal(
      exportToMUTxt([{ title: '東京喰種', mu_id: 42, mu_title: '東京喰種' }]),
      'https://www.mangaupdates.com/series/16/'
    );
  });

  await t.test('exportToMUTxt joins multiple matched entries with newlines', () => {
    assert.equal(
      exportToMUTxt([
        { title: 'A', mu_id: 10, mu_title: 'Alpha' },
        { title: 'Skip', mu_id: null },
        { title: 'B', mu_id: 35, mu_title: 'Beta' }
      ]),
      'https://www.mangaupdates.com/series/a/alpha\nhttps://www.mangaupdates.com/series/z/beta'
    );
  });
});

test('escapeCdata splits nested CDATA terminators safely', () => {
  assert.equal(escapeCdata('Normal Title'), 'Normal Title');
  assert.equal(escapeCdata('Foo]]>Bar'), 'Foo]]]]><![CDATA[>Bar');
  assert.equal(escapeCdata('A]]>B]]>C'), 'A]]]]><![CDATA[>B]]]]><![CDATA[>C');
  assert.equal(escapeCdata(null), '');
});

test('exportToMalXml generates valid MAL XML, deduplicates idMal, and escapes CDATA', () => {
  const xml = exportToMalXml([
    { title: 'Berserk]]>', al_id_mal: 2, al_title: 'Berserk]]>' },
    { title: 'Berserk Dup', al_id_mal: 2, al_title: 'Berserk Duplicate' },
    { title: 'Manhwa No MAL ID', al_id: 999, al_id_mal: null },
    { title: 'Fallback Title', al_id_mal: 13 }
  ]);
  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8" ?>'));
  assert.ok(xml.includes('<user_export_type>2</user_export_type>'));
  assert.ok(xml.includes('<manga_mangadb_id>2</manga_mangadb_id>'));
  assert.ok(xml.includes('<![CDATA[Berserk]]]]><![CDATA[>]]>'));
  assert.ok(xml.includes('<manga_mangadb_id>13</manga_mangadb_id>'));
  assert.ok(xml.includes('<![CDATA[Fallback Title]]>'));
  assert.equal((xml.match(/<manga_mangadb_id>/g) || []).length, 2);
});

test('Phase 2 matrix: exportToMalXml filtering, deduplication, and XML/CDATA safety (55 cases)', async (t) => {
  const invalidIds = [null, undefined, 0, -1, -99, 1.5, NaN, Infinity, '13', '0', {}, true, false, '', []];
  for (const badId of invalidIds) {
    await t.test(`ignore non-positive/non-integer al_id_mal=${JSON.stringify(badId)}`, () => {
      const xml = exportToMalXml([{ title: 'Bad', al_id_mal: badId, al_title: 'Bad' }]);
      assert.equal(xml.includes('<manga>'), false);
      assert.ok(xml.includes('<user_export_type>2</user_export_type>'));
    });
  }

  for (let i = 1; i <= 40; i++) {
    await t.test(`MAL XML entry + CDATA escape #${i}`, () => {
      const unsafe = `Manga <${i}> & "Title" ]]> Part ]]> End`;
      const xml = exportToMalXml([
        { title: 'Raw', al_id_mal: i, al_title: unsafe },
        { title: 'Duplicate', al_id_mal: i, al_title: 'Should Skip' }
      ]);
      assert.equal((xml.match(/<manga_mangadb_id>/g) || []).length, 1);
      assert.ok(xml.includes(`<manga_mangadb_id>${i}</manga_mangadb_id>`));
      assert.ok(xml.includes(`Part ]]]]><![CDATA[> End`));
      assert.equal(xml.includes('Should Skip'), false);
    });
  }
});
