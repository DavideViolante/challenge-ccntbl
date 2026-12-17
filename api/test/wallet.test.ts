import mongoose from 'mongoose';
import request from 'supertest';
import { createApp } from '../src/app';
import { User } from '../src/modules/auth/repositories/user.model';
import { LedgerEntry } from '../src/modules/wallet/repositories/ledger.model';
import { InsufficientFundsError, postEntry } from '../src/modules/wallet/services/wallet.service';
import { librarianAgent, memberAgent } from './helpers';

const app = createApp();

const ledgerSum = async (memberId: string) => {
  const [row] = await LedgerEntry.aggregate([
    { $match: { memberId: new mongoose.Types.ObjectId(memberId) } },
    { $group: { _id: null, sum: { $sum: '$amountCents' } } },
  ]);
  return row?.sum ?? 0;
};
const balanceOf = async (memberId: string) => (await User.findById(memberId))!.balanceCents;

const post = (memberId: string, amountCents: number, key: string, allowNegative = false) =>
  mongoose.connection.transaction((session) =>
    postEntry(
      { memberId, amountCents, type: amountCents > 0 ? 'topup' : 'late_fee', refType: 'loan', refId: key, idempotencyKey: key, allowNegative },
      session,
    ),
  );

describe('top-up (mock payment)', () => {
  it('credits the wallet and records a traceable ledger entry', async () => {
    const { agent, id } = await memberAgent(app);
    const res = await agent.post('/wallet/top-ups').send({ paymentId: 'pay_000001', amountCents: 1500 }).expect(201);
    expect(res.body.balanceAfterCents).toBe(1500);

    expect((await agent.get('/wallet')).body).toEqual({ balanceCents: 1500 });
    const tx = (await agent.get('/wallet/transactions')).body.items;
    expect(tx).toHaveLength(1);
    expect(tx[0]).toMatchObject({ type: 'topup', refType: 'payment', refId: 'pay_000001', amountCents: 1500, balanceAfterCents: 1500 });
    expect(await ledgerSum(id)).toBe(await balanceOf(id));
  });

  it('credits once when the provider repeats a payment, even concurrently', async () => {
    const { agent, id } = await memberAgent(app);
    const send = () => agent.post('/wallet/top-ups').send({ paymentId: 'pay_dupe_01', amountCents: 1000 });
    const results = await Promise.all(Array.from({ length: 6 }, send));
    expect(results.every((r) => r.status === 200 || r.status === 201)).toBe(true);
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await balanceOf(id)).toBe(1000);
    expect(await LedgerEntry.countDocuments({ memberId: id })).toBe(1);
    // sequential replay too
    await agent.post('/wallet/top-ups').send({ paymentId: 'pay_dupe_01', amountCents: 1000 }).expect(200);
    expect(await balanceOf(id)).toBe(1000);
  });

  it('rejects reusing a paymentId for another amount or another member', async () => {
    const a = await memberAgent(app);
    const b = await memberAgent(app);
    await a.agent.post('/wallet/top-ups').send({ paymentId: 'pay_shared1', amountCents: 500 }).expect(201);
    await a.agent.post('/wallet/top-ups').send({ paymentId: 'pay_shared1', amountCents: 600 }).expect(409);
    await b.agent.post('/wallet/top-ups').send({ paymentId: 'pay_shared1', amountCents: 500 }).expect(409);
    expect(await balanceOf(b.id)).toBe(0);
  });

  it('validates amounts and restricts the wallet to authenticated members', async () => {
    const { agent } = await memberAgent(app);
    await agent.post('/wallet/top-ups').send({ paymentId: 'pay_bad_001', amountCents: 5 }).expect(400);
    await agent.post('/wallet/top-ups').send({ paymentId: 'pay_bad_002', amountCents: 10.5 }).expect(400);
    await request(app).get('/wallet').expect(401);
    const librarian = await librarianAgent(app);
    await librarian.get('/wallet').expect(403);
  });

  it('paginates transactions newest first', async () => {
    const { agent } = await memberAgent(app);
    for (let i = 1; i <= 3; i++) {
      await agent.post('/wallet/top-ups').send({ paymentId: `pay_page_0${i}`, amountCents: 100 * i }).expect(201);
    }
    const first = (await agent.get('/wallet/transactions').query({ limit: 2 })).body;
    expect(first.items.map((e: { refId: string }) => e.refId)).toEqual(['pay_page_03', 'pay_page_02']);
    const second = (await agent.get('/wallet/transactions').query({ limit: 2, cursor: first.nextCursor })).body;
    expect(second.items.map((e: { refId: string }) => e.refId)).toEqual(['pay_page_01']);
    expect(second.nextCursor).toBeNull();
  });
});

describe('ledger postings', () => {
  it('refuses a debit that would make the balance negative, but allows late fees to', async () => {
    const { id } = await memberAgent(app);
    await post(id, 500, 'k-credit');
    await expect(post(id, -600, 'k-debit-too-big')).rejects.toBeInstanceOf(InsufficientFundsError);
    expect(await balanceOf(id)).toBe(500);

    await post(id, -600, 'k-late-fee', true);
    expect(await balanceOf(id)).toBe(-100);
    // balance is below zero, so a normal debit is refused
    await expect(post(id, -1, 'k-debit-negative')).rejects.toBeInstanceOf(InsufficientFundsError);
    expect(await ledgerSum(id)).toBe(await balanceOf(id));
  });

  it('never lets concurrent debits overdraw the wallet', async () => {
    const { id } = await memberAgent(app);
    await post(id, 700, 'k-seed');
    const attempts = await Promise.allSettled(Array.from({ length: 5 }, (_, i) => post(id, -300, `k-race-${i}`)));
    expect(attempts.filter((a) => a.status === 'fulfilled')).toHaveLength(2);
    expect(await balanceOf(id)).toBe(100);
    expect(await ledgerSum(id)).toBe(100);
  });

  it('an idempotency key can only be applied once and rolls the balance back on duplicates', async () => {
    const { id } = await memberAgent(app);
    await post(id, 400, 'k-once');
    await expect(post(id, 400, 'k-once')).rejects.toMatchObject({ code: 11000 });
    expect(await balanceOf(id)).toBe(400);
  });
});
