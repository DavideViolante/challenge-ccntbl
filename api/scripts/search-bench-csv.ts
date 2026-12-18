/**
 * Realistic search benchmark. Starts from the real books_sample.csv and grows it to the requested
 * sizes with similar documents: real titles/authors (so the word distribution is real), a few
 * "edition" suffixes and shifted years. Queries are derived from the data (very common, medium and
 * rare words, multi-word, author, year range, deep pagination).
 *
 * Usage: npm run bench:search:csv -- 10000 100000 1000000   (sizes ascending; default 10k 100k 1M)
 * Env: CSV_PATH (default ../books_sample.csv), MONGO_BASE, KEEP_DB=1 to keep the database.
 */
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { parse } from 'csv-parse';
import mongoose from 'mongoose';
import { Book } from '../src/modules/catalogue/repositories/book.model';
import { derivedFields, searchBooks } from '../src/modules/catalogue/services/catalogue.service';
import { normalizeIsbn, prefixRange, tokenize } from '../src/modules/catalogue/domain/tokenize';

const sizes = process.argv.slice(2).map(Number).filter(Boolean);
if (!sizes.length) sizes.push(10_000, 100_000, 1_000_000);
sizes.sort((a, b) => a - b);
const CSV = process.env.CSV_PATH ?? path.resolve(__dirname, '../../books_sample.csv');
const BASE = process.env.MONGO_BASE ?? 'mongodb://127.0.0.1:27017';
const RUNS = 30;

interface Row {
  isbn: string;
  title: string;
  author: string;
  year: number;
  publisher: string;
}

async function loadCsv(): Promise<Row[]> {
  const rows = new Map<string, Row>();
  const parser = createReadStream(CSV).pipe(
    parse({ from_line: 2, relax_column_count: true, skip_empty_lines: true, trim: true }),
  );
  for await (const r of parser as AsyncIterable<string[]>) {
    const [isbnRaw, title, author, yearRaw, publisher] = r.slice(-5);
    const year = Number(yearRaw);
    if (!isbnRaw || !title || !author || !Number.isInteger(year)) continue;
    const isbn = normalizeIsbn(isbnRaw);
    if (!rows.has(isbn)) rows.set(isbn, { isbn, title, author, year, publisher: publisher ?? '' });
  }
  return [...rows.values()];
}

// Deterministic PRNG so every run builds the same dataset.
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const SUFFIXES = ['', '', '', '', 'Volume 2', 'Second Edition', 'A Novel', 'Illustrated Edition', 'Revised Edition'];

function makeDoc(rows: Row[], n: number) {
  const base = rows[n % rows.length]!;
  const copy = Math.floor(n / rows.length);
  if (copy === 0) return { ...base, ...derivedFields(base) };
  const rnd = mulberry32(n);
  const suffix = SUFFIXES[Math.floor(rnd() * SUFFIXES.length)]!;
  const title = suffix ? `${base.title} ${suffix}` : base.title;
  const year = Math.min(2024, Math.max(1800, base.year + Math.floor(rnd() * 21) - 10));
  return { ...base, isbn: `${base.isbn}-${copy}`, title, year, ...derivedFields({ title, author: base.author }) };
}

function frequencies(rows: Row[], field: 'title' | 'author') {
  const df = new Map<string, number>();
  for (const r of rows) for (const t of tokenize(r[field])) df.set(t, (df.get(t) ?? 0) + 1);
  return [...df.entries()].sort((a, b) => b[1] - a[1]);
}

interface Query {
  name: string;
  title?: string;
  author?: string;
  yearFrom?: number;
  yearTo?: number;
}

function buildQueries(rows: Row[]): Query[] {
  const titleFreq = frequencies(rows, 'title').filter(([t]) => t.length >= 3);
  const authorFreq = frequencies(rows, 'author').filter(([t]) => t.length >= 3);
  const at = (list: [string, number][], rank: number) => list[Math.min(rank, list.length - 1)]![0];
  const common = at(titleFreq, 0);
  const medium = at(titleFreq, 200);
  const rare = [...titleFreq].reverse()[0]![0];
  const multi = rows.find((r) => tokenize(r.title).length >= 3)!;
  const [w1, w2] = tokenize(multi.title);
  const someAuthor = rows[Math.floor(rows.length / 3)]!.author;
  return [
    { name: `common word "${common}"`, title: common },
    { name: `common 3-char prefix "${common.slice(0, 3)}"`, title: common.slice(0, 3) },
    { name: `medium word "${medium}"`, title: medium },
    { name: `rare word "${rare}"`, title: rare },
    { name: `two words "${w1} ${w2!.slice(0, 3)}"`, title: `${w1} ${w2!.slice(0, 3)}` },
    { name: `common word "${common}" + years 1990-2000`, title: common, yearFrom: 1990, yearTo: 2000 },
    { name: `common author "${at(authorFreq, 0)}"`, author: at(authorFreq, 0) },
    { name: `full author "${someAuthor}"`, author: someAuthor },
    { name: `title "${w1}" + author "${tokenize(multi.author)[0]}"`, title: w1, author: tokenize(multi.author)[0] },
  ];
}

// Same filter as catalogue.service searchBooks, to run explain() on it.
function filterFor(q: Query) {
  const and: object[] = [];
  for (const t of tokenize(q.title ?? '')) and.push({ titleTokens: prefixRange(t) });
  for (const t of tokenize(q.author ?? '')) and.push({ authorTokens: prefixRange(t) });
  if (q.yearFrom !== undefined || q.yearTo !== undefined) and.push({ year: { $gte: q.yearFrom, $lte: q.yearTo } });
  return { $and: and };
}

function stages(plan: { stage?: string; inputStage?: unknown; inputStages?: unknown[] } | undefined): string[] {
  if (!plan) return [];
  return [plan.stage ?? '?', ...stages(plan.inputStage as never), ...(plan.inputStages ?? []).flatMap((p) => stages(p as never))];
}

const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))]!;
const ms = (n: number) => (n < 10 ? n.toFixed(1) : n.toFixed(0));

async function main() {
  const rows = await loadCsv();
  console.log(`Loaded ${rows.length} unique books from ${CSV}`);
  await mongoose.connect(`${BASE}/library_bench_csv?replicaSet=rs0&directConnection=true`);
  await Book.deleteMany({});
  await Book.init();
  const queries = buildQueries(rows);

  let inserted = 0;
  for (const size of sizes) {
    const t0 = Date.now();
    for (let i = inserted; i < size; i += 10_000) {
      const docs = Array.from({ length: Math.min(10_000, size - i) }, (_, j) => makeDoc(rows, i + j));
      await Book.insertMany(docs, { ordered: false, lean: true } as never);
    }
    inserted = size;
    const load = ((Date.now() - t0) / 1000).toFixed(0);
    const st = await mongoose.connection.db!.command({ collStats: 'books' });
    const mb = (b: number) => (b / 1024 / 1024).toFixed(0);
    console.log(`\n### ${size.toLocaleString('en')} books (loaded in ${load}s; data ${mb(st.storageSize)} MB, indexes ${mb(st.totalIndexSize)} MB)\n`);
    console.log('| Query | matches' + ' | keys / docs examined | stages | first page median / p95 (ms) |');
    console.log('| --- | --- | --- | --- | --- |');
    for (const q of queries) {
      const filter = filterFor(q);
      const plan = (await Book.find(filter).sort({ _id: 1 }).limit(21).explain('executionStats')) as unknown as {
        queryPlanner: { winningPlan: { stage?: string } };
        executionStats: { totalKeysExamined: number; totalDocsExamined: number };
      };
      const matches = await Book.countDocuments(filter);
      await searchBooks({ ...q, limit: 20 }); // warm-up
      const times: number[] = [];
      for (let i = 0; i < RUNS; i++) {
        const s = process.hrtime.bigint();
        await searchBooks({ ...q, limit: 20 });
        times.push(Number(process.hrtime.bigint() - s) / 1e6);
      }
      const e = plan.executionStats;
      const st = [...new Set(stages(plan.queryPlanner.winningPlan))].join('>');
      console.log(`| ${q.name} | ${matches} | ${e.totalKeysExamined} / ${e.totalDocsExamined} | ${st} | ${ms(pct(times, 0.5))} / ${ms(pct(times, 0.95))} |`);
    }

    // Deep pagination: walk 50 pages of the most common word with the keyset cursor.
    const q = queries[0]!;
    let cursor: string | undefined;
    const pageTimes: number[] = [];
    for (let p = 0; p < 50; p++) {
      const s = process.hrtime.bigint();
      const page = await searchBooks({ title: q.title, limit: 20, cursor });
      pageTimes.push(Number(process.hrtime.bigint() - s) / 1e6);
      cursor = page.nextCursor ?? undefined;
      if (!cursor) break;
    }
    console.log(`\nDeep pagination on ${q.name}: page 1 ${ms(pageTimes[0]!)} ms, page 50 ${ms(pageTimes[pageTimes.length - 1]!)} ms (${pageTimes.length} pages walked)`);
  }

  if (!process.env.KEEP_DB) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
