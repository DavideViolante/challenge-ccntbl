import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { createApp } from '../src/app';
import { Book } from '../src/modules/catalogue/repositories/book.model';
import { prefixRange, tokenize } from '../src/modules/catalogue/domain/tokenize';
import { seedBooks } from '../src/seed/books';
import { librarianAgent, memberAgent } from './helpers';

const app = createApp();

describe('tokenize', () => {
  it('lowercases, strips accents and punctuation and dedupes', () => {
    expect(tokenize("Amélie's  Café, café!")).toEqual(['amelie', 's', 'cafe']);
  });

  it('builds a range matching exactly the strings that start with the prefix', () => {
    const { $gte, $lt } = prefixRange('har').$elemMatch;
    const inRange = (s: string) => s >= $gte && s < $lt;
    expect(['har', 'harry', 'harvest'].every(inRange)).toBe(true);
    expect(['haq', 'has', 'ha', 'hbr'].some(inRange)).toBe(false);
  });
});

describe('catalogue API', () => {
  let librarian: Awaited<ReturnType<typeof librarianAgent>>;
  let member: Awaited<ReturnType<typeof memberAgent>>;

  beforeAll(async () => {
    librarian = await librarianAgent(app);
    member = await memberAgent(app);
    const books = [
      { isbn: '1', title: 'Harry Potter and the Stone', author: 'J. K. Rowling', year: 1997 },
      { isbn: '2', title: 'Harry Potter and the Chamber', author: 'J. K. Rowling', year: 1998 },
      { isbn: '3', title: 'Harvest of Stars', author: 'Poul Anderson', year: 1993 },
      { isbn: '4', title: 'Les Misérables', author: 'Victor Hugo', year: 1862 },
      { isbn: '5', title: 'Notre-Dame de Paris', author: 'Victor Hugo', year: 1831 },
    ];
    for (const b of books) await librarian.post('/books').send(b).expect(201);
  });

  const search = async (q: Record<string, string | number>) => {
    const res = await member.agent.get('/books').query(q);
    expect(res.status).toBe(200);
    return res.body as { items: { title: string; isbn: string }[]; nextCursor: string | null };
  };

  it('requires authentication', async () => {
    await request(app).get('/books').expect(401);
  });

  it('matches word prefixes on title, in any order, accent-insensitive', async () => {
    expect((await search({ title: 'har' })).items).toHaveLength(3);
    expect((await search({ title: 'harry cham' })).items.map((b) => b.isbn)).toEqual(['2']);
    expect((await search({ title: 'chamber harry' })).items.map((b) => b.isbn)).toEqual(['2']);
    expect((await search({ title: 'miserables' })).items.map((b) => b.isbn)).toEqual(['4']);
  });

  it('matches author prefixes and combines filters', async () => {
    expect((await search({ author: 'row' })).items).toHaveLength(2);
    expect((await search({ author: 'victor', title: 'notre' })).items.map((b) => b.isbn)).toEqual(['5']);
  });

  it('filters by inclusive publication-year range', async () => {
    expect((await search({ yearFrom: 1990, yearTo: 1997 })).items.map((b) => b.isbn).sort()).toEqual(['1', '3']);
    expect((await search({ title: 'harry', yearFrom: 1998 })).items.map((b) => b.isbn)).toEqual(['2']);
    expect((await search({ yearTo: 1862 })).items).toHaveLength(2);
    await member.agent.get('/books').query({ yearFrom: 2000, yearTo: 1990 }).expect(400);
  });

  it('paginates with a keyset cursor returning every result exactly once', async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = await search({ limit: 2, ...(cursor ? { cursor } : {}) });
      seen.push(...page.items.map((b) => b.isbn));
      cursor = page.nextCursor;
      pages++;
    } while (cursor);
    expect(pages).toBe(3);
    expect(seen.sort()).toEqual(['1', '2', '3', '4', '5']);
    await member.agent.get('/books').query({ cursor: 'garbage' }).expect(400);
  });

  it('answers searches from an index (no collection scan)', async () => {
    const plan = await Book.find({
      $and: [{ titleTokens: prefixRange('harry') }, { year: { $gte: 1990 } }],
    })
      .sort({ _id: 1 })
      .limit(21)
      .explain('queryPlanner');
    expect(JSON.stringify(plan)).not.toContain('COLLSCAN');
  });

  it('defaults to 4 copies, all available, and a EUR 20 price', async () => {
    const { items } = await search({ title: 'stone' });
    expect(items[0]).toMatchObject({ totalCopies: 4, availableCopies: 4, priceCents: 2000 });
  });

  it('exposes the year range with a long cache header', async () => {
    await librarian.post('/books').send({ isbn: 'y1', title: 'Ancient', author: 'Anon', year: 1450 }).expect(201);
    await librarian.post('/books').send({ isbn: 'y0', title: 'Unknown date', author: 'Anon', year: 0 }).expect(201);
    const res = await librarian.get('/books/years').expect(200);
    expect(res.body.min).toBe(1450); // year 0 (unknown) is ignored
    expect(res.body.max).toBeGreaterThanOrEqual(res.body.min);
    expect(res.headers['cache-control']).toBe('private, max-age=86400');
  });

  it('restricts management to librarians', async () => {
    const body = { isbn: '99', title: 'X', author: 'Y', year: 2000 };
    await member.agent.post('/books').send(body).expect(403);
    const created = await librarian.post('/books').send({ ...body, isbn: '99' }).expect(201);
    const id = created.body.book.id;
    await member.agent.patch(`/books/${id}`).send({ title: 'Z' }).expect(403);
    await member.agent.delete(`/books/${id}`).expect(403);
    await librarian.post('/books').send(body).expect(409);
  });

  it('re-indexes tokens on edit and deletes books', async () => {
    const created = await librarian
      .post('/books')
      .send({ isbn: '100', title: 'Old Title', author: 'Someone', year: 2001 })
      .expect(201);
    const id = created.body.book.id;
    await librarian.patch(`/books/${id}`).send({ title: 'Brand New Name' }).expect(200);
    expect((await search({ title: 'brand' })).items.map((b) => b.isbn)).toEqual(['100']);
    expect((await search({ title: 'old' })).items).toHaveLength(0);
    await librarian.delete(`/books/${id}`).expect(204);
    await librarian.delete(`/books/${id}`).expect(404);
  });

  it('lets librarians change copies but never below held + loaned; refuses deleting books in use', async () => {
    const created = await librarian
      .post('/books')
      .send({ isbn: '200', title: 'Busy Book', author: 'A', year: 2001 })
      .expect(201);
    const id = created.body.book.id;
    await Book.updateOne({ _id: id }, { heldCopies: 2, loanedCopies: 1 });

    await librarian.patch(`/books/${id}`).send({ totalCopies: 2 }).expect(409);
    const ok = await librarian.patch(`/books/${id}`).send({ totalCopies: 3 }).expect(200);
    expect(ok.body.book).toMatchObject({ totalCopies: 3, availableCopies: 0 });
    await librarian.patch(`/books/${id}`).send({ totalCopies: 6 }).expect(200);
    await librarian.delete(`/books/${id}`).expect(409);
  });
});

describe('books seed', () => {
  const write = (content: string) => {
    const path = join(mkdtempSync(join(tmpdir(), 'seed-')), 'books.csv');
    writeFileSync(path, content);
    return path;
  };

  it('is idempotent, keeps librarian edits and skips invalid rows', async () => {
    const path = write(
      [
        'id,title,author,publication_year,publisher',
        '0,0195153448,Classical Mythology,Mark P. O. Morford,2002,Oxford University Press',
        '1,0002005018,"Clara Callan, the book",Richard Bruce Wright,2001,HarperFlamingo Canada',
        '2,badrow,Title,Author,notayear,Pub',
      ].join('\n'),
    );
    const first = await seedBooks(path);
    expect(first).toEqual({ read: 3, inserted: 2, skipped: 1 });

    await Book.updateOne({ isbn: '0195153448' }, { totalCopies: 9 });
    const second = await seedBooks(path);
    expect(second.inserted).toBe(0);
    expect(await Book.countDocuments({ isbn: { $in: ['0195153448', '0002005018'] } })).toBe(2);
    const book = await Book.findOne({ isbn: '0002005018' });
    expect(book).toMatchObject({ title: 'Clara Callan, the book', year: 2001, totalCopies: 4 });
    expect((await Book.findOne({ isbn: '0195153448' }))?.totalCopies).toBe(9);
  });

  it('skips quietly when the file is missing', async () => {
    expect(await seedBooks('/nonexistent/books.csv')).toEqual({ read: 0, inserted: 0, skipped: 0 });
  });
});
