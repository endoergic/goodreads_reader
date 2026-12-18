import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildQuery, isbn10to13, lastName, pickBest, titleSimilarity } from '../js/match.js';

// Items shaped like real thunder.api.overdrive.com /v2/libraries/{key}/media responses.
function item(overrides) {
  return {
    id: '1',
    title: 'Dune',
    subtitle: null,
    firstCreatorName: 'Frank Herbert',
    creators: [{ name: 'Frank Herbert', role: 'Author' }],
    type: { id: 'ebook', name: 'eBook' },
    formats: [{ id: 'ebook-overdrive', identifiers: [{ type: 'ISBN', value: '9781101658055' }] }],
    languages: [{ id: 'en', name: 'English' }],
    isOwned: true,
    isAvailable: false,
    ownedCopies: 23,
    availableCopies: 0,
    holdsCount: 178,
    estimatedWaitDays: 109,
    availabilityType: 'normal',
    ...overrides,
  };
}

const dune = { title: 'Dune (Dune, #1)', author: 'Frank Herbert', additionalAuthors: [], isbn: '', isbn13: '9780441172719' };

test('title similarity ignores series, subtitles, articles and punctuation', () => {
  assert.equal(titleSimilarity('Dune (Dune, #1)', 'Dune'), 1);
  assert.equal(titleSimilarity('Sapiens: A Brief History of Humankind', 'Sapiens', 'A Brief History of Humankind'), 1);
  assert.equal(titleSimilarity('The Hobbit, or There and Back Again', 'Hobbit'), 1);
  assert.equal(titleSimilarity('Cien años de soledad', 'Cien Anos de Soledad'), 1);
  assert.ok(titleSimilarity('Dune', 'Dune Messiah') < 0.5);
});

test('last name skips suffixes and initials', () => {
  assert.equal(lastName('J.R.R. Tolkien'), 'tolkien');
  assert.equal(lastName('Martin Luther King Jr.'), 'king');
  assert.equal(lastName('Gabriel García Márquez'), 'marquez');
});

test('picks the right edition per format and ignores sequels', () => {
  const items = [
    item({ id: 'messiah', title: 'Dune Messiah' }),
    item({ id: 'ebook-en' }),
    item({ id: 'audio', type: { id: 'audiobook' }, isAvailable: true, availableCopies: 2, estimatedWaitDays: 3 }),
  ];
  const r = pickBest(dune, items);
  assert.equal(r.ebook.id, 'ebook-en');
  assert.equal(r.ebook.confidence, 'high');
  assert.equal(r.ebook.waitDays, 109);
  assert.equal(r.audiobook.id, 'audio');
  assert.equal(r.audiobook.isAvailable, true);
  assert.equal(r.audiobook.waitDays, 0, 'estimatedWaitDays is ignored for available titles');
});

test('prefers the library language over an available translation with the same title', () => {
  const items = [
    item({ id: 'es', languages: [{ id: 'es' }], isAvailable: true, availableCopies: 3 }),
    item({ id: 'en' }),
  ];
  assert.equal(pickBest(dune, items, { language: 'en' }).ebook.id, 'en');
});

test('rejects summaries/study guides by other authors and unowned titles', () => {
  const book = { title: 'Project Hail Mary', author: 'Andy Weir', additionalAuthors: [], isbn: '', isbn13: '' };
  const items = [
    item({ id: 'summary', title: "Summary of Andy Weir's Project Hail Mary", firstCreatorName: 'Falcon Press', creators: [{ name: 'Falcon Press' }] }),
    item({ id: 'unowned', title: 'Project Hail Mary', firstCreatorName: 'Andy Weir', creators: [{ name: 'Andy Weir' }], isOwned: false }),
  ];
  assert.deepEqual(pickBest(book, items), { ebook: null, audiobook: null });
});

test('same title by a different author is only a low-confidence match', () => {
  const r = pickBest(dune, [item({ firstCreatorName: 'Someone Else', creators: [{ name: 'Someone Else' }] })]);
  assert.equal(r.ebook.confidence, 'low');
});

test('an ISBN match makes a loose title match high confidence', () => {
  const book = { ...dune, title: 'Dune: Deluxe Edition', isbn13: '9781101658055' };
  const r = pickBest(book, [item({ title: 'Dune', subtitle: 'The Classic', firstCreatorName: 'X', creators: [] })]);
  assert.equal(r.ebook.confidence, 'high');
  assert.equal(r.ebook.isbnMatch, true);
});

test('co-authors listed under Additional Authors count', () => {
  const book = { title: 'Good Omens', author: 'Terry Pratchett', additionalAuthors: ['Neil Gaiman'], isbn: '', isbn13: '' };
  const r = pickBest(book, [item({ title: 'Good Omens', firstCreatorName: 'Neil Gaiman', creators: [{ name: 'Neil Gaiman' }] })]);
  assert.equal(r.ebook.confidence, 'medium');
});

test('a spin-off whose title starts with the book title, by a relative, loses to the book', () => {
  // Real LAPL items for "Dune herbert": "Dune: The Lady of Caladan" is by Brian Herbert & Kevin J. Anderson.
  const audio = { type: { id: 'audiobook' } };
  const caladan = item({
    ...audio,
    id: 'caladan',
    title: 'Dune: The Lady of Caladan',
    firstCreatorName: 'Brian Herbert',
    creators: [{ name: 'Brian Herbert' }, { name: 'Kevin J. Anderson' }, { name: 'Scott Brick', role: 'Narrator' }],
    isAvailable: true,
  });
  assert.equal(pickBest(dune, [caladan]).audiobook.confidence, 'low');
  assert.equal(pickBest(dune, [caladan, item({ ...audio, id: 'novel' })]).audiobook.id, 'novel');
});

test('graphic-novel adaptations rank below the novel unless the Goodreads book is a comic', () => {
  const graphic = item({
    id: 'graphic',
    creators: [{ name: 'Frank Herbert' }, { name: 'Brian Herbert' }, { name: 'Raúl Allén', role: 'Illustrator' }],
    subjects: [{ id: '12', name: 'Comic and Graphic Books' }],
    isAvailable: true,
    estimatedWaitDays: 11,
  });
  const novel = item({ id: 'novel', subjects: [{ id: '26', name: 'Fiction' }] });
  assert.equal(pickBest(dune, [graphic, novel]).ebook.id, 'novel');
  assert.equal(pickBest({ ...dune, title: 'Dune: The Graphic Novel, Book 1' }, [graphic, novel]).ebook.id, 'graphic');
});

test('a translation with a different title is only a low-confidence match', () => {
  const book = { title: 'Project Hail Mary', author: 'Andy Weir', additionalAuthors: [], isbn: '', isbn13: '' };
  const spanish = item({
    type: { id: 'audiobook' },
    title: 'Proyecto Hail Mary (castellano)',
    firstCreatorName: 'Andy Weir',
    creators: [{ name: 'Andy Weir' }],
    languages: [{ id: 'es' }],
  });
  assert.equal(pickBest(book, [spanish], { language: 'en' }).audiobook.confidence, 'low');
});

test('author names match across initials spacing and name order', () => {
  const tolkien = { title: 'The Hobbit', author: 'J.R.R. Tolkien', additionalAuthors: [], isbn: '', isbn13: '' };
  const hobbit = item({ title: 'The Hobbit', firstCreatorName: 'J. R. R. Tolkien', creators: [{ name: 'J. R. R. Tolkien' }] });
  assert.equal(pickBest(tolkien, [hobbit]).ebook.confidence, 'high');
  const liu = { title: 'The Three-Body Problem', author: 'Liu Cixin', additionalAuthors: [], isbn: '', isbn13: '' };
  const tbp = item({ title: 'The Three-Body Problem', firstCreatorName: 'Cixin Liu', creators: [{ name: 'Cixin Liu' }] });
  assert.equal(pickBest(liu, [tbp]).ebook.confidence, 'high');
});

test('several people packed into one creator name are split before comparing authors', () => {
  // Real LAPL audiobook returned for "Tribes: We Need You to Lead Us" by Seth Godin.
  const book = { title: 'Tribes: We Need You to Lead Us', author: 'Seth Godin', additionalAuthors: [], isbn: '', isbn13: '' };
  const other = item({
    title: 'Tribes',
    subtitle: 'The Ultimate Guide to Create a Following for Your Business Using Social Media',
    firstCreatorName: 'Seth C. Clow and Thorben Porche Godin',
    creators: [{ name: 'Seth C. Clow and Thorben Porche Godin' }],
  });
  assert.equal(pickBest(book, [other]).ebook.confidence, 'low');
});

test('honorifics do not break author matching', () => {
  const book = { title: 'Thou Shall Prosper', author: 'Rabbi Daniel Lapin', additionalAuthors: [], isbn: '', isbn13: '' };
  const r = pickBest(book, [item({ title: 'Thou Shall Prosper', firstCreatorName: 'Daniel Lapin', creators: [{ name: 'Daniel Lapin' }] })]);
  assert.equal(r.ebook.confidence, 'high');
});

test('records with zero licensed copies count as not at the library; always-available ones count', () => {
  assert.equal(pickBest(dune, [item({ ownedCopies: 0, estimatedWaitDays: null })]).ebook, null);
  const always = item({ availabilityType: 'always', ownedCopies: null, availableCopies: null, isAvailable: true });
  assert.equal(pickBest(dune, [always]).ebook.isAvailable, true);
});

test('edition words like "Omnibus" are dropped from the query and title comparison', () => {
  const wool = { title: 'Wool Omnibus (Silo, #1)', author: 'Hugh Howey', additionalAuthors: [], isbn: '', isbn13: '' };
  assert.equal(buildQuery(wool), 'Wool howey');
  const r = pickBest(wool, [item({ title: 'Wool', firstCreatorName: 'Hugh Howey', creators: [{ name: 'Hugh Howey' }] })]);
  assert.equal(r.ebook.confidence, 'high');
});

test('title and subtitle in a different order still match', () => {
  // Goodreads "Cher: The Memoir, Part One" vs OverDrive title "Cher, Part One" + subtitle "The Memoir".
  assert.equal(titleSimilarity('Cher: The Memoir, Part One', 'Cher, Part One', 'The Memoir'), 1);
  assert.ok(titleSimilarity('Dune Messiah', 'Dune', 'Messiah Edition') < 0.92);
});

test('query uses the main title and author last name', () => {
  assert.equal(buildQuery(dune), 'Dune herbert');
  assert.equal(buildQuery({ title: 'Sapiens: A Brief History', author: 'Yuval Noah Harari' }), 'Sapiens harari');
});

test('ISBN-10 converts to ISBN-13', () => {
  assert.equal(isbn10to13('0441172717'), '9780441172719');
  assert.equal(isbn10to13('080442957X'), '9780804429573');
});
