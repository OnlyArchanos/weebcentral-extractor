/**
 * Normalize a string to lowercase ASCII alphanumeric characters only (used for exact title checks).
 * Handles numeric 0 safely; returns an empty string for nullish, purely non-ASCII, or blank inputs.
 * @param {string|number} str
 * @returns {string}
 */
export function normalizeAlphanumeric(str) {
  if (str == null) return '';
  return String(str).replace(/\u00d7/g, 'x').toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Calculate similarity between two titles using token Jaccard index and Levenshtein distance.
 * Returns 0 if either input is nullish/empty or normalizes to an empty ASCII string.
 * @param {string|number} a
 * @param {string|number} b
 * @returns {number} Similarity score in [0, 1]
 */
export function calculateSimilarity(a, b) {
  if (a == null || b == null) return 0;

  const normalize = (str) =>
    String(str).replace(/\u00d7/g, ' x ').toLowerCase().replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ').trim();
  const s1 = normalize(a);
  const s2 = normalize(b);
  if (!s1 || !s2) return 0;

  if (s1 === s2) return 1.0;

  const tokens1 = new Set(s1.split(/\s+/));
  const tokens2 = new Set(s2.split(/\s+/));
  if (tokens1.size === 0 || tokens2.size === 0) return 0;

  const intersection = new Set([...tokens1].filter((x) => tokens2.has(x)));
  const union = new Set([...tokens1, ...tokens2]);
  const jaccardScore = intersection.size / union.size;

  let levScore = 0;
  if (Math.abs(s1.length - s2.length) < 5) {
    const matrix = [];
    for (let i = 0; i <= s2.length; i++) matrix[i] = [i];
    for (let j = 0; j <= s1.length; j++) matrix[0][j] = j;

    for (let i = 1; i <= s2.length; i++) {
      for (let j = 1; j <= s1.length; j++) {
        if (s2.charAt(i - 1) === s1.charAt(j - 1)) {
          matrix[i][j] = matrix[i - 1][j - 1];
        } else {
          matrix[i][j] = Math.min(
            matrix[i - 1][j - 1] + 1,
            matrix[i][j - 1] + 1,
            matrix[i - 1][j] + 1
          );
        }
      }
    }
    const distance = matrix[s2.length][s1.length];
    const maxLength = Math.max(s1.length, s2.length);
    levScore = maxLength > 0 ? 1 - distance / maxLength : 0;
  }

  if (s1.length < 5 || s2.length < 5) {
    return levScore;
  }

  return Math.max(jaccardScore, levScore);
}
