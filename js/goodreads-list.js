// Turns a Goodreads shelf page (goodreads.com/review/list/{user}?shelf=…) into rows in the
// same CSV layout as Goodreads' own "Export Library" file.
//
// Shared by the bookmarklet crawler (tools/list-export.js, runs on goodreads.com) and the
// "convert a saved page" option on export.html. Needs a DOM `Document`; no other dependencies.

/** Column order of Goodreads' official export, so any tool that reads that file reads this one. */
export const EXPORT_COLUMNS = [
  'Book Id',
  'Title',
  'Author',
  'Author l-f',
  'Additional Authors',
  'ISBN',
  'ISBN13',
  'My Rating',
  'Average Rating',
  'Publisher',
  'Binding',
  'Number of Pages',
  'Year Published',
  'Original Publication Year',
  'Date Read',
  'Date Added',
  'Bookshelves',
  'Bookshelves with positions',
  'Exclusive Shelf',
  'My Review',
  'Spoiler',
  'Private Notes',
  'Read Count',
  'Owned Copies',
];

const EXCLUSIVE_SHELVES = new Set(['to-read', 'currently-reading', 'read']);
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

function cellValue(row, field) {
  return row.querySelector(`td.field.${field} .value`)?.textContent.replace(/\s+/g, ' ').trim() ?? '';
}

function year(text) {
  return /\b(\d{4})\b/.exec(text)?.[1] ?? '';
}

/** "December 16, 2026" → "2026/12/16" (the export's date format). */
function exportDate(text) {
  const m = /^([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})$/.exec(String(text ?? '').trim());
  const month = m && MONTHS.findIndex((name) => name.startsWith(m[1].toLowerCase()));
  if (!m || month < 0) return '';
  return `${m[3]}/${String(month + 1).padStart(2, '0')}/${m[2].padStart(2, '0')}`;
}

/** "Le Guin, Ursula K." → "Ursula K. Le Guin". Single names ("Cher") pass through. */
function firstLast(lastFirst) {
  const i = lastFirst.indexOf(', ');
  return i < 0 ? lastFirst : `${lastFirst.slice(i + 2)} ${lastFirst.slice(0, i)}`;
}

/** Which shelf and whose list a page shows, from its URL. */
export function describeListUrl(url) {
  const u = new URL(url, 'https://www.goodreads.com');
  return {
    userId: /^\/review\/list\/(\d+)/.exec(u.pathname)?.[1] ?? '',
    shelf: u.searchParams.get('shelf') ?? '',
  };
}

/** The page's own URL: `og:url` survives "Save Page As", unlike `location`. */
export function listUrlOf(doc, fallback) {
  return doc.querySelector('meta[property="og:url"]')?.getAttribute('content') || fallback;
}

/**
 * @param {Document} doc   a Goodreads shelf page
 * @param {string} pageUrl URL it was loaded from (resolves the next-page link)
 * @returns {{books: object[], nextUrl: string|null}}
 */
export function parseListDocument(doc, pageUrl) {
  const books = [];
  for (const row of doc.querySelectorAll('tr[id^="review_"]')) {
    const titleLink = row.querySelector('td.field.title a');
    const title = (titleLink?.getAttribute('title') || titleLink?.textContent || '').replace(/\s+/g, ' ').trim();
    if (!title) continue;
    const authorLf = row.querySelector('td.field.author a')?.textContent.replace(/\s+/g, ' ').trim() ?? '';
    books.push({
      reviewId: row.id.replace('review_', ''),
      bookId: /\/book\/show\/(\d+)/.exec(titleLink?.getAttribute('href') ?? '')?.[1] ?? '',
      title,
      author: firstLast(authorLf),
      authorLf,
      isbn: cellValue(row, 'isbn').replace(/[^0-9X]/gi, ''),
      isbn13: cellValue(row, 'isbn13').replace(/[^0-9X]/gi, ''),
      avgRating: cellValue(row, 'avg_rating'),
      binding: cellValue(row, 'format'),
      pages: /\d+/.exec(cellValue(row, 'num_pages'))?.[0] ?? '',
      yearPublished: year(cellValue(row, 'date_pub_edition')),
      originalYear: year(cellValue(row, 'date_pub')),
      dateAdded: exportDate(row.querySelector('td.field.date_added .value span[title]')?.getAttribute('title')),
    });
  }

  const next = doc.querySelector('#reviewPagination a[rel="next"]')?.getAttribute('href');
  let nextUrl = null;
  if (next) {
    // Keep it on the page's own origin (links say www.goodreads.com; fetch must stay same-origin).
    const u = new URL(next, pageUrl);
    nextUrl = new URL(u.pathname + u.search, new URL(pageUrl).origin).href;
  }
  return { books, nextUrl };
}

function csvField(value) {
  const s = String(value ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** CSV text in Goodreads' export format. ISBNs keep Goodreads' ="…" wrapping so spreadsheets don't mangle them. */
export function toGoodreadsCsv(books, shelf) {
  const exclusive = EXCLUSIVE_SHELVES.has(shelf) ? shelf : '';
  const lines = [EXPORT_COLUMNS.join(',')];
  for (const b of books) {
    const record = {
      'Book Id': b.bookId,
      Title: b.title,
      Author: b.author,
      'Author l-f': b.authorLf,
      ISBN: `="${b.isbn}"`,
      ISBN13: `="${b.isbn13}"`,
      'Average Rating': b.avgRating,
      Binding: b.binding,
      'Number of Pages': b.pages,
      'Year Published': b.yearPublished,
      'Original Publication Year': b.originalYear,
      'Date Added': b.dateAdded,
      Bookshelves: shelf,
      'Exclusive Shelf': exclusive,
    };
    lines.push(EXPORT_COLUMNS.map((c) => csvField(record[c])).join(','));
  }
  return `${lines.join('\n')}\n`;
}

export function exportFileName({ userId, shelf }) {
  return `goodreads_${shelf || 'shelf'}_${userId || 'list'}.csv`;
}
