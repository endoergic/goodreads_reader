// Every call to OverDrive/Libby lives in this module.
//
// The endpoints are undocumented (found by watching libbyapp.com's network traffic).
// They currently send `Access-Control-Allow-Origin: *`, so the browser calls them directly.
// If that ever changes, deploy a proxy (e.g. a Cloudflare Worker) and call
// `configure({ thunderBase: 'https://your-proxy.example', locateBase: '...' })`.

const config = {
  thunderBase: 'https://thunder.api.overdrive.com', // catalog + availability
  locateBase: 'https://locate.libbyapp.com', // library search (what Libby's "Search For A Library" uses)
  libbyBase: 'https://libbyapp.com', // user-facing deep links (never proxied)
};

export function configure(overrides) {
  Object.assign(config, overrides);
}

/** At most this many OverDrive requests are in flight at once, across the whole app. */
export const MAX_CONCURRENCY = 4;
const MAX_RETRIES = 4;

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

function createLimiter(limit) {
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= limit || !queue.length) return;
    active++;
    const { task, resolve, reject } = queue.shift();
    task()
      .then(resolve, reject)
      .finally(() => {
        active--;
        next();
      });
  };
  return (task) =>
    new Promise((resolve, reject) => {
      queue.push({ task, resolve, reject });
      next();
    });
}

const limit = createLimiter(MAX_CONCURRENCY);

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

function backoffMs(attempt, response) {
  const retryAfter = Number(response?.headers.get('Retry-After'));
  if (retryAfter > 0) return Math.min(retryAfter, 60) * 1000;
  return Math.min(30_000, 1000 * 2 ** attempt) * (0.5 + Math.random());
}

/** GET JSON with retry + exponential backoff on network errors, 429 and 5xx. Resolves null on 404. */
function getJson(url, { signal } = {}) {
  return limit(async () => {
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      let response;
      try {
        response = await fetch(url, { signal });
      } catch (err) {
        if (signal?.aborted || attempt >= MAX_RETRIES) throw err;
        await sleep(backoffMs(attempt), signal);
        continue;
      }
      if (response.ok) return response.json();
      if (response.status === 404) return null;
      if ((response.status === 429 || response.status >= 500) && attempt < MAX_RETRIES) {
        await sleep(backoffMs(attempt, response), signal);
        continue;
      }
      throw new ApiError(`OverDrive returned HTTP ${response.status}`, response.status);
    }
  });
}

/**
 * Search libraries by name, city or zip code.
 * @returns {Promise<{fulfillmentId: string, name: string, location: string}[]>}
 */
export async function searchLibraries(query, { signal } = {}) {
  const data = await getJson(`${config.locateBase}/autocomplete/${encodeURIComponent(query.trim())}`, { signal });
  const seen = new Map();
  for (const branch of data?.branches ?? []) {
    const location = [branch.city, branch.regionCode || branch.country].filter(Boolean).join(', ');
    for (const system of branch.systems ?? []) {
      if (!system.fulfillmentId || seen.has(system.fulfillmentId)) continue;
      seen.set(system.fulfillmentId, { fulfillmentId: system.fulfillmentId, name: system.name, location });
    }
  }
  return [...seen.values()];
}

/**
 * Resolve a library id to the key Libby uses in its URLs (e.g. "losangeles" → "lapl").
 * @returns {Promise<{key: string, name: string, language: string|null}|null>}
 */
export async function getLibrary(id, { signal } = {}) {
  const data = await getJson(`${config.thunderBase}/v2/libraries/${encodeURIComponent(id)}`, { signal });
  if (!data) return null;
  return {
    key: data.preferredKey || data.id,
    name: data.name,
    language: data.defaultLanguage?.defaultLanguageCode ?? null,
  };
}

/**
 * Search a library's collection, optionally limited to one media type ("ebook" | "audiobook").
 * @returns {Promise<{items: object[], totalItems: number}>} raw OverDrive media items (see match.js for the fields used)
 */
export async function searchMedia(libraryKey, query, { signal, mediaType, perPage = 24 } = {}) {
  const url =
    `${config.thunderBase}/v2/libraries/${encodeURIComponent(libraryKey)}/media` +
    `?query=${encodeURIComponent(query)}&perPage=${perPage}` +
    (mediaType ? `&mediaTypes=${encodeURIComponent(mediaType)}` : '');
  const data = await getJson(url, { signal });
  if (!data) throw new ApiError(`Library "${libraryKey}" was not found on OverDrive`, 404);
  const items = data.items ?? [];
  return { items, totalItems: data.totalItems ?? items.length };
}

/** Libby title page, in the same shape Libby's own search results link to. */
export function libbyTitleUrl(libraryKey, titleId, query) {
  const q = String(query).replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim();
  return `${config.libbyBase}/search/${encodeURIComponent(libraryKey)}/search/query-${encodeURIComponent(q)}/page-1/${encodeURIComponent(titleId)}`;
}
