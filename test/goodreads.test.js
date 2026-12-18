import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { GoodreadsFormatError, parseGoodreadsCsv } from '../js/goodreads.js';

const Papa = createRequire(import.meta.url)('../vendor/papaparse.min.js');
const sample = readFileSync(new URL('../sample/goodreads_library_export_sample.csv', import.meta.url), 'utf8');

test('keeps only the to-read shelf', () => {
  const { books, totalRows } = parseGoodreadsCsv(sample, Papa);
  assert.equal(totalRows, 10);
  assert.equal(books.length, 8);
  assert.ok(!books.some((b) => b.title === 'The Catcher in the Rye' || b.title === 'Fahrenheit 451'));
});

test('strips the ="…" wrapper from ISBNs and leaves empty ones empty', () => {
  const { books } = parseGoodreadsCsv(sample, Papa);
  const dune = books.find((b) => b.title.startsWith('Dune'));
  assert.equal(dune.isbn, '0441172717');
  assert.equal(dune.isbn13, '9780441172719');
  const sapiens = books.find((b) => b.title.startsWith('Sapiens'));
  assert.equal(sapiens.isbn13, '');
});

test('handles commas and escaped quotes in titles', () => {
  const { books } = parseGoodreadsCsv(sample, Papa);
  assert.ok(books.some((b) => b.title === 'Tomorrow, and Tomorrow, and Tomorrow'));
  assert.ok(books.some((b) => b.title === 'The "Unfindable" Pamphlet, Vol. 2: Notes'));
});

test('parses additional authors, numbers and dates', () => {
  const { books } = parseGoodreadsCsv(sample, Papa);
  const omens = books.find((b) => b.title.startsWith('Good Omens'));
  assert.deepEqual(omens.additionalAuthors, ['Neil Gaiman']);
  assert.equal(omens.pages, 491);
  assert.equal(omens.avgRating, 4.25);
  assert.equal(omens.dateAdded, '2024-06-30');
});

test('tolerates a UTF-8 BOM and CRLF line endings', () => {
  const { books } = parseGoodreadsCsv(`\uFEFF${sample.replace(/\n/g, '\r\n')}`, Papa);
  assert.equal(books.length, 8);
});

test('rejects files that are not a Goodreads export', () => {
  assert.throws(() => parseGoodreadsCsv('name,email\nA,b@c.d\n', Papa), GoodreadsFormatError);
});
