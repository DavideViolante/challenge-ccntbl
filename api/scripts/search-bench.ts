/**
 * Generates N synthetic books in a throw-away database and prints explain() stats for typical
 * searches, to show they are index-backed. Usage: npm run bench:search -- 1000000
 */
import mongoose from 'mongoose';
import { Book } from '../src/modules/catalogue/repositories/book.model';
import { derivedFields, searchBooks } from '../src/modules/catalogue/services/catalogue.service';
import { prefixRange } from '../src/modules/catalogue/domain/tokenize';

const N = Number(process.argv[2] ?? 1_000_000);
const BASE = process.env.MONGO_BASE ?? 'mongodb://127.0.0.1:27017';
const words = Array.from({ length: 20000 }, (_, i) => `w${(i * 7919).toString(36)}`);
const pick = (i: number, k: number) => words[(i * k + (i >> 3)) % words.length]!;

async function main() {
  await mongoose.connect(`${BASE}/library_bench?replicaSet=rs0&directConnection=true`);
  await Book.deleteMany({});
  await Book.init();

  console.log(`inserting ${N} books...`);
  const tIns = Date.now();
  const batch = 10_000;
  for (let i = 0; i < N; i += batch) {
    const docs = Array.from({ length: Math.min(batch, N - i) }, (_, j) => {
      const n = i + j;
      const title = `${pick(n, 3)} ${pick(n, 5)} ${pick(n, 11)} ${pick(n, 13)}`;
      const author = `${pick(n, 17)} ${pick(n, 19)}`;
      return { isbn: `B${n}`, title, author, year: 1800 + (n % 220), publisher: 'p', ...derivedFields({ title, author }) };
    });
    await Book.insertMany(docs, { ordered: false, lean: true } as never);
  }

  console.log(`inserted in ${((Date.now() - tIns) / 1000).toFixed(0)}s`);
  const st = await mongoose.connection.db!.command({ collStats: 'books' });
  const mb = (b: number) => (b / 1024 / 1024).toFixed(0);
  console.log(`storage: data=${mb(st.storageSize)}MB indexes=${mb(st.totalIndexSize)}MB avgObj=${st.avgObjSize}B`);

  const sample = await Book.findOne({ isbn: `B${Math.floor(N / 2)}` });
  const term = sample!.titleTokens[0]!;
  const cases: Record<string, object> = {
    [`title prefix "${term.slice(0, 4)}"`]: { titleTokens: prefixRange(term.slice(0, 4)) },
    [`title prefix "${term}" + years 1900-1950`]: {
      $and: [{ titleTokens: prefixRange(term) }, { year: { $gte: 1900, $lte: 1950 } }],
    },
    'author prefix': { authorTokens: prefixRange(sample!.authorTokens[0]!) },
  };
  for (const [name, filter] of Object.entries(cases)) {
    const t0 = Date.now();
    const plan = await Book.find(filter).sort({ _id: 1 }).limit(21).explain('executionStats');
    const stats = (plan as unknown as { executionStats: Record<string, number> }).executionStats;
    const stages = JSON.stringify(plan).match(/"stage":"(\w+)"/g)?.join(' ');
    console.log(
      `${name}: ${Date.now() - t0}ms, keysExamined=${stats.totalKeysExamined}, docsExamined=${stats.totalDocsExamined}, returned=${stats.nReturned}\n   ${stages}`,
    );
  }
  const t0 = Date.now();
  const page = await searchBooks({ title: term.slice(0, 4), limit: 20 });
  console.log(`searchBooks first page: ${Date.now() - t0}ms, ${page.items.length} items`);
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
