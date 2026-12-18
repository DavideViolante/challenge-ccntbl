import { Schema, model, type InferSchemaType } from 'mongoose';

export const DEFAULT_COPIES = 4;
export const DEFAULT_PRICE_CENTS = 2000;

const bookSchema = new Schema(
  {
    isbn: { type: String, required: true },
    title: { type: String, required: true },
    author: { type: String, required: true },
    year: { type: Number, required: true },
    publisher: { type: String, default: '' },
    priceCents: { type: Number, required: true, default: DEFAULT_PRICE_CENTS, min: 0 },
    // Stock: copies that exist. Bought-out (lost) copies are removed from here.
    totalCopies: { type: Number, required: true, default: DEFAULT_COPIES, min: 0 },
    heldCopies: { type: Number, required: true, default: 0, min: 0 },
    loanedCopies: { type: Number, required: true, default: 0, min: 0 },
    // Derived from title/author for index-backed prefix search (see domain/tokenize.ts).
    titleTokens: { type: [String], default: [] },
    authorTokens: { type: [String], default: [] },
  },
  { timestamps: true },
);

bookSchema.index({ isbn: 1 }, { unique: true });
bookSchema.index({ year: 1 }); // year range for the search filters: min and max are one index seek each
bookSchema.index({ titleTokens: 1, year: 1 });
bookSchema.index({ authorTokens: 1, year: 1 });

export type BookDoc = InferSchemaType<typeof bookSchema>;
export const Book = model('Book', bookSchema);
