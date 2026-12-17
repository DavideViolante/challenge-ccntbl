import { Schema, model, type Types } from 'mongoose';

export const LOAN_STATUSES = ['held', 'active', 'returned', 'bought', 'cancelled', 'expired'] as const;
export type LoanStatus = (typeof LOAN_STATUSES)[number];
/** Statuses that occupy a copy and one of the member's 3 slots. */
export const OPEN_STATUSES: LoanStatus[] = ['held', 'active'];

// One document per member/book reference: it starts as a hold and, once collected, becomes the loan.
const loanSchema = new Schema(
  {
    memberId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    bookId: { type: Schema.Types.ObjectId, ref: 'Book', required: true },
    bookTitle: { type: String, required: true }, // snapshot: history survives book edits/removal
    bookPriceCents: { type: Number, required: true },
    status: { type: String, enum: LOAN_STATUSES, required: true },
    heldAt: { type: Date, required: true },
    holdExpiresAt: { type: Date, required: true },
    pickedUpAt: Date,
    dueAt: Date,
    closedAt: Date, // returned / bought / cancelled / expired
    // Late fees already posted to the ledger, in cents (see late-fee sweep).
    lateFeeChargedCents: { type: Number, default: 0 },
  },
  { timestamps: true },
);

// A member cannot hold or borrow the same book twice at once.
loanSchema.index(
  { memberId: 1, bookId: 1 },
  { unique: true, partialFilterExpression: { status: { $in: OPEN_STATUSES } } },
);
loanSchema.index({ memberId: 1, _id: -1 });
loanSchema.index({ status: 1, _id: -1 });
loanSchema.index({ status: 1, holdExpiresAt: 1 });
loanSchema.index({ status: 1, dueAt: 1 });

export interface LoanDoc {
  _id: Types.ObjectId;
  memberId: Types.ObjectId;
  bookId: Types.ObjectId;
  bookTitle: string;
  bookPriceCents: number;
  status: LoanStatus;
  heldAt: Date;
  holdExpiresAt: Date;
  pickedUpAt?: Date;
  dueAt?: Date;
  closedAt?: Date;
  lateFeeChargedCents: number;
}

export const Loan = model<LoanDoc>('Loan', loanSchema);
