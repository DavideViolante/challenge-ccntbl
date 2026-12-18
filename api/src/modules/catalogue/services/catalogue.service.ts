import { isValidObjectId, type FilterQuery, type Types } from 'mongoose';
import { badRequest, conflict, notFound } from '../../../shared/errors';
import { eventBus } from '../../../shared/events';
import { normalizeIsbn, prefixRange, tokenize } from '../domain/tokenize';
import { Book, type BookDoc } from '../repositories/book.model';

export interface BookDto {
  id: string;
  isbn: string;
  title: string;
  author: string;
  year: number;
  publisher: string;
  priceCents: number;
  totalCopies: number;
  availableCopies: number;
}

export interface CopiesChangedEvent {
  type: 'book.copies_increased';
  bookId: string;
}

export function toBookDto(book: BookDoc & { _id: Types.ObjectId }): BookDto {
  return {
    id: book._id.toString(),
    isbn: book.isbn,
    title: book.title,
    author: book.author,
    year: book.year,
    publisher: book.publisher ?? '',
    priceCents: book.priceCents,
    totalCopies: book.totalCopies,
    availableCopies: Math.max(0, book.totalCopies - book.heldCopies - book.loanedCopies),
  };
}

export interface BookInput {
  isbn: string;
  title: string;
  author: string;
  year: number;
  publisher?: string;
  priceCents?: number;
  totalCopies?: number;
}

export function derivedFields(input: Pick<BookInput, 'title' | 'author'>) {
  return { titleTokens: tokenize(input.title), authorTokens: tokenize(input.author) };
}

function assertValidId(id: string) {
  if (!isValidObjectId(id)) throw notFound('book_not_found', 'Book not found');
}

function duplicateIsbn(err: unknown) {
  return (err as { code?: number }).code === 11000 ? conflict('isbn_taken', 'ISBN already exists') : err;
}

export interface SearchParams {
  title?: string;
  author?: string;
  yearFrom?: number;
  yearTo?: number;
  limit: number;
  cursor?: string;
}

const encodeCursor = (id: string) => Buffer.from(id).toString('base64url');
function decodeCursor(cursor: string): string {
  const id = Buffer.from(cursor, 'base64url').toString();
  if (!isValidObjectId(id)) throw badRequest('invalid_cursor', 'Invalid cursor');
  return id;
}

/**
 * Index-backed search: every typed word is a prefix match on the token indexes (range scans,
 * never regex), and pagination is keyset on _id (never skip).
 */
export async function searchBooks(params: SearchParams) {
  const and: FilterQuery<BookDoc>[] = [];
  for (const term of tokenize(params.title ?? '').slice(0, 8)) and.push({ titleTokens: prefixRange(term) });
  for (const term of tokenize(params.author ?? '').slice(0, 8)) and.push({ authorTokens: prefixRange(term) });
  if (params.yearFrom !== undefined || params.yearTo !== undefined) {
    and.push({
      year: {
        ...(params.yearFrom !== undefined ? { $gte: params.yearFrom } : {}),
        ...(params.yearTo !== undefined ? { $lte: params.yearTo } : {}),
      },
    });
  }
  if (params.cursor) and.push({ _id: { $gt: decodeCursor(params.cursor) } });

  const docs = await Book.find(and.length ? { $and: and } : {})
    .sort({ _id: 1 })
    .limit(params.limit + 1)
    .maxTimeMS(5000);
  const page = docs.slice(0, params.limit);
  return {
    items: page.map(toBookDto),
    nextCursor: docs.length > params.limit ? encodeCursor(page[page.length - 1]!._id.toString()) : null,
  };
}

export async function getBook(id: string): Promise<BookDto> {
  assertValidId(id);
  const book = await Book.findById(id);
  if (!book) throw notFound('book_not_found', 'Book not found');
  return toBookDto(book);
}

export async function createBook(input: BookInput): Promise<BookDto> {
  try {
    const book = await Book.create({
      ...input,
      isbn: normalizeIsbn(input.isbn),
      ...derivedFields(input),
    });
    return toBookDto(book);
  } catch (err) {
    throw duplicateIsbn(err);
  }
}

export async function updateBook(id: string, patch: Partial<BookInput>): Promise<BookDto> {
  assertValidId(id);
  const current = await Book.findById(id);
  if (!current) throw notFound('book_not_found', 'Book not found');

  const { totalCopies, ...rest } = patch;
  const set: Record<string, unknown> = { ...rest };
  if (patch.isbn !== undefined) set.isbn = normalizeIsbn(patch.isbn);
  if (patch.title !== undefined || patch.author !== undefined) {
    Object.assign(set, derivedFields({ title: patch.title ?? current.title, author: patch.author ?? current.author }));
  }

  const filter: FilterQuery<BookDoc> = { _id: id };
  if (totalCopies !== undefined) {
    set.totalCopies = totalCopies;
    // Stock can never drop below the copies that are currently held or on loan.
    filter.$expr = { $lte: [{ $add: ['$heldCopies', '$loanedCopies'] }, totalCopies] };
  }

  let updated;
  try {
    updated = await Book.findOneAndUpdate(filter, { $set: set }, { new: true });
  } catch (err) {
    throw duplicateIsbn(err);
  }
  if (!updated) {
    throw conflict('copies_in_use', 'Cannot set fewer copies than are currently held or on loan');
  }
  if (totalCopies !== undefined && totalCopies > current.totalCopies) {
    eventBus.publish<CopiesChangedEvent>({ type: 'book.copies_increased', bookId: id });
  }
  return toBookDto(updated);
}

export async function deleteBook(id: string): Promise<void> {
  assertValidId(id);
  const deleted = await Book.findOneAndDelete({ _id: id, heldCopies: 0, loanedCopies: 0 });
  if (deleted) return;
  if (await Book.exists({ _id: id })) {
    throw conflict('book_in_use', 'Book has active holds or loans');
  }
  throw notFound('book_not_found', 'Book not found');
}

/** Oldest and newest publication year, used by the search filters. Two index seeks, whatever the catalogue size.
 * Year 0 means "unknown" in the source data, so it is left out of the range. */
export async function getYearRange(): Promise<{ min: number | null; max: number | null }> {
  const [oldest, newest] = await Promise.all([
    Book.findOne({ year: { $gt: 0 } }).sort({ year: 1 }).select('year').lean(),
    Book.findOne().sort({ year: -1 }).select('year').lean(),
  ]);
  return { min: oldest?.year ?? null, max: newest?.year ?? null };
}
