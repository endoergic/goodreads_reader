# Shelf Check

See which books on your Goodreads **Want to Read** shelf you can borrow from your library on **Libby** right now.

Drop in your Goodreads export, pick your library, and get a sortable table showing ebook and audiobook availability,
holds, estimated wait, and an **Open in Libby** link for each book. Available-now books come first.

![Results table on desktop](docs/screenshot-desktop.png)

<img src="docs/screenshot-mobile.png" alt="Results on a phone" width="300">

## Privacy

- Your Goodreads file is read **inside your browser** and is never uploaded anywhere.
- The only data that leaves your device is each book's **title and author**, sent to OverDrive (the company behind
  Libby) to search your library's catalog.
- Your chosen library and recent search results (for 12 hours) are kept in your browser's local storage. Nothing else is
  stored, and there are no accounts, analytics, or cookies.

## How to use it

1. **Choose your library.** Search by library name, city, or zip code, then pick yours. It's remembered next time.
2. **Export your Goodreads library.** Goodreads no longer has a public API, so the export file is the only way in:
   1. In a web browser (the Goodreads phone app can't do this), go to
      [My Books → Import and export](https://www.goodreads.com/review/import).
   2. Click **Export Library** at the top.
   3. After a moment a link **Your export from (date)** appears. Click it to download
      `goodreads_library_export.csv`.
3. **Drop the file** on the page (or tap **Choose file**) and press **Check availability**.

**Checking a friend's list?** Goodreads only exports your own library. [`export.html`](export.html) has a bookmarklet
that saves any shelf you can see while signed in (for example a friend's Want to Read list) as a CSV in Goodreads'
export format. It can also convert a saved copy of the shelf page. See [Exporting someone else's shelf](#exporting-someone-elses-shelf).

In the results you can:

- **Sort** by any column (click or press Enter on a column header).
- **Filter** to *Available now*, *Ebooks*, *Audiobooks*, or *Not at this library*.
- **Download a CSV** of the books currently shown.
- Use **Buy on Bookshop.org** to search for a book at independent bookstores.

### Reading the results

| Column | Meaning |
| --- | --- |
| Ebook / Audiobook | **Available** (with free copies), **Wait list** (with estimated wait), or **Not at library** |
| Holds / est. wait | The soonest you could get either format, and holds versus copies for each |
| Match | How sure the app is that the Libby title is your book. **Low** matches show the Libby title so you can check it, and don't count as "available now" |

Wait times are OverDrive's own estimates, the same ones Libby shows.

## How it works

It's a static site with no build step and no server: `index.html`, `styles.css`, ES modules in `js/`, and a vendored copy
of [PapaParse](https://www.papaparse.com/) for CSV parsing.

| File | Role |
| --- | --- |
| `js/goodreads.js` | Parses the export, keeps `Exclusive Shelf = to-read`, cleans the `="…"` ISBN wrapping |
| `js/libby.js` | **Every** network call to OverDrive/Libby: library search, catalog search, deep links, retry/backoff, concurrency limit |
| `js/match.js` | Fuzzy matching of Goodreads rows to OverDrive titles |
| `js/checker.js` | Per-book lookup: cache → search → match → cache (12-hour TTL in `localStorage`) |
| `js/app.js` | UI |

### OverDrive endpoints

These are undocumented. They were found by watching libbyapp.com's own network traffic, and all of them send
`Access-Control-Allow-Origin: *`.

| Purpose | Endpoint |
| --- | --- |
| Library search (Libby's "Search For A Library") | `GET https://locate.libbyapp.com/autocomplete/{query}`. Use `branches[].systems[].fulfillmentId` |
| Library details → Libby key | `GET https://thunder.api.overdrive.com/v2/libraries/{fulfillmentId}`. `preferredKey` is the Libby URL key (e.g. `losangeles` → `lapl`) |
| Catalog search | `GET https://thunder.api.overdrive.com/v2/libraries/{key}/media?query=…&perPage=24[&mediaTypes=ebook\|audiobook]` |
| Open in Libby | `https://libbyapp.com/search/{key}/search/query-{query}/page-1/{titleId}`, the same shape Libby's search results link to |

Fields used from each media item: `type.id` (`ebook` / `audiobook`), `isAvailable`, `ownedCopies`, `availableCopies`,
`holdsCount`, `estimatedWaitDays` (OverDrive fills this in even for available titles, so it's ignored then),
`availabilityType` (`always` = simultaneous use), `isOwned`, `languages`, `subjects`, `creators`, and
`formats[].identifiers` (ISBNs).

### Matching

Libby editions rarely share the print ISBN, so each book is searched by **main title + author last name**.

- Titles are compared after removing series info like `(Dune, #1)`, subtitles, edition words ("Omnibus",
  "Deluxe Edition"), leading articles, accents, and punctuation.
- An author matches when the last name is among the creators and the first initial agrees (so Brian Herbert isn't
  Frank Herbert), or when the full name appears in either order (Liu Cixin / Cixin Liu). Honorifics ("Rabbi",
  "Dr.") are ignored, creator names that list several people are split up, and Goodreads "Additional Authors" count
  too.
- Catalog records with zero licensed copies count as "not at library".
- An ISBN match is a tiebreaker that also raises confidence.
- Among equal matches the app prefers your library's language, then prose over graphic-novel adaptations (unless the
  Goodreads book looks like a comic), then whichever copy is available or has the shortest wait.
- Translations with a different title, and same-title books by a different author, are marked **Low**.
- If the first page of results is cut off and a format is missing or doubtful, it searches once more filtered to that
  format. Popular series can push the right edition off the first page.

### Politeness

At most 4 requests run at once. Failed requests (network errors, HTTP 429 and 5xx) retry with exponential backoff and
jitter, respecting `Retry-After`. Results are cached for 12 hours, so re-running the same list costs nothing.

### If OverDrive blocks cross-origin requests

All endpoints live in `js/libby.js`. Deploy a small proxy (for example a Cloudflare Worker that forwards
`/v2/*` to `thunder.api.overdrive.com` and `/autocomplete/*` to `locate.libbyapp.com`) and point the app at it:

```js
// js/app.js
import { configure } from './libby.js';
configure({ thunderBase: 'https://your-worker.example.workers.dev', locateBase: 'https://your-worker.example.workers.dev' });
```

## Exporting someone else's shelf

Goodreads shows shelf pages (`/review/list/{user}?shelf=…`) only to signed-in visitors, removed shelf RSS feeds, and
puts its pages behind AWS bot protection. A server can't fetch them, but the signed-in user's own browser can.

- **Bookmarklet** (`export.html`, crawler in `tools/list-export.js`). Clicked on a goodreads.com shelf, it loads the
  crawler module from this site. The crawler fetches the shelf's pages same-origin with the user's session
  (`per_page=100`, then follows the `#reviewPagination a[rel=next]` links, 1.5 s apart) and downloads the CSV. The
  bookmark itself only loads the script, so fixes ship without anyone re-installing it.
- **Saved page**: the same parser (`js/goodreads-list.js`) reads a page saved with "Save Page As" after scrolling
  to the end, using `og:url` to tell which user and shelf it is.

The parser reads the row cells (`td.field.title|author|isbn|isbn13|num_pages|avg_rating|date_pub|date_pub_edition|date_added|format`).
They're in the HTML even when the list view hides those columns. The CSV uses the official export's columns and
quoting, so Shelf Check and other tools that read Goodreads exports accept it. This depends on Goodreads' page
markup and will break when that changes. It also scrapes pages, which Goodreads' terms don't allow, so it only
reads shelves the user can already see.

## Development

```sh
npm start      # serves the site at http://localhost:8000 (python3 http.server); ES modules need http://
npm test       # node --test: CSV parsing and matching
```

`sample/goodreads_library_export_sample.csv` is a small fake export for trying things out.

## Deployment

`.github/workflows/pages.yml` runs the tests and publishes the site to GitHub Pages on every push to `main`.
One-time setup: **Settings → Pages → Build and deployment → Source: GitHub Actions**.

## Not affiliated

Not affiliated with Goodreads, Amazon, OverDrive, Libby, or Bookshop.org.
