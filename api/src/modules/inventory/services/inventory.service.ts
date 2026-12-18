import { isValidObjectId, Types, type ClientSession } from 'mongoose';
import { badRequest, conflict, notFound, AppError } from '../../../shared/errors';
import { eventBus } from '../../../shared/events';
import { runInTransaction } from '../../../shared/tx';
import { Book } from '../../catalogue/repositories/book.model';
import type { CopiesChangedEvent } from '../../catalogue/services/catalogue.service';
import { User } from '../../auth/repositories/user.model';
import { HOLD_FEE_CENTS } from '../../wallet/domain/money';
import { InsufficientFundsError, isDuplicateKey, postEntry } from '../../wallet/services/wallet.service';
import { computeLateFee, lateDays, brusselsDate } from '../domain/lateFees';
import { holdBlocker, holdExpiry, loanDueDate, selectPromotions, type HoldBlocker } from '../domain/rules';
import type {
  HoldCancelledEvent,
  HoldExpiredEvent,
  HoldPlacedEvent,
  LoanBoughtOutEvent,
  LoanReturnedEvent,
  LoanStartedEvent,
} from '../domain/events';
import { Loan, OPEN_STATUSES, type LoanDoc } from '../repositories/loan.model';
import { WaitlistEntry } from '../repositories/waitlist.model';

export interface LoanDto {
  id: string;
  memberId: string;
  /** Only set on listings, where it is resolved in one batch query. */
  memberEmail?: string;
  bookId: string;
  bookTitle: string;
  bookPriceCents: number;
  status: LoanDoc['status'];
  heldAt: Date;
  holdExpiresAt: Date;
  pickedUpAt?: Date;
  dueAt?: Date;
  closedAt?: Date;
  lateFeeChargedCents: number;
  /** Fee accrued as of now (computed, not stored). Equals the charged fee once the loan is closed. */
  lateDays: number;
  lateFeeCents: number;
}

export const toLoanDto = (l: LoanDoc, now = new Date()): LoanDto => {
  const late = l.status === 'active' && l.dueAt ? computeLateFee(l.dueAt, now, l.bookPriceCents) : undefined;
  return {
    id: l._id.toString(),
    memberId: l.memberId.toString(),
    bookId: l.bookId.toString(),
    bookTitle: l.bookTitle,
    bookPriceCents: l.bookPriceCents,
    status: l.status,
    heldAt: l.heldAt,
    holdExpiresAt: l.holdExpiresAt,
    pickedUpAt: l.pickedUpAt,
    dueAt: l.dueAt,
    closedAt: l.closedAt,
    lateFeeChargedCents: l.lateFeeChargedCents,
    lateDays: late?.lateDays ?? (l.dueAt && l.closedAt ? lateDays(l.dueAt, l.closedAt) : 0),
    lateFeeCents: late?.feeCents ?? l.lateFeeChargedCents,
  };
};

const blockerErrors: Record<HoldBlocker, AppError> = {
  inactive: new AppError(403, 'account_inactive', 'Account is not active'),
  limit_reached: new AppError(409, 'limit_reached', 'You can hold or borrow at most 3 books at a time'),
  insufficient_funds: new AppError(402, 'insufficient_funds', 'Wallet balance is too low for the €3 hold fee'),
};

const parseId = (id: string, what = 'id') => {
  if (!isValidObjectId(id)) throw badRequest('invalid_id', `Invalid ${what}`);
  return new Types.ObjectId(id);
};

const publishCopiesFreed = (bookId: Types.ObjectId | string) =>
  eventBus.publish<CopiesChangedEvent>({
    type: 'book.copies_increased',
    bookId: bookId.toString(),
  });

/** Atomically takes one free copy: held + loaned must stay below total. */
async function takeCopy(bookId: Types.ObjectId, session: ClientSession) {
  return Book.findOneAndUpdate(
    {
      _id: bookId,
      $expr: {
        $lt: [{ $add: ['$heldCopies', '$loanedCopies'] }, '$totalCopies'],
      },
    },
    { $inc: { heldCopies: 1 } },
    { new: true, session },
  ).lean();
}

export async function placeHold(
  memberIdRaw: string,
  bookIdRaw: string,
  opts: { source?: 'member' | 'waitlist'; now?: Date } = {},
): Promise<LoanDto> {
  const memberId = parseId(memberIdRaw, 'member id');
  const bookId = parseId(bookIdRaw, 'book id');
  const now = opts.now ?? new Date();
  const source = opts.source ?? 'member';

  try {
    const loan = await runInTransaction(async (session, emit) => {
      const book = await takeCopy(bookId, session);
      if (!book) {
        if (!(await Book.exists({ _id: bookId }))) throw notFound('book_not_found', 'Book not found');
        throw conflict('no_copies_available', 'No copy is available; you can join the waitlist');
      }
      const loanId = new Types.ObjectId();
      // Atomically: balance >= €3, fewer than 3 open items, account active; then ledger entry.
      await postEntry(
        {
          memberId,
          amountCents: -HOLD_FEE_CENTS,
          type: 'hold_charge',
          refType: 'hold',
          refId: loanId.toString(),
          idempotencyKey: `hold_charge:${loanId}`,
          claimSlot: true,
        },
        session,
      );
      const [created] = await Loan.create(
        [
          {
            _id: loanId,
            memberId,
            bookId,
            bookTitle: book.title,
            bookPriceCents: book.priceCents,
            status: 'held',
            heldAt: now,
            holdExpiresAt: holdExpiry(now),
          },
        ],
        { session },
      );
      await WaitlistEntry.deleteOne({ memberId, bookId }, { session });
      emit({
        type: 'hold.placed',
        loanId: loanId.toString(),
        memberId: memberId.toString(),
        bookId: bookId.toString(),
        source,
      } as HoldPlacedEvent);
      return created!.toObject() as LoanDoc;
    });
    return toLoanDto(loan);
  } catch (err) {
    if (isDuplicateKey(err)) throw conflict('already_reserved', 'You already hold or borrow this book');
    if (err instanceof InsufficientFundsError) {
      // The atomic update failed: find out which rule was violated to return an accurate error.
      const user = await User.findById(memberId).lean();
      const blocker =
        user &&
        holdBlocker({
          active: user.status === 'active',
          activeCount: user.activeCount,
          balanceCents: user.balanceCents,
        });
      throw blocker ? blockerErrors[blocker] : err;
    }
    throw err;
  }
}

/** Moves a still-open hold to a final state and frees its copy and slot. Returns undefined if the state changed meanwhile. */
async function closeHold(
  loanId: Types.ObjectId,
  to: 'cancelled' | 'expired',
  now: Date,
  session: ClientSession,
  extra: {
    memberId?: Types.ObjectId;
    onlyIfExpired?: boolean;
    onlyIfNotExpired?: boolean;
  } = {},
) {
  const filter: Record<string, unknown> = { _id: loanId, status: 'held' };
  if (extra.memberId) filter.memberId = extra.memberId;
  if (extra.onlyIfExpired) filter.holdExpiresAt = { $lte: now };
  if (extra.onlyIfNotExpired) filter.holdExpiresAt = { $gt: now };
  const loan = await Loan.findOneAndUpdate(
    filter,
    { $set: { status: to, closedAt: now } },
    { new: true, session },
  ).lean<LoanDoc>();
  if (!loan) return undefined;
  await Book.updateOne({ _id: loan.bookId }, { $inc: { heldCopies: -1 } }, { session });
  await User.updateOne({ _id: loan.memberId }, { $inc: { activeCount: -1 } }, { session });
  return loan;
}

export async function cancelHold(memberIdRaw: string, loanIdRaw: string, now = new Date()): Promise<LoanDto> {
  const memberId = parseId(memberIdRaw);
  const loanId = parseId(loanIdRaw, 'loan id');
  const loan = await runInTransaction(async (session, emit) => {
    const closed = await closeHold(loanId, 'cancelled', now, session, {
      memberId,
      onlyIfNotExpired: true,
    });
    if (!closed) return undefined;
    await postEntry(
      {
        memberId,
        amountCents: HOLD_FEE_CENTS,
        type: 'hold_refund',
        refType: 'hold',
        refId: loanId.toString(),
        idempotencyKey: `hold_refund:${loanId}`,
      },
      session,
    );
    emit({
      type: 'hold.cancelled',
      loanId: loanId.toString(),
      memberId: memberId.toString(),
      bookId: closed.bookId.toString(),
    } as HoldCancelledEvent);
    emit({
      type: 'book.copies_increased',
      bookId: closed.bookId.toString(),
    } as CopiesChangedEvent);
    return closed;
  });
  if (loan) return toLoanDto(loan);

  const existing = await Loan.findOne({
    _id: loanId,
    memberId,
  }).lean<LoanDoc>();
  if (!existing) throw notFound('loan_not_found', 'Hold not found');
  if (existing.status === 'held') {
    // Past its 48h window: it is no longer cancellable and the fee is not refunded.
    await expireHold(loanIdRaw, now);
    throw conflict('hold_expired', 'The hold has already expired');
  }
  throw conflict('not_a_hold', `Only an active hold can be cancelled (status: ${existing.status})`);
}

/** Expires a hold whose 48h window has elapsed. No refund. Safe to call repeatedly. */
export async function expireHold(loanIdRaw: string, now = new Date()): Promise<boolean> {
  const loanId = parseId(loanIdRaw);
  const loan = await runInTransaction(async (session, emit) => {
    const closed = await closeHold(loanId, 'expired', now, session, {
      onlyIfExpired: true,
    });
    if (!closed) return undefined;
    emit({
      type: 'hold.expired',
      loanId: loanId.toString(),
      memberId: closed.memberId.toString(),
      bookId: closed.bookId.toString(),
    } as HoldExpiredEvent);
    emit({
      type: 'book.copies_increased',
      bookId: closed.bookId.toString(),
    } as CopiesChangedEvent);
    return closed;
  });
  return Boolean(loan);
}

/** Librarian confirms the member collected the book: the hold becomes a 21-day loan. */
export async function confirmPickup(loanIdRaw: string, now = new Date()): Promise<LoanDto> {
  const loanId = parseId(loanIdRaw, 'loan id');
  const loan = await runInTransaction(async (session, emit) => {
    const updated = await Loan.findOneAndUpdate(
      { _id: loanId, status: 'held', holdExpiresAt: { $gt: now } },
      { $set: { status: 'active', pickedUpAt: now, dueAt: loanDueDate(now) } },
      { new: true, session },
    ).lean<LoanDoc>();
    if (!updated) return undefined;
    await Book.updateOne({ _id: updated.bookId }, { $inc: { heldCopies: -1, loanedCopies: 1 } }, { session });
    emit({
      type: 'loan.started',
      loanId: loanId.toString(),
      memberId: updated.memberId.toString(),
      bookId: updated.bookId.toString(),
    } as LoanStartedEvent);
    return updated;
  });
  if (loan) return toLoanDto(loan);

  const existing = await Loan.findById(loanId).lean<LoanDoc>();
  if (!existing) throw notFound('loan_not_found', 'Hold not found');
  if (existing.status === 'held') {
    await expireHold(loanIdRaw, now);
    throw conflict('hold_expired', 'The hold has expired');
  }
  throw conflict('not_a_hold', `Only an active hold can be collected (status: ${existing.status})`);
}

export async function returnLoan(loanIdRaw: string, now = new Date()): Promise<LoanDto> {
  const loanId = parseId(loanIdRaw, 'loan id');
  // Settle outstanding fees first; if they reach the price the loan is closed as a buy-out instead.
  const settled = await settleLoan(loanIdRaw, now);
  if (settled?.status === 'bought') return toLoanDto(settled, now);

  const loan = await runInTransaction(async (session, emit) => {
    const updated = await Loan.findOneAndUpdate(
      { _id: loanId, status: 'active' },
      { $set: { status: 'returned', closedAt: now } },
      { new: true, session },
    ).lean<LoanDoc>();
    if (!updated) return undefined;
    await Book.updateOne({ _id: updated.bookId }, { $inc: { loanedCopies: -1 } }, { session });
    await User.updateOne({ _id: updated.memberId }, { $inc: { activeCount: -1 } }, { session });
    emit({
      type: 'loan.returned',
      loanId: loanId.toString(),
      memberId: updated.memberId.toString(),
      bookId: updated.bookId.toString(),
    } as LoanReturnedEvent);
    emit({
      type: 'book.copies_increased',
      bookId: updated.bookId.toString(),
    } as CopiesChangedEvent);
    return updated;
  });
  if (loan) return toLoanDto(loan, now);
  const existing = await Loan.exists({ _id: loanId });
  if (!existing) throw notFound('loan_not_found', 'Loan not found');
  throw conflict('not_active_loan', 'Only a collected loan can be returned');
}

/**
 * Posts any late fee accrued since the last settlement to the ledger (may drive the balance
 * negative). When the fee reaches the retail price the loan is closed as bought: the copy leaves
 * the stock and no further fees accrue. Safe to run repeatedly and concurrently.
 */
export async function settleLoan(loanIdRaw: string, now = new Date()): Promise<LoanDoc | undefined> {
  const loanId = parseId(loanIdRaw, 'loan id');
  const current = await Loan.findOne({
    _id: loanId,
    status: 'active',
  }).lean<LoanDoc>();
  if (!current?.dueAt) return undefined;
  const fee = computeLateFee(current.dueAt, now, current.bookPriceCents);
  const delta = fee.feeCents - current.lateFeeChargedCents;
  if (delta <= 0 && !fee.boughtOut) return undefined;

  return runInTransaction(async (session, emit) => {
    // The previously charged amount acts as an optimistic lock against concurrent settlements.
    const update: Record<string, unknown> = {
      lateFeeChargedCents: fee.feeCents,
    };
    if (fee.boughtOut) Object.assign(update, { status: 'bought', closedAt: now });
    const updated = await Loan.findOneAndUpdate(
      {
        _id: loanId,
        status: 'active',
        lateFeeChargedCents: current.lateFeeChargedCents,
      },
      { $set: update },
      { new: true, session },
    ).lean<LoanDoc>();
    if (!updated) return undefined;

    if (delta > 0) {
      await postEntry(
        {
          memberId: updated.memberId,
          amountCents: -delta,
          type: 'late_fee',
          refType: 'loan',
          refId: loanId.toString(),
          idempotencyKey: `late_fee:${loanId}:${brusselsDate(now)}`,
          allowNegative: true,
        },
        session,
      );
    }
    if (fee.boughtOut) {
      await Book.updateOne({ _id: updated.bookId }, { $inc: { totalCopies: -1, loanedCopies: -1 } }, { session });
      await User.updateOne({ _id: updated.memberId }, { $inc: { activeCount: -1 } }, { session });
      emit({
        type: 'loan.bought_out',
        loanId: loanId.toString(),
        memberId: updated.memberId.toString(),
        bookId: updated.bookId.toString(),
      } as LoanBoughtOutEvent);
    }
    return updated;
  });
}

/** Daily job: settles every overdue loan. Returns how many loans were touched. */
export async function sweepLateFees(now = new Date()): Promise<number> {
  let touched = 0;
  let after: Types.ObjectId | undefined;
  for (;;) {
    const batch = await Loan.find(
      {
        status: 'active',
        dueAt: { $lt: now },
        ...(after && { _id: { $gt: after } }),
      },
      { _id: 1 },
    )
      .sort({ _id: 1 })
      .limit(200)
      .lean();
    if (!batch.length) return touched;
    for (const { _id } of batch) {
      if (await settleLoan(_id.toString(), now)) touched++;
    }
    after = batch[batch.length - 1]!._id;
  }
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export async function listLoans(
  filter: { memberId?: string; status?: LoanDoc['status'] | 'open' },
  { limit, cursor }: { limit: number; cursor?: string },
): Promise<Page<LoanDto>> {
  const query: Record<string, unknown> = {};
  if (filter.memberId) query.memberId = parseId(filter.memberId);
  if (filter.status === 'open') query.status = { $in: OPEN_STATUSES };
  else if (filter.status) query.status = filter.status;
  if (cursor) query._id = { $lt: parseId(cursor, 'cursor') };
  const rows = await Loan.find(query)
    .sort({ _id: -1 })
    .limit(limit + 1)
    .lean<LoanDoc[]>();
  const items = rows.slice(0, limit).map((l) => toLoanDto(l));
  const users = await User.find({ _id: { $in: [...new Set(items.map((i) => i.memberId))] } }, { email: 1 }).lean();
  const emails = new Map(users.map((u) => [u._id.toString(), u.email]));
  for (const item of items) item.memberEmail = emails.get(item.memberId);
  return {
    items,
    nextCursor: rows.length > limit ? items[items.length - 1]!.id : null,
  };
}

// ---- Waitlist ----

export async function joinWaitlist(memberIdRaw: string, bookIdRaw: string) {
  const memberId = parseId(memberIdRaw);
  const bookId = parseId(bookIdRaw, 'book id');
  const book = await Book.findById(bookId).lean();
  if (!book) throw notFound('book_not_found', 'Book not found');
  if (book.totalCopies - book.heldCopies - book.loanedCopies > 0) {
    throw conflict('copies_available', 'A copy is available, place a hold instead');
  }
  if (await Loan.exists({ memberId, bookId, status: { $in: OPEN_STATUSES } })) {
    throw conflict('already_reserved', 'You already hold or borrow this book');
  }
  try {
    await WaitlistEntry.create({ memberId, bookId });
  } catch (err) {
    if (!isDuplicateKey(err)) throw err;
    throw conflict('already_waiting', 'You are already on the waitlist for this book');
  }
  return {
    bookId: bookId.toString(),
    position: await waitlistPosition(memberId, bookId),
  };
}

async function waitlistPosition(memberId: Types.ObjectId, bookId: Types.ObjectId) {
  const entry = await WaitlistEntry.findOne({ memberId, bookId }).lean();
  if (!entry) return null;
  return (await WaitlistEntry.countDocuments({ bookId, _id: { $lt: entry._id } })) + 1;
}

export async function leaveWaitlist(memberIdRaw: string, bookIdRaw: string) {
  const res = await WaitlistEntry.deleteOne({
    memberId: parseId(memberIdRaw),
    bookId: parseId(bookIdRaw, 'book id'),
  });
  if (!res.deletedCount) throw notFound('not_waiting', 'You are not on this waitlist');
}

export async function listMyWaitlist(memberIdRaw: string) {
  const memberId = parseId(memberIdRaw);
  const entries = await WaitlistEntry.find({ memberId }).sort({ _id: -1 }).lean();
  const books = await Book.find({ _id: { $in: entries.map((e) => e.bookId) } }, { title: 1, author: 1 }).lean();
  const byId = new Map(books.map((b) => [b._id.toString(), b]));
  return Promise.all(
    entries.map(async (e) => ({
      bookId: e.bookId.toString(),
      title: byId.get(e.bookId.toString())?.title ?? '',
      joinedAt: e.createdAt,
      position: await waitlistPosition(memberId, e.bookId),
    })),
  );
}

/**
 * Hands free copies to the first eligible waiting members (FIFO). Members who cannot be served
 * (limit reached, balance below €3) are skipped but keep their place. Idempotent and safe to run
 * concurrently: placeHold re-checks everything atomically.
 */
export async function promoteWaitlist(bookIdRaw: string, now = new Date()): Promise<string[]> {
  const bookId = parseId(bookIdRaw, 'book id');
  const book = await Book.findById(bookId).lean();
  if (!book) return [];
  const free = book.totalCopies - book.heldCopies - book.loanedCopies;
  if (free <= 0) return [];

  const waiting = await WaitlistEntry.find({ bookId }).sort({ _id: 1 }).limit(200).lean();
  const users = await User.find(
    { _id: { $in: waiting.map((w) => w.memberId) } },
    { status: 1, activeCount: 1, balanceCents: 1 },
  ).lean();
  const byId = new Map(users.map((u) => [u._id.toString(), u]));
  const candidates = waiting.flatMap((w) => {
    const u = byId.get(w.memberId.toString());
    if (!u) return [];
    return [
      {
        memberId: w.memberId.toString(),
        active: u.status === 'active',
        activeCount: u.activeCount,
        balanceCents: u.balanceCents,
      },
    ];
  });

  const promoted: string[] = [];
  for (const memberId of selectPromotions(candidates, free)) {
    try {
      await placeHold(memberId, bookIdRaw, { source: 'waitlist', now });
      promoted.push(memberId);
    } catch (err) {
      if (!(err instanceof AppError)) throw err; // lost a race or became ineligible: try the next one next time
    }
  }
  return promoted;
}

/** Removes a deleted member from every waitlist. */
export const clearWaitlistsFor = (memberId: string) => WaitlistEntry.deleteMany({ memberId: parseId(memberId) });
