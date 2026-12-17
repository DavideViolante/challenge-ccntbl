import { DateTime } from 'luxon';
import { createApp } from '../src/app';
import { User } from '../src/modules/auth/repositories/user.model';
import { Book } from '../src/modules/catalogue/repositories/book.model';
import { computeLateFee, lateDays } from '../src/modules/inventory/domain/lateFees';
import { Loan } from '../src/modules/inventory/repositories/loan.model';
import { returnLoan, settleLoan, sweepLateFees } from '../src/modules/inventory/services/inventory.service';
import { LedgerEntry } from '../src/modules/wallet/repositories/ledger.model';
import { librarianAgent, memberAgent } from './helpers';

const app = createApp();
const d = (iso: string) => new Date(iso);

describe('lateDays (Europe/Brussels calendar days)', () => {
  // 2025-01-22 14:00 Brussels = 13:00Z (CET)
  const due = d('2025-01-22T13:00:00Z');

  it('the whole due day is on time', () => {
    expect(lateDays(due, d('2025-01-22T22:59:59Z'))).toBe(0); // 23:59:59 Brussels
  });
  it('a day that has started counts in full (local midnight, not UTC)', () => {
    expect(lateDays(due, d('2025-01-22T23:00:00Z'))).toBe(1); // 00:00 Brussels on the 23rd
    expect(lateDays(due, d('2025-01-23T22:59:59Z'))).toBe(1);
    expect(lateDays(due, d('2025-01-23T23:00:00Z'))).toBe(2);
  });
  it('stays correct across the spring DST change (23h day)', () => {
    const dueBefore = d('2025-03-29T12:00:00Z'); // Sat 29 March
    expect(lateDays(dueBefore, d('2025-03-29T23:00:00Z'))).toBe(1); // 00:00 CET on the 30th
    expect(lateDays(dueBefore, d('2025-03-30T22:00:00Z'))).toBe(2); // 00:00 CEST on the 31st (clocks moved on the 30th)
    expect(lateDays(dueBefore, d('2025-03-30T21:59:59Z'))).toBe(1);
  });
  it('stays correct across the autumn DST change (25h day)', () => {
    const dueBefore = d('2025-10-25T12:00:00Z');
    expect(lateDays(dueBefore, d('2025-10-26T21:59:59Z'))).toBe(1);
    expect(lateDays(dueBefore, d('2025-10-26T23:00:00Z'))).toBe(2);
  });
  it('is never negative', () => {
    expect(lateDays(due, d('2025-01-01T00:00:00Z'))).toBe(0);
  });
});

describe('computeLateFee', () => {
  const due = d('2025-01-22T13:00:00Z');
  it('is €0.20 per day and below the price it is not a buy-out', () => {
    expect(computeLateFee(due, d('2025-01-27T12:00:00Z'), 2000)).toEqual({ lateDays: 5, feeCents: 100, boughtOut: false });
  });
  it('caps at the price and flags the buy-out exactly when fees reach it', () => {
    expect(computeLateFee(due, d('2025-05-02T12:00:00Z'), 2000)).toMatchObject({ lateDays: 100, feeCents: 2000, boughtOut: true });
    expect(computeLateFee(due, d('2025-05-01T12:00:00Z'), 2000)).toMatchObject({ lateDays: 99, feeCents: 1980, boughtOut: false });
    expect(computeLateFee(due, d('2025-02-01T12:00:00Z'), 50)).toMatchObject({ feeCents: 50, boughtOut: true }); // cap with a cheap book
  });
});

async function activeLoan(opts: { price?: number; copies?: number } = {}) {
  const lib = await librarianAgent(app);
  const book = await Book.create({ isbn: `978${Date.now()}${Math.floor(Math.random() * 1000)}`, title: 'Emma', author: 'Jane Austen', year: 1815, totalCopies: opts.copies ?? 2, priceCents: opts.price ?? 2000 });
  const m = await memberAgent(app);
  await User.updateOne({ _id: m.id }, { balanceCents: 1000 });
  const hold = (await m.agent.post(`/books/${book.id}/holds`).expect(201)).body;
  const loan = (await lib.post(`/librarian/loans/${hold.id}/pickup`).expect(200)).body;
  return { lib, m, book, loan, loanId: loan.id as string, due: new Date(loan.dueAt) };
}
// Noon Brussels time, exactly `days` calendar days after the due day.
const lateBy = (due: Date, days: number) =>
  DateTime.fromJSDate(due, { zone: 'Europe/Brussels' }).plus({ days }).set({ hour: 12, minute: 0 }).toJSDate();

describe('late fee settlement', () => {
  it('shows accrued fees on read without writing anything', async () => {
    const { m, loanId } = await activeLoan();
    await Loan.updateOne({ _id: loanId }, { dueAt: new Date(Date.now() - 3 * 24 * 3600 * 1000 - 3600 * 1000) });
    const mine = (await m.agent.get('/loans').expect(200)).body.items[0];
    expect(mine.lateDays).toBeGreaterThanOrEqual(3);
    expect(mine.lateFeeCents).toBe(mine.lateDays * 20);
    expect((await User.findById(m.id))!.balanceCents).toBe(700);
  });

  it('sweep posts only the new delta, is idempotent, and may make the balance negative', async () => {
    const { m, loanId, due } = await activeLoan();
    await User.updateOne({ _id: m.id }, { balanceCents: 30 });
    const t1 = lateBy(due, 5); // 5 days late = 100 cents
    expect(await sweepLateFees(t1)).toBeGreaterThanOrEqual(1);
    expect(await sweepLateFees(t1)).toBe(0); // nothing new to charge
    expect((await User.findById(m.id))!.balanceCents).toBe(-70);
    const t2 = lateBy(due, 7); // 7 days = 140 cents, delta 40
    await sweepLateFees(t2);
    expect((await User.findById(m.id))!.balanceCents).toBe(-110);
    const fees = await LedgerEntry.find({ memberId: m.id, type: 'late_fee' }).sort({ _id: 1 });
    expect(fees.map((f) => f.amountCents)).toEqual([-100, -40]);
    expect((await Loan.findById(loanId))!.lateFeeChargedCents).toBe(140);
  });

  it('a negative balance blocks new holds', async () => {
    const { m, due, loanId } = await activeLoan();
    await User.updateOne({ _id: m.id }, { balanceCents: 0 });
    await settleLoan(loanId, lateBy(due, 1));
    expect((await User.findById(m.id))!.balanceCents).toBeLessThan(0);
    const other = await Book.create({ isbn: `978${Date.now()}9`, title: 'X', author: 'Y', year: 2000 });
    await m.agent.post(`/books/${other.id}/holds`).expect(402);
  });

  it('concurrent settlements charge once', async () => {
    const { m, due, loanId } = await activeLoan();
    const t = lateBy(due, 10);
    await Promise.all([settleLoan(loanId, t), settleLoan(loanId, t), settleLoan(loanId, t)]);
    expect(await LedgerEntry.countDocuments({ memberId: m.id, type: 'late_fee' })).toBe(1);
    expect((await User.findById(m.id))!.balanceCents).toBe(700 - 200);
  });

  it('reaching the price closes the loan as bought: stock leaves, slot freed, no further fees', async () => {
    const { m, book, loanId, due } = await activeLoan({ price: 100 });
    await sweepLateFees(lateBy(due, 5)); // 5 days = 100 = price
    const loan = (await Loan.findById(loanId))!;
    expect(loan.status).toBe('bought');
    expect(loan.lateFeeChargedCents).toBe(100);
    const b = (await Book.findById(book.id))!;
    expect([b.totalCopies, b.loanedCopies]).toEqual([1, 0]);
    expect((await User.findById(m.id))!.activeCount).toBe(0);
    const balance = (await User.findById(m.id))!.balanceCents;
    await sweepLateFees(lateBy(due, 30));
    expect((await User.findById(m.id))!.balanceCents).toBe(balance);
    const mine = (await m.agent.get('/loans').expect(200)).body.items[0];
    expect(mine).toMatchObject({ status: 'bought', lateFeeCents: 100 });
  });

  it('returning late settles the fee first; returning past the price is a buy-out', async () => {
    const a = await activeLoan();
    const returned = await returnLoan(a.loanId, lateBy(a.due, 3)); // 3 days
    expect(returned.status).toBe('returned');
    expect(returned.lateFeeCents).toBe(60);
    expect((await User.findById(a.m.id))!.balanceCents).toBe(640);

    const b = await activeLoan({ price: 100 });
    expect((await returnLoan(b.loanId, lateBy(b.due, 10))).status).toBe('bought');
    expect((await Book.findById(b.book.id))!.totalCopies).toBe(1);
  });

  it('an on-time return costs nothing', async () => {
    const a = await activeLoan();
    await a.lib.post(`/librarian/loans/${a.loanId}/return`).expect(200);
    expect(await LedgerEntry.countDocuments({ memberId: a.m.id, type: 'late_fee' })).toBe(0);
  });
});
