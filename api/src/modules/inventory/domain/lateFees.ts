import { DateTime } from 'luxon';
import { LATE_FEE_PER_DAY_CENTS } from '../../wallet/domain/money';

export const LIBRARY_ZONE = 'Europe/Brussels';

export interface LateFee {
  lateDays: number;
  /** Accrued fee, capped at the book's retail price. */
  feeCents: number;
  /** True once the fees reach the retail price: the member is deemed to have bought the book. */
  boughtOut: boolean;
}

export const brusselsDate = (at: Date) => DateTime.fromJSDate(at, { zone: LIBRARY_ZONE }).toISODate()!;

/**
 * Brussels calendar days elapsed since the due day. The whole due day is still on time; from the
 * next local midnight a started day counts in full. Diffing local start-of-day values (instead of
 * dividing milliseconds by 24h) keeps 23h/25h DST days correct.
 */
export function lateDays(dueAt: Date, now: Date): number {
  const due = DateTime.fromJSDate(dueAt, { zone: LIBRARY_ZONE }).startOf('day');
  const today = DateTime.fromJSDate(now, { zone: LIBRARY_ZONE }).startOf('day');
  return Math.max(0, Math.round(today.diff(due, 'days').days));
}

export function computeLateFee(dueAt: Date, now: Date, priceCents: number): LateFee {
  const days = lateDays(dueAt, now);
  const raw = days * LATE_FEE_PER_DAY_CENTS;
  const boughtOut = days > 0 && raw >= priceCents;
  return { lateDays: days, feeCents: Math.min(raw, priceCents), boughtOut };
}
