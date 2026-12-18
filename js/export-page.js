import { describeListUrl, exportFileName, listUrlOf, parseListDocument, toGoodreadsCsv } from './goodreads-list.js';

const $ = (id) => document.getElementById(id);

// The bookmarklet only loads the crawler from this site, so fixes ship without anyone re-installing it.
const crawlerUrl = new URL('tools/list-export.js', location.href).href;
$('bookmarklet').href =
  `javascript:(()=>{const s=document.createElement('script');s.type='module';` +
  `s.src=${JSON.stringify(crawlerUrl)}+'?t='+Date.now();document.body.append(s)})()`;
$('bookmarklet').addEventListener('click', (e) => {
  e.preventDefault();
  alert('Drag this button to your bookmarks bar, then click it while viewing a shelf on goodreads.com.');
});

function setStatus(message, isError = false) {
  const el = $('file-status');
  el.textContent = message;
  el.classList.toggle('error', isError);
}

async function convert(file) {
  if (!file) return;
  const doc = new DOMParser().parseFromString(await file.text(), 'text/html');
  const listUrl = listUrlOf(doc, 'https://www.goodreads.com/review/list/');
  const { books } = parseListDocument(doc, listUrl);
  if (!books.length) {
    setStatus("No books found in that file. Save the shelf page itself (goodreads.com/review/list/…) and try again.", true);
    return;
  }
  const info = describeListUrl(listUrl);
  const href = URL.createObjectURL(new Blob([toGoodreadsCsv(books, info.shelf)], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = href;
  a.download = exportFileName(info);
  document.body.append(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(href);

  const total = Number(/\((\d+) books?\)/.exec(doc.title)?.[1]);
  const missing = total > books.length ? ` The shelf has ${total}; scroll to the bottom before saving to get them all.` : '';
  setStatus(`Downloaded ${books.length} books as ${a.download}.${missing}`, Boolean(missing));
}

$('file-input').addEventListener('change', (e) => convert(e.target.files[0]));
const dropzone = $('dropzone');
for (const type of ['dragenter', 'dragover']) {
  dropzone.addEventListener(type, (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  });
}
for (const type of ['dragleave', 'drop']) dropzone.addEventListener(type, () => dropzone.classList.remove('dragover'));
dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  convert(e.dataTransfer.files[0]);
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());
