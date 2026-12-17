import { Schema, model } from 'mongoose';
import { LEDGER_TYPES, type LedgerType } from '../domain/money';

// Append-only: entries are never updated or deleted. The user's balance is a cache of their sum.
const ledgerSchema = new Schema(
  {
    memberId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    amountCents: { type: Number, required: true }, // signed: credit > 0, debit < 0
    balanceAfterCents: { type: Number, required: true },
    type: { type: String, enum: LEDGER_TYPES, required: true },
    refType: { type: String, enum: ['payment', 'hold', 'loan'], required: true },
    refId: { type: String, required: true },
    idempotencyKey: { type: String, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

ledgerSchema.index({ idempotencyKey: 1 }, { unique: true });
ledgerSchema.index({ memberId: 1, _id: -1 });

export interface LedgerEntryDoc {
  _id: import('mongoose').Types.ObjectId;
  memberId: import('mongoose').Types.ObjectId;
  amountCents: number;
  balanceAfterCents: number;
  type: LedgerType;
  refType: 'payment' | 'hold' | 'loan';
  refId: string;
  idempotencyKey: string;
  createdAt: Date;
}

export const LedgerEntry = model<LedgerEntryDoc>('LedgerEntry', ledgerSchema);
