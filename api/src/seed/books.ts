import { createReadStream, existsSync } from 'node:fs';
import { parse } from 'csv-parse';
import { derivedFields } from '../modules/catalogue/services/catalogue.service';
import { normalizeIsbn } from '../modules/catalogue/domain/tokenize';
import { Book, DEFAULT_COPIES, DEFAULT_PRICE_CENTS } from '../modules/catalogue/repositories/book.model';
import { logger } from '../shared/logger';

const BATCH_SIZE = 1000;

export interface SeedResult {
  read: number;
  inserted: number;
  skipped: number;
}

/**
 * Idempotent: books are upserted by ISBN with $setOnInsert, so running the seed twice never
 * creates duplicates and never overwrites edits made by librarians.
 */
export async function seedBooks(csvPath: string): Promise<SeedResult> {
  const result: SeedResult = { read: 0, inserted: 0, skipped: 0 };
  if (!existsSync(csvPath)) {
    logger.warn({ csvPath }, 'books CSV not found, skipping catalogue seed');
    return result;
  }

  let ops: Parameters<typeof Book.bulkWrite>[0] = [];
  const flush = async () => {
    if (!ops.length) return;
    const res = await Book.bulkWrite(ops, { ordered: false });
    result.inserted += res.upsertedCount;
    ops = [];
  };

  // from_line 2 skips the header; the file has a leading row-index column, so the
  // last five columns are always isbn, title, author, year, publisher.
  const parser = createReadStream(csvPath).pipe(
    parse({ from_line: 2, relax_column_count: true, skip_empty_lines: true, trim: true }),
  );
  for await (const row of parser as AsyncIterable<string[]>) {
    result.read++;
    const [isbnRaw, title, author, yearRaw, publisher] = row.slice(-5);
    const year = Number(yearRaw);
    if (!isbnRaw || !title || !author || !Number.isInteger(year)) {
      result.skipped++;
      continue;
    }
    const isbn = normalizeIsbn(isbnRaw);
    ops.push({
      updateOne: {
        filter: { isbn },
        update: {
          $setOnInsert: {
            isbn,
            title,
            author,
            year,
            publisher: publisher ?? '',
            priceCents: DEFAULT_PRICE_CENTS,
            totalCopies: DEFAULT_COPIES,
            heldCopies: 0,
            loanedCopies: 0,
            ...derivedFields({ title, author }),
          },
        },
        upsert: true,
      },
    });
    if (ops.length >= BATCH_SIZE) await flush();
  }
  await flush();
  return result;
}
