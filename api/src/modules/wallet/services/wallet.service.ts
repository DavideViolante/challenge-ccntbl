import mongoose, { isValidObjectId, type ClientSession, type Types } from 'mongoose';
import { AppError, badRequest, conflict } from '../../../shared/errors';
import { User } from '../../auth/repositories/user.model';
import { LedgerEntry, type LedgerEntryDoc } from '../repositories/ledger.model';
import type { LedgerType } from '../domain/money';
import { MAX_ACTIVE_PER_MEMBER } from '../../inventory/domain/rules';

export interface NewEntry {
  memberId: string | Types.ObjectId;
  amountCents: number;
  type: LedgerType;
  refType: LedgerEntryDoc['refType'];
  refId: string;
  idempotencyKey: string;
  /** Late fees may push the balance below zero; holds and refunds-with-debit may not. */
  allowNegative?: boolean;
  /** Also takes one of the member's 3 hold/loan slots in the same atomic update. */
  claimSlot?: boolean;
}

export interface LedgerEntryDto {
  id: string;
  amountCents: number;
  balanceAfterCents: number;
  type: LedgerType;
  refType: string;
  refId: string;
  createdAt: Date;
}

const toDto = (e: LedgerEntryDoc): LedgerEntryDto => ({
  id: e._id.toString(),
  amountCents: e.amountCents,
  balanceAfterCents: e.balanceAfterCents,
  type: e.type,
  refType: e.refType,
  refId: e.refId,
  createdAt: e.createdAt,
});

export const isDuplicateKey = (err: unknown) => (err as { code?: number })?.code === 11000;

export class InsufficientFundsError extends AppError {
  constructor() {
    super(402, 'insufficient_funds', 'Wallet balance is too low');
  }
}

/**
 * The only way to change a balance. Must run inside a transaction (pass its session) so the
 * balance update and the ledger entry commit together. A duplicate idempotencyKey makes the
 * ledger insert fail with E11000, which aborts the whole transaction: callers treat that as
 * "already applied" (see findByKey).
 */
export async function postEntry(entry: NewEntry, session: ClientSession): Promise<LedgerEntryDoc> {
  const filter: Record<string, unknown> = { _id: entry.memberId, status: 'active' };
  if (entry.amountCents < 0 && !entry.allowNegative) {
    filter.balanceCents = { $gte: -entry.amountCents };
  }
  const inc: Record<string, number> = { balanceCents: entry.amountCents };
  if (entry.claimSlot) {
    filter.activeCount = { $lt: MAX_ACTIVE_PER_MEMBER };
    inc.activeCount = 1;
  }
  const user = await User.findOneAndUpdate(
    filter,
    { $inc: inc },
    { new: true, session, projection: { balanceCents: 1 } },
  );
  if (!user) throw new InsufficientFundsError();

  const [created] = await LedgerEntry.create(
    [
      {
        memberId: entry.memberId,
        amountCents: entry.amountCents,
        balanceAfterCents: user.balanceCents,
        type: entry.type,
        refType: entry.refType,
        refId: entry.refId,
        idempotencyKey: entry.idempotencyKey,
      },
    ],
    { session },
  );
  return created!.toObject() as LedgerEntryDoc;
}

export const findByKey = (idempotencyKey: string) => LedgerEntry.findOne({ idempotencyKey }).lean<LedgerEntryDoc>();

export async function getBalance(memberId: string): Promise<number> {
  const user = await User.findById(memberId, { balanceCents: 1 });
  return user?.balanceCents ?? 0;
}

/**
 * Idempotent top-up keyed by the payment provider's paymentId: the provider may call this many
 * times for the same payment; the wallet is credited once.
 */
export async function topUp(memberId: string, input: { paymentId: string; amountCents: number }) {
  const key = `topup:${input.paymentId}`;
  const replay = async (existing: LedgerEntryDoc) => {
    if (existing.memberId.toString() !== memberId || existing.amountCents !== input.amountCents) {
      throw conflict('payment_id_conflict', 'paymentId was already used for a different top-up');
    }
    return { entry: toDto(existing), created: false };
  };

  const existing = await findByKey(key);
  if (existing) return replay(existing);

  try {
    const entry = await mongoose.connection.transaction((session) =>
      postEntry(
        { memberId, amountCents: input.amountCents, type: 'topup', refType: 'payment', refId: input.paymentId, idempotencyKey: key },
        session,
      ),
    );
    return { entry: toDto(entry), created: true };
  } catch (err) {
    if (isDuplicateKey(err)) {
      const raced = await findByKey(key);
      if (raced) return replay(raced);
    }
    throw err;
  }
}

export async function listTransactions(memberId: string, opts: { limit: number; cursor?: string }) {
  const filter: Record<string, unknown> = { memberId };
  if (opts.cursor) {
    if (!isValidObjectId(opts.cursor)) throw badRequest('invalid_cursor', 'Invalid cursor');
    filter._id = { $lt: opts.cursor };
  }
  const docs = await LedgerEntry.find(filter)
    .sort({ _id: -1 })
    .limit(opts.limit + 1)
    .lean<LedgerEntryDoc[]>();
  const page = docs.slice(0, opts.limit);
  return {
    items: page.map(toDto),
    nextCursor: docs.length > opts.limit ? page[page.length - 1]!._id.toString() : null,
  };
}
