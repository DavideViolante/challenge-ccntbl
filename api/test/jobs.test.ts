import { createApp } from '../src/app';
import { runDailySweep, notifyOnce } from '../src/jobs/dailySweep';
import { registerEventHandlers } from '../src/jobs/handlers';
import { closeQueues, getQueues } from '../src/jobs/queues';
import { startWorkers } from '../src/jobs/workers';
import { User } from '../src/modules/auth/repositories/user.model';
import { Book } from '../src/modules/catalogue/repositories/book.model';
import { Loan } from '../src/modules/inventory/repositories/loan.model';
import { WaitlistEntry } from '../src/modules/inventory/repositories/waitlist.model';
import { Notification } from '../src/modules/notifications/repositories/notification.model';
import { eventBus } from '../src/shared/events';
import { sendMail } from '../src/shared/mailer';
import { memberAgent } from './helpers';

jest.mock('../src/shared/mailer', () => ({ sendMail: jest.fn().mockResolvedValue(undefined) }));
const sendMailMock = sendMail as jest.Mock;

const app = createApp();
let isbn = 0;
const newBook = (totalCopies = 1) =>
  Book.create({ isbn: `979${String(++isbn).padStart(10, '0')}`, title: 'Persuasion', author: 'Jane Austen', year: 1817, totalCopies });
const funded = async () => {
  const m = await memberAgent(app);
  await User.updateOne({ _id: m.id }, { balanceCents: 5000 });
  return m;
};
const until = async (check: () => Promise<boolean>, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('condition not met in time');
};
const mailsTo = (to: string) => sendMailMock.mock.calls.filter(([m]) => m.to === to);

let workers: ReturnType<typeof startWorkers>[] = [];
beforeEach(() => sendMailMock.mockReset().mockResolvedValue(undefined));
afterEach(async () => {
  await Promise.all(workers.map((w) => w.close()));
  workers = [];
  eventBus.clear();
});
afterAll(async () => {
  await closeQueues();
});

describe('email notifications', () => {
  it('sends each notification exactly once, even with two workers and repeated triggers', async () => {
    workers = [startWorkers(), startWorkers()];
    const m = await funded();
    const book = await newBook(2);
    const hold = (await m.agent.post(`/books/${book.id}/holds`).expect(201)).body;

    const created = await Promise.all([notifyOnce('hold_ready', hold.id), notifyOnce('hold_ready', hold.id), notifyOnce('hold_ready', hold.id)]);
    expect(created.filter(Boolean)).toHaveLength(1);
    await until(async () => (await Notification.findOne({ entityId: hold.id }))?.status === 'sent');
    await notifyOnce('hold_ready', hold.id);
    await new Promise((r) => setTimeout(r, 300));
    expect(mailsTo(m.email)).toHaveLength(1);
    expect(mailsTo(m.email)[0]![0].subject).toContain('Persuasion');
  });

  it('retries a failing send until it succeeds', async () => {
    workers = [startWorkers()];
    sendMailMock.mockRejectedValueOnce(new Error('smtp down')).mockRejectedValueOnce(new Error('smtp down'));
    const m = await funded();
    const book = await newBook(2);
    const hold = (await m.agent.post(`/books/${book.id}/holds`).expect(201)).body;
    await notifyOnce('hold_ready', hold.id);
    await until(async () => (await Notification.findOne({ entityId: hold.id }))?.status === 'sent');
    expect(sendMailMock).toHaveBeenCalledTimes(3);
    expect((await Notification.findOne({ entityId: hold.id }))!.attempts).toBe(3);
  });

  it('is marked failed after exhausting retries', async () => {
    workers = [startWorkers()];
    sendMailMock.mockRejectedValue(new Error('smtp down'));
    const m = await funded();
    const book = await newBook(2);
    const hold = (await m.agent.post(`/books/${book.id}/holds`).expect(201)).body;
    await notifyOnce('hold_ready', hold.id);
    await until(async () => (await Notification.findOne({ entityId: hold.id }))?.status === 'failed', 15000);
  }, 20000);
});

describe('event wiring', () => {
  it('placing a hold schedules its expiry and emails the member; freeing a copy promotes the waitlist', async () => {
    registerEventHandlers();
    workers = [startWorkers()];
    const book = await newBook(1);
    const holder = await funded();
    const waiter = await funded();

    const hold = (await holder.agent.post(`/books/${book.id}/holds`).expect(201)).body;
    await until(async () => (await getQueues().inventory.getJob(`hold-expiry-${hold.id}`)) !== undefined);
    expect(await getQueues().inventory.getJobState(`hold-expiry-${hold.id}`)).toBe('delayed');
    await until(async () => mailsTo(holder.email).length === 1);

    await waiter.agent.post(`/books/${book.id}/waitlist`).expect(201);
    await holder.agent.post(`/loans/${hold.id}/cancel`).expect(200);
    await until(async () => (await Loan.countDocuments({ memberId: waiter.id, bookId: book.id, status: 'held' })) === 1);
    expect(await WaitlistEntry.countDocuments({ bookId: book.id })).toBe(0);
    await until(async () => mailsTo(waiter.email).length === 1); // promoted member gets "hold ready"
  });
});

describe('daily sweep', () => {
  it('expires old holds, sends reminders once, and repairs unsent notifications', async () => {
    workers = [startWorkers()];
    const book = await newBook(3);
    const a = await funded();
    const b = await funded();
    const c = await funded();
    const old = (await a.agent.post(`/books/${book.id}/holds`).expect(201)).body;
    const soon = (await b.agent.post(`/books/${book.id}/holds`).expect(201)).body;
    const late = (await c.agent.post(`/books/${book.id}/holds`).expect(201)).body;

    const now = new Date();
    const day = 24 * 3600 * 1000;
    await Loan.updateOne({ _id: old.id }, { holdExpiresAt: new Date(now.getTime() - 1000) });
    await Loan.updateOne({ _id: soon.id }, { status: 'active', dueAt: new Date(now.getTime() + 2 * day) });
    await Loan.updateOne({ _id: late.id }, { status: 'active', dueAt: new Date(now.getTime() - 8 * day) });

    await runDailySweep(now);
    await runDailySweep(now);

    expect((await Loan.findById(old.id))!.status).toBe('expired');
    await until(async () => (await Notification.countDocuments({ status: 'sent', entityId: { $in: [soon.id, late.id] } })) === 2);
    expect(await Notification.countDocuments({ type: 'due_soon', entityId: soon.id })).toBe(1);
    expect(await Notification.countDocuments({ type: 'overdue', entityId: late.id })).toBe(1);
    expect(mailsTo(b.email).filter(([m]) => m.subject.startsWith('Due in 2 days'))).toHaveLength(1);
    expect(mailsTo(c.email).filter(([m]) => m.subject.startsWith('Overdue'))).toHaveLength(1);
  });
});
