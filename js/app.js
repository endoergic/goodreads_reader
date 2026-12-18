import { checkBook, pruneCache } from './checker.js';
import { parseGoodreadsCsv } from './goodreads.js';
import { getLibrary, libbyTitleUrl, searchLibraries } from './libby.js';
import { CONFIDENCE_RANK, FORMATS } from './match.js';

const LIBRARY_STORAGE_KEY = 'glc:library';
const FORMAT_LABEL = { ebook: 'Ebook', audiobook: 'Audiobook' };

const $ = (id) => document.getElementById(id);

const state = {
  library: loadLibrary(),
  books: [],
  rows: [], // {book, status: 'pending'|'done'|'error', result, error}
  resultsLibrary: null, // library the current rows were checked against
  filter: 'all',
  sort: { key: 'wait', dir: 1 },
  controller: null,
};

/* ---------- small DOM helper (textContent only: titles come from user files and the API) ---------- */

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : String(child));
  }
  return el;
}

function setStatus(el, message, isError = false) {
  el.textContent = message;
  el.classList.toggle('error', isError);
}

/* ---------- library picker ---------- */

function loadLibrary() {
  try {
    const lib = JSON.parse(localStorage.getItem(LIBRARY_STORAGE_KEY));
    return lib?.key ? lib : null;
  } catch {
    return null;
  }
}

function renderLibrary() {
  const lib = state.library;
  $('library-selected').hidden = !lib;
  $('library-picker').hidden = Boolean(lib);
  if (lib) $('library-name').textContent = lib.name;
  updateCheckButton();
}

$('library-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const query = $('library-query').value.trim();
  if (!query) return;
  const status = $('library-status');
  const list = $('library-results');
  list.replaceChildren();
  setStatus(status, 'Searching…');
  try {
    const libraries = await searchLibraries(query);
    if (!libraries.length) {
      setStatus(status, `No Libby libraries found for “${query}”. Try a city, zip code, or part of the library's name.`);
      return;
    }
    setStatus(status, `${libraries.length} ${libraries.length === 1 ? 'library' : 'libraries'} found. Choose yours:`);
    list.replaceChildren(
      ...libraries.map((lib) =>
        h(
          'li',
          {},
          h(
            'button',
            { type: 'button', dataset: { id: lib.fulfillmentId } },
            h('span', { class: 'lib-name' }, lib.name),
            lib.location && h('span', { class: 'lib-loc' }, `Branch near ${lib.location}`),
          ),
        ),
      ),
    );
  } catch (err) {
    console.error(err);
    setStatus(status, "Couldn't reach Libby's library search. Check your connection and try again.", true);
  }
});

$('library-results').addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-id]');
  if (!button) return;
  const status = $('library-status');
  setStatus(status, 'Loading library…');
  try {
    const lib = await getLibrary(button.dataset.id);
    if (!lib) throw new Error('Library not found');
    state.library = lib;
    localStorage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify(lib));
    setStatus(status, '');
    $('library-results').replaceChildren();
    renderLibrary();
    $('library-change').focus();
  } catch (err) {
    console.error(err);
    setStatus(status, "Couldn't load that library. Please try again.", true);
  }
});

$('library-change').addEventListener('click', () => {
  stopRun();
  state.library = null;
  localStorage.removeItem(LIBRARY_STORAGE_KEY);
  $('results').hidden = true;
  renderLibrary();
  $('library-query').focus();
});

/* ---------- Goodreads file ---------- */

async function handleFile(file) {
  const status = $('file-status');
  if (!file) return;
  stopRun();
  try {
    const text = await file.text();
    const { books, totalRows } = parseGoodreadsCsv(text, window.Papa);
    state.books = books;
    if (!books.length) {
      setStatus(
        status,
        `Read ${totalRows} books from ${file.name}, but none are on your Want to Read shelf.`,
        true,
      );
    } else {
      setStatus(
        status,
        `Found ${books.length} Want to Read ${books.length === 1 ? 'book' : 'books'} in ${file.name} (out of ${totalRows} in your library).`,
      );
    }
  } catch (err) {
    console.error(err);
    state.books = [];
    setStatus(status, err.message || "Couldn't read that file.", true);
  }
  updateCheckButton();
}

$('file-input').addEventListener('change', (e) => handleFile(e.target.files[0]));

const dropzone = $('dropzone');
for (const type of ['dragenter', 'dragover']) {
  dropzone.addEventListener(type, (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  });
}
for (const type of ['dragleave', 'drop']) {
  dropzone.addEventListener(type, () => dropzone.classList.remove('dragover'));
}
dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  handleFile(e.dataTransfer.files[0]);
});
// Dropping a file outside the zone would otherwise navigate away from the page.
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

/* ---------- running the check ---------- */

function updateCheckButton() {
  const button = $('check-button');
  button.disabled = !(state.library && state.books.length) || Boolean(state.controller);
}

function stopRun() {
  state.controller?.abort();
}

$('cancel-button').addEventListener('click', stopRun);

$('check-button').addEventListener('click', runCheck);

async function runCheck() {
  const library = state.library;
  const controller = new AbortController();
  state.controller = controller;
  state.resultsLibrary = library;
  state.rows = state.books.map((book) => ({ book, status: 'pending', result: null }));
  updateCheckButton();

  $('cancel-button').hidden = false;
  $('progress-wrap').hidden = false;
  $('results').hidden = false;
  $('results-library').textContent = library.name;
  const progress = $('progress');
  progress.max = state.rows.length;
  progress.value = 0;

  let done = 0;
  let fromCache = 0;
  let failed = 0;
  const report = () => {
    progress.value = done;
    const extra = [fromCache && `${fromCache} saved from earlier`, failed && `${failed} failed`].filter(Boolean);
    setStatus(
      $('progress-status'),
      `Checked ${done} of ${state.rows.length}${extra.length ? ` (${extra.join(', ')})` : ''}…`,
    );
  };
  report();
  scheduleRender();

  // libby.js caps concurrent requests; queueing every book here is safe.
  await Promise.all(
    state.rows.map(async (row) => {
      try {
        row.result = await checkBook(row.book, library, { signal: controller.signal });
        row.status = 'done';
        if (row.result.cached) fromCache++;
      } catch (err) {
        if (controller.signal.aborted) return;
        console.error(row.book.title, err);
        row.status = 'error';
        row.error = err;
        failed++;
      }
      done++;
      report();
      scheduleRender();
    }),
  );

  state.controller = null;
  $('cancel-button').hidden = true;
  updateCheckButton();
  const stopped = controller.signal.aborted;
  setStatus(
    $('progress-status'),
    stopped
      ? `Stopped after ${done} of ${state.rows.length} books.`
      : `Done: checked ${state.rows.length} books${fromCache ? ` (${fromCache} from results saved in the last 12 hours)` : ''}.` +
          (failed ? ` ${failed} couldn't be checked; try again later.` : ''),
    failed > 0,
  );
  renderResults();
}

/* ---------- derived row data ---------- */

function formatWait(days) {
  if (days == null) return 'unknown wait';
  if (days < 7) return `~${Math.max(1, Math.round(days))} ${Math.round(days) === 1 ? 'day' : 'days'}`;
  const weeks = Math.round(days / 7);
  return `~${weeks} ${weeks === 1 ? 'week' : 'weeks'}`;
}

function matches(row) {
  return row.status === 'done' ? FORMATS.map((f) => row.result[f]).filter(Boolean) : [];
}

/** Matches good enough to drive "available now" and the wait sort; low-confidence ones are shown but flagged. */
function confidentMatches(row) {
  return matches(row).filter((m) => m.confidence !== 'low');
}

function isAvailable(row) {
  return confidentMatches(row).some((m) => m.isAvailable);
}

const UNKNOWN_WAIT = 9999;
const LOW_CONFIDENCE_OFFSET = 100_000; // only-doubtful rows sort after every confident row, before "not at library"

/** Days until the soonest copy (0 = now). Infinity when not owned, NaN while pending. */
function soonestWait(row) {
  if (row.status !== 'done') return NaN;
  const waitOf = (m) => (m.isAvailable ? 0 : (m.waitDays ?? UNKNOWN_WAIT));
  const confident = confidentMatches(row);
  if (confident.length) return Math.min(...confident.map(waitOf));
  const doubtful = matches(row);
  return doubtful.length ? LOW_CONFIDENCE_OFFSET + Math.min(...doubtful.map(waitOf)) : Infinity;
}

function bestConfidence(row) {
  return Math.max(0, ...matches(row).map((m) => CONFIDENCE_RANK[m.confidence]));
}

function formatRank(row, format) {
  if (row.status !== 'done') return NaN;
  const m = row.result[format];
  if (!m) return Infinity;
  const rank = m.isAvailable ? -1 : (m.waitDays ?? UNKNOWN_WAIT);
  return m.confidence === 'low' ? LOW_CONFIDENCE_OFFSET + rank : rank;
}

function bookshopUrl(book) {
  return `https://bookshop.org/search?keywords=${encodeURIComponent(`${book.title.replace(/\s*\([^)]*\)/g, '')} ${book.author}`)}`;
}

const FILTERS = {
  all: () => true,
  available: isAvailable,
  ebook: (row) => Boolean(row.status === 'done' && row.result.ebook),
  audiobook: (row) => Boolean(row.status === 'done' && row.result.audiobook),
  missing: (row) => row.status === 'done' && !matches(row).length,
};

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true, ignorePunctuation: true });
const byNumber = (a, b) => (Number.isNaN(a) ? 1 : 0) - (Number.isNaN(b) ? 1 : 0) || (a === b ? 0 : a < b ? -1 : 1);

const sortTitle = (title) => title.replace(/^(the|a|an)\s+/i, '');

const SORTS = {
  title: (a, b) => collator.compare(sortTitle(a.book.title), sortTitle(b.book.title)),
  author: (a, b) => collator.compare(a.book.author, b.book.author),
  ebook: (a, b) => byNumber(formatRank(a, 'ebook'), formatRank(b, 'ebook')),
  audiobook: (a, b) => byNumber(formatRank(a, 'audiobook'), formatRank(b, 'audiobook')),
  wait: (a, b) => byNumber(soonestWait(a), soonestWait(b)),
  match: (a, b) => bestConfidence(b) - bestConfidence(a),
};

function sortedVisibleRows() {
  const { key, dir } = state.sort;
  const filter = FILTERS[state.filter];
  return state.rows
    .filter(filter)
    .sort((a, b) => dir * SORTS[key](a, b) || SORTS.wait(a, b) || SORTS.title(a, b));
}

/* ---------- rendering ---------- */

function formatCell(row, format) {
  if (row.status === 'pending') return h('span', { class: 'badge pending' }, 'Checking…');
  if (row.status === 'error') return h('span', { class: 'badge error' }, 'Error');
  const m = row.result[format];
  if (!m) return h('span', { class: 'badge none' }, 'Not at library');
  const lowNote = m.confidence === 'low' && h('span', { class: 'meta conf-low' }, 'Possible match; check title');
  if (m.isAvailable) {
    const copies = m.alwaysAvailable
      ? 'Always available'
      : m.availableCopies != null && m.ownedCopies != null && `${m.availableCopies} of ${m.ownedCopies} copies free`;
    return [h('span', { class: 'badge available' }, 'Available'), copies && h('span', { class: 'meta' }, copies), lowNote];
  }
  return [
    h('span', { class: 'badge waitlist' }, 'Wait list'),
    h('span', { class: 'meta' }, formatWait(m.waitDays)),
    lowNote,
  ];
}

function waitCell(row) {
  if (row.status !== 'done') return '';
  const found = matches(row);
  if (!found.length) return '—';
  if (isAvailable(row)) return h('span', { class: 'badge available' }, 'Available now');
  const confident = confidentMatches(row);
  if (!confident.length) return h('span', { class: 'conf-low' }, 'Only a possible match; check it in Libby');
  const soonest = confident.reduce((a, b) => ((a.waitDays ?? UNKNOWN_WAIT) <= (b.waitDays ?? UNKNOWN_WAIT) ? a : b));
  return [
    `${formatWait(soonest.waitDays)} (${FORMAT_LABEL[soonest.format].toLowerCase()})`,
    ...confident.map((m) =>
      h(
        'span',
        { class: 'meta' },
        `${FORMAT_LABEL[m.format]}: ${m.holdsCount ?? '?'} ${m.holdsCount === 1 ? 'hold' : 'holds'} on ${m.ownedCopies ?? '?'} ${m.ownedCopies === 1 ? 'copy' : 'copies'}`,
      ),
    ),
  ];
}

function matchCell(row) {
  if (row.status !== 'done') return '';
  const found = matches(row);
  if (!found.length) return '—';
  const best = found.reduce((a, b) => (CONFIDENCE_RANK[b.confidence] > CONFIDENCE_RANK[a.confidence] ? b : a));
  const label = { high: 'High', medium: 'Medium', low: 'Low' }[best.confidence];
  return [
    h('span', { class: best.confidence === 'low' ? 'conf-low' : null }, label),
    best.confidence !== 'high' && h('span', { class: 'meta' }, `Libby: ${best.title} by ${best.author}`),
  ];
}

function linksCell(row) {
  const links = [];
  if (row.status === 'done') {
    const found = matches(row);
    for (const m of found) {
      const label = found.length > 1 ? `Open ${FORMAT_LABEL[m.format].toLowerCase()} in Libby` : 'Open in Libby';
      links.push(
        h(
          'a',
          {
            href: libbyTitleUrl(state.resultsLibrary.key, m.id, row.result.query),
            target: '_blank',
            rel: 'noopener',
            'aria-label': `${label}: ${row.book.title}`,
          },
          label,
        ),
      );
    }
  }
  links.push(
    h(
      'a',
      { href: bookshopUrl(row.book), target: '_blank', rel: 'noopener', 'aria-label': `Buy ${row.book.title} on Bookshop.org` },
      'Buy on Bookshop.org',
    ),
  );
  return links;
}

/** One wrapper per cell so the small-screen card layout gets exactly two grid items: label and content. */
function cell(label, content, className) {
  return h('td', { 'data-label': label, class: className }, h('div', {}, content));
}

function renderRow(row) {
  const { book } = row;
  const meta = [
    book.pages && `${book.pages} pages`,
    book.avgRating && `★ ${book.avgRating.toFixed(2)}`,
    book.dateAdded && `added ${book.dateAdded}`,
  ].filter(Boolean);
  return h(
    'tr',
    {},
    cell('Title', [
      h('span', { class: 'book-title' }, book.title),
      meta.length && h('span', { class: 'meta' }, meta.join(' · ')),
    ]),
    cell('Author', book.author),
    cell('Ebook', formatCell(row, 'ebook')),
    cell('Audiobook', formatCell(row, 'audiobook')),
    cell('Holds / wait', waitCell(row)),
    cell('Match', matchCell(row)),
    cell('Links', linksCell(row), 'links'),
  );
}

function renderResults() {
  const visible = sortedVisibleRows();
  $('results-body').replaceChildren(...visible.map(renderRow));
  $('empty-filter').hidden = visible.length > 0;

  for (const [name, fn] of Object.entries(FILTERS)) {
    document.querySelector(`[data-count="${name}"]`).textContent = `(${state.rows.filter(fn).length})`;
  }
  const doneRows = state.rows.filter((r) => r.status === 'done');
  const available = doneRows.filter(isAvailable).length;
  const missing = doneRows.filter(FILTERS.missing).length;
  $('summary').textContent =
    `${state.rows.length} books · ${available} available now · ` +
    `${doneRows.length - available - missing} on a wait list · ${missing} not at this library`;

  for (const th of document.querySelectorAll('th[data-sort]')) {
    if (th.dataset.sort === state.sort.key) th.setAttribute('aria-sort', state.sort.dir === 1 ? 'ascending' : 'descending');
    else th.removeAttribute('aria-sort');
  }
}

let renderQueued = false;
function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    renderResults();
  });
}

document.querySelector('#results-table thead').addEventListener('click', (event) => {
  const th = event.target.closest('th[data-sort]');
  if (!th) return;
  const key = th.dataset.sort;
  state.sort = { key, dir: state.sort.key === key ? -state.sort.dir : 1 };
  renderResults();
});

document.querySelector('.filters').addEventListener('change', (event) => {
  state.filter = event.target.value;
  renderResults();
});

/* ---------- export ---------- */

function csvForFormat(m) {
  if (!m) return { status: 'Not at library', copies: '', available: '', holds: '', wait: '' };
  return {
    status: m.isAvailable ? 'Available' : 'Wait list',
    copies: m.ownedCopies ?? '',
    available: m.availableCopies ?? '',
    holds: m.holdsCount ?? '',
    wait: m.isAvailable ? 0 : (m.waitDays ?? ''),
  };
}

$('export-button').addEventListener('click', () => {
  const lib = state.resultsLibrary;
  const records = sortedVisibleRows().map((row) => {
    const done = row.status === 'done';
    const e = csvForFormat(done ? row.result.ebook : null);
    const a = csvForFormat(done ? row.result.audiobook : null);
    const best = matches(row).reduce(
      (x, y) => (!x || CONFIDENCE_RANK[y.confidence] > CONFIDENCE_RANK[x.confidence] ? y : x),
      null,
    );
    const link = (m) => (m ? libbyTitleUrl(lib.key, m.id, row.result.query) : '');
    return {
      Title: row.book.title,
      Author: row.book.author,
      ISBN13: row.book.isbn13,
      'Date Added': row.book.dateAdded,
      Pages: row.book.pages ?? '',
      'Goodreads Avg Rating': row.book.avgRating ?? '',
      'Ebook Status': done ? e.status : row.status,
      'Ebook Copies': e.copies,
      'Ebook Available': e.available,
      'Ebook Holds': e.holds,
      'Ebook Est. Wait (days)': e.wait,
      'Audiobook Status': done ? a.status : row.status,
      'Audiobook Copies': a.copies,
      'Audiobook Available': a.available,
      'Audiobook Holds': a.holds,
      'Audiobook Est. Wait (days)': a.wait,
      'Match Confidence': best?.confidence ?? '',
      'Libby Title': best ? `${best.title} by ${best.author}` : '',
      'Libby Ebook Link': link(done && row.result.ebook),
      'Libby Audiobook Link': link(done && row.result.audiobook),
      'Bookshop.org Link': bookshopUrl(row.book),
    };
  });
  const csv = window.Papa.unparse(records);
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const today = new Date().toLocaleDateString('sv'); // YYYY-MM-DD in local time
  const a = h('a', { href: url, download: `libby-availability-${lib.key}-${today}.csv` });
  document.body.append(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
});

$('clear-cache-button').addEventListener('click', () => {
  pruneCache({ all: true });
  if (state.books.length && state.library && !state.controller) runCheck();
});

/* ---------- start ---------- */

pruneCache();
renderLibrary();
