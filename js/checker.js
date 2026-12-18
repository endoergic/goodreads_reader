// Looks up one Goodreads book at one library: cache → OverDrive search → fuzzy match → cache.

import { searchMedia } from './libby.js';
import { FORMATS, bookCacheKey, buildQuery, buildTitleQuery, pickBest } from './match.js';

const CACHE_PREFIX = 'glc:cache:';
const CACHE_VERSION = 3; // bump when the cached result shape or matching rules change
export const CACHE_TTL_MS = 12 * 60 * 60 * 1000;

function cacheKey(library, book) {
  return `${CACHE_PREFIX}v${CACHE_VERSION}|${library.key}|${bookCacheKey(book)}`;
}

function cacheGet(key) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const { t, v } = JSON.parse(raw);
    if (Date.now() - t < CACHE_TTL_MS) return v;
    localStorage.removeItem(key);
  } catch {
    // Unreadable entry or storage disabled: treat as a miss.
  }
  return null;
}

function cacheSet(key, value) {
  const entry = JSON.stringify({ t: Date.now(), v: value });
  try {
    localStorage.setItem(key, entry);
  } catch {
    // Quota exceeded: drop expired entries and try once more; caching is best-effort.
    pruneCache();
    try {
      localStorage.setItem(key, entry);
    } catch {}
  }
}

/** Remove expired (or all) cached lookups. */
export function pruneCache({ all = false } = {}) {
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(CACHE_PREFIX)) continue;
      if (all) {
        localStorage.removeItem(key);
        continue;
      }
      try {
        const { t } = JSON.parse(localStorage.getItem(key));
        if (!(Date.now() - t < CACHE_TTL_MS)) localStorage.removeItem(key);
      } catch {
        localStorage.removeItem(key);
      }
    }
  } catch {}
}

/**
 * @returns {Promise<{ebook: object|null, audiobook: object|null, query: string, cached: boolean}>}
 */
export async function checkBook(book, library, { signal } = {}) {
  const key = cacheKey(library, book);
  const hit = cacheGet(key);
  if (hit) return { ...hit, cached: true };

  let query = buildQuery(book);
  let page = await searchMedia(library.key, query, { signal });
  if (!page.items.length) {
    // Author spelled differently on OverDrive (pen names, transliteration): retry with the title alone.
    const titleQuery = buildTitleQuery(book);
    if (titleQuery && titleQuery !== query) {
      query = titleQuery;
      page = await searchMedia(library.key, query, { signal });
    }
  }
  const options = { language: library.language };
  let best = pickBest(book, page.items, options);

  // Popular series flood the first page (the "Dune" audiobook ranks ~30th for "Dune herbert"),
  // so when results were cut off, look again for each missing or doubtful format with a server-side filter.
  if (page.totalItems > page.items.length) {
    for (const format of FORMATS) {
      if (best[format] && best[format].confidence !== 'low') continue;
      const filtered = await searchMedia(library.key, query, { signal, mediaType: format });
      const pool = [...page.items, ...filtered.items.filter((i) => !page.items.some((p) => p.id === i.id))];
      best = { ...best, [format]: pickBest(book, pool, options)[format] };
    }
  }

  const result = { ...best, query };
  cacheSet(key, result);
  return { ...result, cached: false };
}
