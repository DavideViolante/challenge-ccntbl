import { randomUUID } from 'node:crypto';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { MongoClient, ObjectId } from 'mongodb';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';

export const BASE_URL = process.env.WEB_URL ?? 'http://127.0.0.1:5173';
const MAILPIT_URL = process.env.MAILPIT_URL ?? 'http://127.0.0.1:8025';
// The e2e overlay points the stack at library_e2e; the default database `library` holds the development data.
export const MONGO_URL = process.env.MONGO_URL ?? 'mongodb://127.0.0.1:27017/library_e2e?directConnection=true';
const REDIS_URL = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';

export const PASSWORD = 'password123';
export const LIBRARIAN = { email: 'librarian@library.local', password: 'librarian123' };

/** Short unique token: a single word, so it works as a search term and as an email local part. */
export const uid = () => randomUUID().replace(/-/g, '').slice(0, 10);

export interface Session {
  context: BrowserContext;
  page: Page;
  email: string;
  id: string;
}

/** Calls the API through the web server (same origin as the UI); the cookies end up in the browser context. */
async function apiCall(context: BrowserContext, method: 'post' | 'get', path: string, data?: unknown) {
  const res = await context.request[method](`${BASE_URL}/api${path}`, data === undefined ? {} : { data });
  expect(res.ok(), `${method.toUpperCase()} ${path} -> ${res.status()} ${await res.text()}`).toBeTruthy();
  return res.json();
}

/** A new member, signed up through the API so only the test's subject goes through the UI. */
export async function newMember(browser: Browser, { balanceCents = 0 } = {}): Promise<Session> {
  const context = await browser.newContext({ baseURL: BASE_URL });
  const email = `member-${uid()}@e2e.test`;
  const { user } = await apiCall(context, 'post', '/auth/signup', { email, password: PASSWORD });
  if (balanceCents) await topUp(context, balanceCents);
  return { context, page: await context.newPage(), email, id: user.id };
}

export async function newLibrarian(browser: Browser): Promise<Session> {
  const context = await browser.newContext({ baseURL: BASE_URL });
  const { user } = await apiCall(context, 'post', '/auth/login', LIBRARIAN);
  return { context, page: await context.newPage(), email: LIBRARIAN.email, id: user.id };
}

export const topUp = (context: BrowserContext, amountCents: number) =>
  apiCall(context, 'post', '/wallet/top-ups', { paymentId: randomUUID(), amountCents });

export interface BookFixture {
  id: string;
  title: string;
  author: string;
}

/** Creates a book with a unique title/author, so tests never collide with each other or with the seed data. */
export async function createBook(librarian: Session, { totalCopies = 2, priceCents = 2000, year = 2001 } = {}): Promise<BookFixture> {
  const token = uid();
  const title = `Zzbook ${token}`;
  const author = `Zzauthor ${token}`;
  const { book } = await apiCall(librarian.context, 'post', '/books', {
    isbn: `E2E-${token}`,
    title,
    author,
    year,
    publisher: 'E2E Press',
    priceCents,
    totalCopies,
  });
  return { id: book.id, title, author };
}

export const placeHold = (member: Session, bookId: string): Promise<{ id: string }> => apiCall(member.context, 'post', `/books/${bookId}/holds`);
export const joinWaitlist = (member: Session, bookId: string) => apiCall(member.context, 'post', `/books/${bookId}/waitlist`);
export const pickup = (librarian: Session, loanId: string) => apiCall(librarian.context, 'post', `/librarian/loans/${loanId}/pickup`);
export const walletBalance = async (member: Session): Promise<number> => (await apiCall(member.context, 'get', '/wallet')).balanceCents;

export async function login(page: Page, email: string, password = PASSWORD) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Log in' }).click();
}

// ---- Time travel: the app measures time in days/hours, so tests move the data instead of waiting ----

const DAY_MS = 24 * 3600 * 1000;

async function updateLoan(loanId: string, set: Record<string, Date>) {
  const client = await MongoClient.connect(MONGO_URL);
  try {
    await client.db().collection('loans').updateOne({ _id: new ObjectId(loanId) }, { $set: set });
  } finally {
    await client.close();
  }
}

/** Makes an active loan `daysOverdue` days past its due date. */
export const makeOverdue = (loanId: string, daysOverdue: number) => updateLoan(loanId, { dueAt: new Date(Date.now() - daysOverdue * DAY_MS) });

/** Makes a hold's 48 hours run out without waiting for them. */
export const expireHoldWindow = (loanId: string) => updateLoan(loanId, { holdExpiresAt: new Date(Date.now() - 1000) });

/** Runs the daily sweep now instead of at 02:00, and waits until the worker has finished it. */
export async function runDailySweep() {
  const connection = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
  const queue = new Queue('inventory', { connection, prefix: process.env.QUEUE_PREFIX ?? 'library' });
  try {
    const job = await queue.add('daily-sweep', {});
    await expect.poll(async () => (await queue.getJob(job.id!))?.finishedOn ?? 0, { timeout: 20_000 }).toBeGreaterThan(0);
  } finally {
    await queue.close();
    connection.disconnect();
  }
}

// ---- Mailpit ----

interface MailSummary {
  ID: string;
  Subject: string;
}

export async function waitForEmail(to: string, subjectPart?: RegExp): Promise<{ subject: string; text: string }> {
  let found: MailSummary | undefined;
  await expect
    .poll(
      async () => {
        const res = await fetch(`${MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`);
        const { messages } = (await res.json()) as { messages: MailSummary[] };
        found = messages.find((m) => !subjectPart || subjectPart.test(m.Subject));
        return Boolean(found);
      },
      { timeout: 20_000, message: `an email to ${to}` },
    )
    .toBe(true);
  const msg = (await (await fetch(`${MAILPIT_URL}/api/v1/message/${found!.ID}`)).json()) as { Text: string };
  return { subject: found!.Subject, text: msg.Text };
}
