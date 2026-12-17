import { HOLD_FEE_CENTS } from '../../wallet/domain/money';

export const MAX_ACTIVE_PER_MEMBER = 3;
export const HOLD_DURATION_MS = 48 * 3600 * 1000;
export const LOAN_DURATION_DAYS = 21;

export const holdExpiry = (now: Date) => new Date(now.getTime() + HOLD_DURATION_MS);
export const loanDueDate = (pickupAt: Date) => new Date(pickupAt.getTime() + LOAN_DURATION_DAYS * 24 * 3600 * 1000);

export interface MemberSnapshot {
  active: boolean;
  activeCount: number;
  balanceCents: number;
}

export type HoldBlocker = 'inactive' | 'limit_reached' | 'insufficient_funds';

/** Why a member cannot get a hold right now (undefined = eligible). A negative balance also fails here. */
export function holdBlocker(member: MemberSnapshot): HoldBlocker | undefined {
  if (!member.active) return 'inactive';
  if (member.activeCount >= MAX_ACTIVE_PER_MEMBER) return 'limit_reached';
  if (member.balanceCents < HOLD_FEE_CENTS) return 'insufficient_funds';
  return undefined;
}

export interface Waiter extends MemberSnapshot {
  memberId: string;
}

/**
 * FIFO waitlist promotion: walks the queue in order and returns the first `freeCopies` eligible
 * waiters. Ineligible waiters are skipped but are not removed, so they keep their place.
 */
export function selectPromotions(waiters: Waiter[], freeCopies: number): string[] {
  const selected: string[] = [];
  for (const waiter of waiters) {
    if (selected.length >= freeCopies) break;
    if (!holdBlocker(waiter)) selected.push(waiter.memberId);
  }
  return selected;
}
