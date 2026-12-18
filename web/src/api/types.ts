export interface User {
  id: string;
  email: string;
  name: string | null;
  role: 'member' | 'librarian';
  balanceCents: number;
}

export interface Book {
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

export type LoanStatus = 'held' | 'active' | 'returned' | 'bought' | 'cancelled' | 'expired';

export interface Loan {
  id: string;
  memberId: string;
  memberEmail?: string;
  bookId: string;
  bookTitle: string;
  bookPriceCents: number;
  status: LoanStatus;
  heldAt: string;
  holdExpiresAt: string;
  pickedUpAt?: string;
  dueAt?: string;
  closedAt?: string;
  lateFeeChargedCents: number;
  lateDays: number;
  lateFeeCents: number;
}

export interface WaitlistItem {
  bookId: string;
  title: string;
  joinedAt: string;
  position: number | null;
}

export interface LedgerEntry {
  id: string;
  amountCents: number;
  balanceAfterCents: number;
  type: 'topup' | 'hold_charge' | 'hold_refund' | 'late_fee';
  refType: string;
  refId: string;
  createdAt: string;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}
