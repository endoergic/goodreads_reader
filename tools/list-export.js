// Runs on goodreads.com (loaded by the bookmarklet on export.html).
// Walks every page of the shelf you're looking at, using your own signed-in session,
// and downloads it as a CSV in Goodreads' export format. Nothing is sent anywhere else.

import { describeListUrl, exportFileName, parseListDocument, toGoodreadsCsv } from '../js/goodreads-list.js';

const DELAY_MS = 1500; // between page requests: a person paging through slowly, not a crawler
const MAX_PAGES = 200;

function panel() {
  const box = document.createElement('div');
  box.setAttribute('role', 'status');
  box.setAttribute('aria-live', 'polite');
  box.style.cssText =
    'position:fixed;top:16px;right:16px;z-index:2147483647;max-width:340px;padding:14px 16px;' +
    'background:#fff;color:#1d1b18;border:2px solid #0b5d4f;border-radius:8px;' +
    'font:15px/1.4 system-ui,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.2)';
  const text = document.createElement('p');
  text.style.margin = '0 0 8px';
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Stop';
  button.style.cssText = 'font:inherit;padding:4px 12px;border:1px solid #0b5d4f;border-radius:6px;background:#fff;color:#0b5d4f;cursor:pointer';
  box.append(text, button);
  document.body.append(box);
  return {
    set: (message) => (text.textContent = message),
    onButton: (fn) => (button.onclick = fn),
    done: () => {
      button.textContent = 'Close';
      button.onclick = () => box.remove();
    },
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchPage(url) {
  const response = await fetch(url, { credentials: 'same-origin' });
  if (/\/user\/(sign_in|new)/.test(response.url)) {
    throw new Error('Goodreads asked you to sign in. Sign in, open the shelf again, and click the bookmark.');
  }
  if (!response.ok) throw new Error(`Goodreads returned HTTP ${response.status}.`);
  const html = await response.text();
  if (!html) throw new Error("Goodreads' bot check interrupted the export. Reload the page and click the bookmark again.");
  return new DOMParser().parseFromString(html, 'text/html');
}

async function run() {
  const { userId, shelf } = describeListUrl(location.href);
  if (!userId) {
    alert("Open someone's shelf on goodreads.com first (e.g. their \"Want to Read\" list), then click this bookmark again.");
    return;
  }

  const ui = panel();
  let stopped = false;
  ui.onButton(() => (stopped = true));

  const start = new URL(location.href);
  start.searchParams.set('page', '1');
  start.searchParams.set('per_page', '100');

  const books = [];
  const seen = new Set();
  const visited = new Set();
  let url = start.href;
  let problem = '';
  try {
    for (let page = 1; url && page <= MAX_PAGES && !stopped; page++) {
      ui.set(`Reading page ${page}… ${books.length} books so far.`);
      visited.add(url);
      const result = parseListDocument(await fetchPage(url), url);
      for (const book of result.books) {
        if (seen.has(book.reviewId)) continue;
        seen.add(book.reviewId);
        books.push(book);
      }
      if (!result.books.length || !result.nextUrl || visited.has(result.nextUrl)) break;
      url = result.nextUrl;
      await sleep(DELAY_MS);
    }
  } catch (err) {
    if (!books.length) {
      ui.set(err.message);
      ui.done();
      return;
    }
    problem = `${err.message} Saved what was read before that: `;
  }

  const csv = toGoodreadsCsv(books, shelf);
  const href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = href;
  a.download = exportFileName({ userId, shelf });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
  ui.set(`${problem}${stopped ? 'Stopped. ' : ''}Downloaded ${books.length} books as ${a.download}. Drop it into Shelf Check.`);
  ui.done();
}

if (!window.__shelfCheckExportRunning) {
  window.__shelfCheckExportRunning = true;
  run().finally(() => (window.__shelfCheckExportRunning = false));
}
