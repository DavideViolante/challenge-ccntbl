const MAX_TOKENS = 24;

/** Lowercases, strips accents and splits on anything that is not a letter or digit. */
export function tokenize(text: string): string[] {
  const tokens = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  return [...new Set(tokens)].slice(0, MAX_TOKENS);
}

export function normalizeIsbn(raw: string): string {
  return raw.replace(/[\s-]/g, '').toUpperCase();
}

/**
 * Mongo condition on an array-of-tokens field matching tokens that start with `prefix`.
 * $elemMatch is required: without it the two bounds could be satisfied by different
 * array elements, matching documents that have no token with the prefix.
 */
export function prefixRange(prefix: string) {
  return { $elemMatch: { $gte: prefix, $lt: prefix + '\uffff' } };
}
