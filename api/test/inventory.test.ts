import { createApp } from '../src/app';
import { User } from '../src/modules/auth/repositories/user.model';
import { Book } from '../src/modules/catalogue/repositories/book.model';
import { Loan } from '../src/modules/inventory/repositories/loan.model';
import { WaitlistEntry } from '../src/modules/inventory/repositories/waitlist.model';
import { selectPromotions } from '../src/modules/inventory/domain/rules';
import { cancelHold, expireHold, placeHold, promoteWaitlist } from '../src/modules/inventory/services/inventory.service';
import { LedgerEntry } from '../src/modules/wallet/repositories/ledger.model';
import { librarianAgent, memberAgent } from './helpers';

const app = createApp();
let isbnCounter = 0;

const newBook = (totalCopies = 1) =>
  Book.create({ isbn: `978${String(++isbnCounter).padStart(10, '0')}`, title: 'Dune', author: 'Frank Herbert', year: 1965, totalCopies });

async function fundedMember(cents = 5000) {
  const m = await memberAgent(app);
  await User.updateOne({ _id: m.id }, { balanceCents: cents });
  return m;
}
const stock = async (id: string) => (await Book.findById(id))!;
const user = async (id: string) => (await User.findById(id))!;

describe('selectPromotions (pure)', () => {
  const ok = { active: true, activeCount: 0, balanceCents: 1000 };
  it('is FIFO and skips ineligible members without dropping them', () => {
    const waiters = [
      { memberId: 'a', ...ok, balanceCents: 100 },
      { memberId: 'b', ...ok, activeCount: 3 },
      { memberId: 'c', ...ok },
      { memberId: 'd', ...ok },
    ];
    expect(selectPromotions(waiters, 1)).toEqual(['c']);
    expect(selectPromotions(waiters, 5)).toEqual(['c', 'd']);
  });
});

describe('placing a hold', () => {
  it('charges €3, takes a copy and a slot, and sets a 48h expiry', async () => {
    const book = await newBook(2);
    const m = await fundedMember();
    const res = await m.agent.post(`/books/${book.id}/holds`).expect(201);
    expect(res.body.status).toBe('held');
    const ms = new Date(res.body.holdExpiresAt).getTime() - new Date(res.body.heldAt).getTime();
    expect(ms).toBe(48 * 3600 * 1000);
    expect((await stock(book.id)).heldCopies).toBe(1);
    const u = await user(m.id);
    expect(u.balanceCents).toBe(4700);
    expect(u.activeCount).toBe(1);
    expect(await LedgerEntry.countDocuments({ memberId: m.id, type: 'hold_charge', amountCents: -300 })).toBe(1);
  });

  it('refuses without funds, without charging or reserving anything', async () => {
    const book = await newBook();
    const m = await fundedMember(200);
    const res = await m.agent.post(`/books/${book.id}/holds`).expect(402);
    expect(res.body.error.code).toBe('insufficient_funds');
    expect((await stock(book.id)).heldCopies).toBe(0);
    expect((await user(m.id)).activeCount).toBe(0);
  });

  it('refuses the same book twice', async () => {
    const book = await newBook(3);
    const m = await fundedMember();
    await m.agent.post(`/books/${book.id}/holds`).expect(201);
    const res = await m.agent.post(`/books/${book.id}/holds`).expect(409);
    expect(res.body.error.code).toBe('already_reserved');
    expect((await stock(book.id)).heldCopies).toBe(1);
    expect((await user(m.id)).balanceCents).toBe(4700);
  });

  it('enforces the limit of 3 holds+loans', async () => {
    const m = await fundedMember();
    for (let i = 0; i < 3; i++) await m.agent.post(`/books/${(await newBook()).id}/holds`).expect(201);
    const book = await newBook();
    const res = await m.agent.post(`/books/${book.id}/holds`).expect(409);
    expect(res.body.error.code).toBe('limit_reached');
    expect((await stock(book.id)).heldCopies).toBe(0);
  });

  it('is rejected when no copy is left', async () => {
    const book = await newBook(1);
    await (await fundedMember()).agent.post(`/books/${book.id}/holds`).expect(201);
    const res = await (await fundedMember()).agent.post(`/books/${book.id}/holds`).expect(409);
    expect(res.body.error.code).toBe('no_copies_available');
  });

  it('gives the last copy to exactly one of many concurrent requests', async () => {
    const book = await newBook(1);
    const members = await Promise.all(Array.from({ length: 8 }, () => fundedMember()));
    const results = await Promise.all(members.map((m) => m.agent.post(`/books/${book.id}/holds`)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(7);
    expect((await stock(book.id)).heldCopies).toBe(1);
    expect(await Loan.countDocuments({ bookId: book.id, status: 'held' })).toBe(1);
    // Losers were not charged.
    const balances = await Promise.all(members.map(async (m) => (await user(m.id)).balanceCents));
    expect(balances.filter((b) => b === 4700)).toHaveLength(1);
    expect(balances.filter((b) => b === 5000)).toHaveLength(7);
  });

  it('never exceeds 3 slots under concurrent requests for different books', async () => {
    const m = await fundedMember();
    const books = await Promise.all(Array.from({ length: 6 }, () => newBook()));
    const results = await Promise.all(books.map((b) => m.agent.post(`/books/${b.id}/holds`)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(3);
    const u = await user(m.id);
    expect(u.activeCount).toBe(3);
    expect(u.balanceCents).toBe(5000 - 900);
  });

  it('allows only one hold for the same book under concurrent requests from one member', async () => {
    const book = await newBook(5);
    const m = await fundedMember();
    const results = await Promise.all(Array.from({ length: 5 }, () => m.agent.post(`/books/${book.id}/holds`)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect((await stock(book.id)).heldCopies).toBe(1);
    expect((await user(m.id)).balanceCents).toBe(4700);
  });
});

describe('cancelling and expiring', () => {
  it('cancel refunds €3 and frees the copy and slot', async () => {
    const book = await newBook();
    const m = await fundedMember();
    const hold = (await m.agent.post(`/books/${book.id}/holds`)).body;
    await m.agent.post(`/loans/${hold.id}/cancel`).expect(200);
    expect((await stock(book.id)).heldCopies).toBe(0);
    const u = await user(m.id);
    expect(u.balanceCents).toBe(5000);
    expect(u.activeCount).toBe(0);
    await m.agent.post(`/loans/${hold.id}/cancel`).expect(409); // not refunded twice
    expect((await user(m.id)).balanceCents).toBe(5000);
  });

  it("a member cannot cancel someone else's hold", async () => {
    const book = await newBook();
    const owner = await fundedMember();
    const hold = (await owner.agent.post(`/books/${book.id}/holds`)).body;
    await (await fundedMember()).agent.post(`/loans/${hold.id}/cancel`).expect(404);
  });

  it('expiry frees the copy with no refund, and is idempotent', async () => {
    const book = await newBook();
    const m = await fundedMember();
    const hold = (await m.agent.post(`/books/${book.id}/holds`)).body;
    const later = new Date(Date.now() + 49 * 3600 * 1000);
    expect(await expireHold(hold.id, new Date())).toBe(false); // too early
    expect(await expireHold(hold.id, later)).toBe(true);
    expect(await expireHold(hold.id, later)).toBe(false);
    expect((await stock(book.id)).heldCopies).toBe(0);
    const u = await user(m.id);
    expect(u.balanceCents).toBe(4700);
    expect(u.activeCount).toBe(0);
  });

  it('a late cancel gets no refund', async () => {
    const book = await newBook();
    const m = await fundedMember();
    const hold = (await m.agent.post(`/books/${book.id}/holds`)).body;
    await expect(cancelHold(m.id, hold.id, new Date(Date.now() + 49 * 3600 * 1000))).rejects.toMatchObject({ code: 'hold_expired' });
    expect((await user(m.id)).balanceCents).toBe(4700);
    expect((await Loan.findById(hold.id))!.status).toBe('expired');
  });
});

describe('pickup and return', () => {
  it('librarian confirms pickup (due in 21 days) then return', async () => {
    const lib = await librarianAgent(app);
    const book = await newBook();
    const m = await fundedMember();
    const hold = (await m.agent.post(`/books/${book.id}/holds`)).body;

    await m.agent.post(`/librarian/loans/${hold.id}/pickup`).expect(403);
    const loan = (await lib.post(`/librarian/loans/${hold.id}/pickup`).expect(200)).body;
    expect(loan.status).toBe('active');
    const listed = (await lib.get('/librarian/loans').query({ memberEmail: m.email })).body.items;
    expect(listed[0].memberEmail).toBe(m.email);
    expect(new Date(loan.dueAt).getTime() - new Date(loan.pickedUpAt).getTime()).toBe(21 * 24 * 3600 * 1000);
    let b = await stock(book.id);
    expect([b.heldCopies, b.loanedCopies]).toEqual([0, 1]);
    await m.agent.post(`/loans/${hold.id}/cancel`).expect(409);
    await lib.post(`/librarian/loans/${hold.id}/pickup`).expect(409);

    await lib.post(`/librarian/loans/${hold.id}/return`).expect(200);
    b = await stock(book.id);
    expect(b.loanedCopies).toBe(0);
    expect((await user(m.id)).activeCount).toBe(0);
    await lib.post(`/librarian/loans/${hold.id}/return`).expect(409);
  });

  it('cannot collect an expired hold', async () => {
    const lib = await librarianAgent(app);
    const book = await newBook();
    const m = await fundedMember();
    const hold = (await m.agent.post(`/books/${book.id}/holds`)).body;
    await Loan.updateOne({ _id: hold.id }, { holdExpiresAt: new Date(Date.now() - 1000) });
    const res = await lib.post(`/librarian/loans/${hold.id}/pickup`).expect(409);
    expect(res.body.error.code).toBe('hold_expired');
    expect((await stock(book.id)).heldCopies).toBe(0);
  });

  it('history: member sees own loans, librarian can filter by member', async () => {
    const lib = await librarianAgent(app);
    const m = await fundedMember();
    const other = await fundedMember();
    await m.agent.post(`/books/${(await newBook()).id}/holds`).expect(201);
    await other.agent.post(`/books/${(await newBook()).id}/holds`).expect(201);
    const mine = (await m.agent.get('/loans').expect(200)).body;
    expect(mine.items).toHaveLength(1);
    const seen = (await lib.get('/librarian/loans').query({ memberEmail: m.email }).expect(200)).body;
    expect(seen.items).toHaveLength(1);
    expect(seen.items[0].memberId).toBe(m.id);
    await m.agent.get('/librarian/loans').expect(403);
  });
});

describe('waitlist', () => {
  it('cannot join while copies are available; joins when none; no duplicates', async () => {
    const book = await newBook(1);
    const a = await fundedMember();
    const b = await fundedMember();
    await b.agent.post(`/books/${book.id}/waitlist`).expect(409);
    await a.agent.post(`/books/${book.id}/holds`).expect(201);
    const joined = await b.agent.post(`/books/${book.id}/waitlist`).expect(201);
    expect(joined.body.position).toBe(1);
    await b.agent.post(`/books/${book.id}/waitlist`).expect(409);
    await b.agent.delete(`/books/${book.id}/waitlist`).expect(204);
  });

  it('promotes the first eligible member when a copy is freed, keeping skipped members in place', async () => {
    const book = await newBook(1);
    const holder = await fundedMember();
    const broke = await fundedMember();
    const eligible = await fundedMember();
    const hold = (await holder.agent.post(`/books/${book.id}/holds`)).body;
    await broke.agent.post(`/books/${book.id}/waitlist`).expect(201);
    await eligible.agent.post(`/books/${book.id}/waitlist`).expect(201);
    await User.updateOne({ _id: broke.id }, { balanceCents: 100 });

    await holder.agent.post(`/loans/${hold.id}/cancel`).expect(200);
    expect(await promoteWaitlist(book.id)).toEqual([eligible.id]);

    const promoted = await Loan.findOne({ memberId: eligible.id, bookId: book.id });
    expect(promoted!.status).toBe('held');
    expect((await user(eligible.id)).balanceCents).toBe(4700);
    expect(await WaitlistEntry.countDocuments({ bookId: book.id, memberId: eligible.id })).toBe(0);
    expect(await WaitlistEntry.countDocuments({ bookId: book.id, memberId: broke.id })).toBe(1);
    expect(await promoteWaitlist(book.id)).toEqual([]); // nothing left to give
  });

  it('concurrent promotions never over-allocate', async () => {
    const book = await newBook(1);
    const holder = await fundedMember();
    const hold = (await holder.agent.post(`/books/${book.id}/holds`)).body;
    const waiters = await Promise.all(Array.from({ length: 3 }, () => fundedMember()));
    for (const w of waiters) await w.agent.post(`/books/${book.id}/waitlist`).expect(201);
    await holder.agent.post(`/loans/${hold.id}/cancel`).expect(200);
    await Promise.all([promoteWaitlist(book.id), promoteWaitlist(book.id), promoteWaitlist(book.id)]);
    expect((await stock(book.id)).heldCopies).toBe(1);
    expect(await Loan.countDocuments({ bookId: book.id, status: 'held' })).toBe(1);
  });
});

describe('guards', () => {
  it('requires a member session', async () => {
    const book = await newBook();
    await (await import('supertest')).default(app).post(`/books/${book.id}/holds`).expect(401);
    await (await librarianAgent(app)).post(`/books/${book.id}/holds`).expect(403);
  });
});
