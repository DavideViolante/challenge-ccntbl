/** All money is integer cents. */
export const HOLD_FEE_CENTS = 300;
export const LATE_FEE_PER_DAY_CENTS = 20;
export const MIN_TOPUP_CENTS = 100;
export const MAX_TOPUP_CENTS = 50_000;

export const LEDGER_TYPES = ['topup', 'hold_charge', 'hold_refund', 'late_fee'] as const;
export type LedgerType = (typeof LEDGER_TYPES)[number];
