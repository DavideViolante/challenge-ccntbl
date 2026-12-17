import { z } from 'zod';

const year = z.number().int().min(0).max(9999);

export const bookInputSchema = z.object({
  isbn: z.string().trim().min(1).max(20),
  title: z.string().trim().min(1).max(500),
  author: z.string().trim().min(1).max(300),
  year,
  publisher: z.string().trim().max(300).optional(),
  priceCents: z.number().int().min(0).max(1_000_000).optional(),
  totalCopies: z.number().int().min(0).max(1000).optional(),
});

export const bookPatchSchema = bookInputSchema.partial().refine((v) => Object.keys(v).length > 0, {
  message: 'At least one field is required',
});

export const searchQuerySchema = z
  .object({
    title: z.string().trim().max(200).optional(),
    author: z.string().trim().max(200).optional(),
    yearFrom: z.coerce.number().int().min(0).max(9999).optional(),
    yearTo: z.coerce.number().int().min(0).max(9999).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    cursor: z.string().max(100).optional(),
  })
  .refine((q) => q.yearFrom === undefined || q.yearTo === undefined || q.yearFrom <= q.yearTo, {
    message: 'yearFrom must be <= yearTo',
    path: ['yearFrom'],
  });
