/**
 * Convert numeric ID to Base36 (MangaUpdates format)
 * @param {number} id 
 * @returns {string}
 */
function toBase36(id) {
    return id.toString(36);
}

/**
 * Create a slug from title
 * @param {string} title 
 * @returns {string}
 */
function toSlug(title) {
    return title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/(^-|-$)+/g, '');
}

/**
 * Export as MangaUpdates Links (.txt)
 * Format: https://www.mangaupdates.com/series/{base36id}/{slug}
 */
export function exportToMUTxt(subscriptions) {
    return subscriptions
        .filter(sub => sub.mu_id) // Only matched items
        .map(sub => {
            const base36Id = toBase36(sub.mu_id);
            const slug = toSlug(sub.mu_title || sub.title);
            return `https://www.mangaupdates.com/series/${base36Id}/${slug}`;
        })
        .join('\n');
}

/**
 * Export as Plain Text List (.txt)
 * Format: Title
 */
export function exportToPlainTxt(subscriptions) {
    return subscriptions
        .map(sub => sub.mu_title || sub.title)
        .join('\n');
}

/**
 * Escape CDATA closing sequences so arbitrary manga titles cannot break XML CDATA blocks.
 * @param {string} str
 * @returns {string}
 */
export function escapeCdata(str) {
  return String(str ?? '').replace(/]]>/g, ']]]]><![CDATA[>');
}

/**
 * Export matched AniList/MAL manga entries as MyAnimeList XML.
 * Filters for positive integer `al_id_mal` and deduplicates repeated MAL IDs.
 * @param {Array<Object>} subscriptions
 * @returns {string}
 */
export function exportToMalXml(subscriptions = []) {
  const seen = new Set();
  const entries = [];

  for (const sub of subscriptions || []) {
    const malId = sub?.al_id_mal;
    if (!Number.isInteger(malId) || malId <= 0 || seen.has(malId)) continue;
    seen.add(malId);

    const title = sub.al_title || sub.title || 'Unknown Title';
    entries.push(
      [
        '  <manga>',
        `    <manga_mangadb_id>${malId}</manga_mangadb_id>`,
        `    <manga_title><![CDATA[${escapeCdata(title)}]]></manga_title>`,
        '    <my_read_volumes>0</my_read_volumes>',
        '    <my_read_chapters>0</my_read_chapters>',
        '    <my_status>Reading</my_status>',
        '    <my_score>0</my_score>',
        '    <update_on_import>1</update_on_import>',
        '  </manga>'
      ].join('\n')
    );
  }

  return [
    '<?xml version="1.0" encoding="UTF-8" ?>',
    '<myanimelist>',
    '  <myinfo>',
    '    <user_export_type>2</user_export_type>',
    '  </myinfo>',
    ...entries,
    '</myanimelist>'
  ].join('\n');
}

// End of file
