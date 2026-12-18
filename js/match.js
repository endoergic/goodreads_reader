// Fuzzy matching of a Goodreads book against OverDrive (Libby) search results.
// Pure module, no DOM or network.

export const FORMATS = ['ebook', 'audiobook'];
export const CONFIDENCE_RANK = { high: 3, medium: 2, low: 1 };

const NAME_SUFFIXES = new Set(['jr', 'sr', 'ii', 'iii', 'iv', 'phd', 'md']);
const NAME_PREFIXES = new Set(['dr', 'rabbi', 'rev', 'reverend', 'pastor', 'sir', 'dame', 'fr', 'father', 'prof', 'mr', 'mrs', 'ms']);

/** Lowercase, strip accents and punctuation, collapse whitespace. Keeps letters of any script. */
export function normalizeText(s) {
  return String(s ?? '')
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’‘`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function normalizeTitle(s) {
  return normalizeText(s).replace(/^(the|a|an) /, '');
}

/** Remove "(Series, #1)" and "[...]" annotations. */
function stripSeries(title) {
  return String(title ?? '').replace(/\s*[([][^)\]]*[)\]]/g, '').trim();
}

// Packaging words that are not part of the work's title ("Wool Omnibus" is "Wool" on OverDrive).
const EDITION_SUFFIX =
  /\s+(omnibus|box(ed)? set|(the )?(complete|deluxe|special|expanded|illustrated|collector'?s|\d+(st|nd|rd|th) anniversary|anniversary) edition)$/i;

/** Main title without subtitle or edition words: cut at ":" / ";" / " - " / ", or ". */
function mainTitle(title) {
  return stripSeries(title).split(/[:;]|\s[-–—]\s|,\s*or,?\s/i)[0].trim().replace(EDITION_SUFFIX, '');
}

/** Normalized forms of a title worth comparing (full, without series, without subtitle). */
export function titleKeys(title, subtitle) {
  const keys = new Set([normalizeTitle(stripSeries(title)), normalizeTitle(mainTitle(title))]);
  if (subtitle) keys.add(normalizeTitle(`${stripSeries(title)} ${subtitle}`));
  keys.delete('');
  return [...keys];
}

// Cutting OverDrive's own title at a colon is weaker evidence than a whole-title match:
// "Dune: The Lady of Caladan" must not tie with "Dune".
const CUT_ITEM_TITLE_WEIGHT = 0.95;

export function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  let curr = new Array(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[b.length];
}

export function similarity(a, b) {
  if (a === b) return 1;
  const max = Math.max(a.length, b.length);
  return max ? 1 - levenshtein(a, b) / max : 0;
}

/** Same words regardless of order: "Cher: The Memoir, Part One" vs "Cher, Part One: The Memoir". */
function sameWords(a, b) {
  return a.split(' ').sort().join(' ') === b.split(' ').sort().join(' ');
}

export function titleSimilarity(bookTitle, itemTitle, itemSubtitle) {
  if (itemSubtitle && sameWords(normalizeTitle(stripSeries(bookTitle)), normalizeTitle(`${stripSeries(itemTitle)} ${itemSubtitle}`))) {
    return 1;
  }
  const bookKeys = titleKeys(bookTitle);
  const whole = normalizeTitle(stripSeries(itemTitle));
  const itemKeys = titleKeys(itemTitle, itemSubtitle).map((key) => [
    key,
    key === whole || !whole.startsWith(key) || !/[:;]|\s[-–—]\s/.test(itemTitle) ? 1 : CUT_ITEM_TITLE_WEIGHT,
  ]);
  let best = 0;
  for (const a of bookKeys) for (const [b, weight] of itemKeys) best = Math.max(best, similarity(a, b) * weight);
  return best;
}

function nameTokens(name) {
  const tokens = normalizeText(name)
    .split(' ')
    .filter((t) => t && !NAME_SUFFIXES.has(t));
  while (tokens.length > 1 && NAME_PREFIXES.has(tokens[0])) tokens.shift();
  return tokens;
}

/** OverDrive sometimes packs several people into one creator name: "Seth C. Clow and Thorben Porche Godin". */
function splitPeople(name) {
  return String(name).split(/\s+and\s+|\s*&\s*|\s*,\s*|\s*;\s*/i).filter(Boolean);
}

/** Last name from "First M. Last Jr." → "last". */
export function lastName(name) {
  return nameTokens(name).at(-1) ?? '';
}

/**
 * Same person? Last name must appear, and the first initial must agree, unless every token of the
 * Goodreads name appears in either order ("Liu Cixin" vs "Cixin Liu").
 * Keeps "Brian Herbert" from matching "Frank Herbert".
 */
function samePerson(goodreadsName, creatorName) {
  const want = nameTokens(goodreadsName);
  const have = nameTokens(creatorName);
  const last = want.at(-1);
  if (!last || !have.includes(last)) return false;
  if (want.length < 2 || have.length < 2) return true;
  return want[0][0] === have[0][0] || want.every((t) => have.includes(t));
}

/** 1 if the primary author is among the item's creators, 0.8 for an additional author, else 0. */
export function authorScore(book, item) {
  const creators = [item.firstCreatorName, ...(item.creators ?? []).map((c) => c.name)]
    .filter(Boolean)
    .flatMap(splitPeople);
  if (book.author && creators.some((c) => samePerson(book.author, c))) return 1;
  if ((book.additionalAuthors ?? []).some((a) => creators.some((c) => samePerson(a, c)))) return 0.8;
  return 0;
}

const GRAPHIC_SUBJECT_ID = '12'; // OverDrive subject "Comic and Graphic Books"

function isGraphic(item) {
  return (item.subjects ?? []).some((s) => String(s.id) === GRAPHIC_SUBJECT_ID);
}

function bookIsGraphic(book) {
  return /graphic novel|comic|manga|\bvol(ume)?\.?\s*\d/i.test(`${book.title} ${book.binding ?? ''}`);
}

/**
 * Does the library actually have it? OverDrive keeps records with `isOwned: true` but `ownedCopies: 0`
 * (expired licenses). "Always available" titles report `ownedCopies: null`.
 */
function isHeld(item) {
  if (item.isOwned === false) return false;
  return item.availabilityType === 'always' || item.ownedCopies !== 0;
}

function speaksLanguage(item, language) {
  return !language || (item.languages ?? []).some((l) => l.id === language);
}

export function isbn10to13(isbn10) {
  if (!/^\d{9}[\dX]$/.test(isbn10)) return '';
  const core = `978${isbn10.slice(0, 9)}`;
  const sum = [...core].reduce((acc, d, i) => acc + Number(d) * (i % 2 ? 3 : 1), 0);
  return core + ((10 - (sum % 10)) % 10);
}

function itemIsbns(item) {
  const out = new Set();
  for (const f of item.formats ?? []) {
    for (const id of f.identifiers ?? []) {
      if (/^ISBN/i.test(id.type)) out.add(String(id.value).toUpperCase());
    }
  }
  return out;
}

function bookIsbns(book) {
  return [book.isbn13, book.isbn, isbn10to13(book.isbn)].filter(Boolean);
}

/**
 * Returns {confidence, titleSim, author, isbnMatch} or null when the item is not a plausible match.
 * @param {string} [language]  library default language; a translation with a different title is only "low"
 */
export function scoreItem(book, item, language) {
  const titleSim = titleSimilarity(book.title, item.title, item.subtitle);
  const author = authorScore(book, item);
  const isbns = itemIsbns(item);
  const isbnMatch = bookIsbns(book).some((i) => isbns.has(i));

  let confidence = null;
  if (isbnMatch || (titleSim >= 0.92 && author === 1)) confidence = 'high';
  else if (titleSim >= 0.8 && author > 0) confidence = 'medium';
  else if (titleSim >= 0.92 || (titleSim >= 0.65 && author > 0)) confidence = 'low';
  if (confidence && !isbnMatch && titleSim < 0.92 && !speaksLanguage(item, language)) confidence = 'low';
  return confidence && { confidence, titleSim, author, isbnMatch };
}

/** Compact, cacheable view of an OverDrive media item. */
export function summarizeItem(item, score) {
  const isAvailable = Boolean(item.isAvailable);
  return {
    id: String(item.id),
    title: item.subtitle ? `${item.title}: ${item.subtitle}` : item.title,
    author: item.firstCreatorName ?? '',
    format: item.type?.id,
    isAvailable,
    ownedCopies: item.ownedCopies ?? null,
    availableCopies: item.availableCopies ?? null,
    holdsCount: item.holdsCount ?? null,
    // OverDrive fills estimatedWaitDays even for available titles; it only means something on a wait list.
    waitDays: isAvailable ? 0 : (item.estimatedWaitDays ?? null),
    alwaysAvailable: item.availabilityType === 'always',
    confidence: score.confidence,
    isbnMatch: score.isbnMatch,
  };
}

/**
 * Best owned ebook and audiobook for a book.
 * @param {object} book
 * @param {object[]} items  OverDrive /media items
 * @param {{language?: string}} options  library default language code, preferred among equal matches
 */
export function pickBest(book, items, { language } = {}) {
  const result = { ebook: null, audiobook: null };
  const wantsGraphic = bookIsGraphic(book);
  for (const format of FORMATS) {
    const candidates = [];
    for (const item of items) {
      if (item.type?.id !== format || !isHeld(item)) continue;
      const score = scoreItem(book, item, language);
      if (!score) continue;
      const langMatch = speaksLanguage(item, language) ? 1 : 0;
      // Graphic-novel adaptations share title and author with the novel; only prefer them when asked for.
      const formMatch = isGraphic(item) === wantsGraphic ? 1 : 0;
      candidates.push({ item, score, langMatch, formMatch });
    }
    candidates.sort(
      (a, b) =>
        CONFIDENCE_RANK[b.score.confidence] - CONFIDENCE_RANK[a.score.confidence] ||
        b.langMatch - a.langMatch ||
        b.formMatch - a.formMatch ||
        b.score.titleSim - a.score.titleSim ||
        Number(Boolean(b.item.isAvailable)) - Number(Boolean(a.item.isAvailable)) ||
        (a.item.estimatedWaitDays ?? Infinity) - (b.item.estimatedWaitDays ?? Infinity),
    );
    if (candidates.length) result[format] = summarizeItem(candidates[0].item, candidates[0].score);
  }
  return result;
}

/** Search query for OverDrive: main title plus author last name (full names vary in initials/spacing). */
export function buildQuery(book) {
  return `${mainTitle(book.title)} ${lastName(book.author)}`.trim();
}

export function buildTitleQuery(book) {
  return mainTitle(book.title);
}

export function bookCacheKey(book) {
  return `${normalizeTitle(stripSeries(book.title))}|${lastName(book.author)}|${book.isbn13 || book.isbn}`;
}
