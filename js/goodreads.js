// Goodreads library export → list of "to-read" books.
// Pure module: takes CSV text and a PapaParse instance, returns plain objects.

const REQUIRED_COLUMNS = ['Title', 'Author', 'Exclusive Shelf'];

/** Goodreads wraps ISBNs like ="9780441172719"; keep only the digits (and a trailing X). */
export function cleanIsbn(value) {
  return String(value ?? '').toUpperCase().replace(/[^0-9X]/g, '');
}

function toNumber(value) {
  const n = Number.parseFloat(String(value ?? '').trim());
  return Number.isFinite(n) ? n : null;
}

/** "2023/05/14" → "2023-05-14"; anything else is passed through trimmed. */
function toIsoDate(value) {
  const s = String(value ?? '').trim();
  const m = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(s);
  return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : s;
}

export class GoodreadsFormatError extends Error {}

/**
 * @param {string} text  CSV file contents
 * @param {object} Papa  PapaParse
 * @returns {{books: object[], totalRows: number}}
 */
export function parseGoodreadsCsv(text, Papa) {
  const parsed = Papa.parse(text, {
    header: true,
    skipEmptyLines: 'greedy',
    transformHeader: (h) => h.trim(),
  });
  const fields = parsed.meta.fields ?? [];
  const missing = REQUIRED_COLUMNS.filter((c) => !fields.includes(c));
  if (missing.length) {
    throw new GoodreadsFormatError(
      `This doesn't look like a Goodreads library export (missing column${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}).`,
    );
  }

  const books = [];
  parsed.data.forEach((row, index) => {
    if (String(row['Exclusive Shelf'] ?? '').trim() !== 'to-read') return;
    const title = String(row.Title ?? '').trim();
    if (!title) return;
    books.push({
      id: String(row['Book Id'] ?? '').trim() || `row-${index}`,
      title,
      author: String(row.Author ?? '').trim(),
      additionalAuthors: String(row['Additional Authors'] ?? '')
        .split(',')
        .map((a) => a.trim())
        .filter(Boolean),
      isbn: cleanIsbn(row.ISBN),
      isbn13: cleanIsbn(row.ISBN13),
      binding: String(row.Binding ?? '').trim(),
      dateAdded: toIsoDate(row['Date Added']),
      pages: toNumber(row['Number of Pages']),
      avgRating: toNumber(row['Average Rating']),
    });
  });
  return { books, totalRows: parsed.data.length };
}
