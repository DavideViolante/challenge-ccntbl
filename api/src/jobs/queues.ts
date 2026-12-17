import { Queue, type ConnectionOptions, type JobsOptions } from 'bullmq';
import IORedis from 'ioredis';
import { config } from '../config';
import { HOLD_DURATION_MS } from '../modules/inventory/domain/rules';

export const EMAIL_QUEUE = 'email';
export const INVENTORY_QUEUE = 'inventory';

export const EMAIL_ATTEMPTS = 5;

export const newConnection = () => new IORedis(config.REDIS_URL, { maxRetriesPerRequest: null });
export const asOptions = (c: IORedis) => c as unknown as ConnectionOptions;

let queues: { email: Queue; inventory: Queue; connection: IORedis } | undefined;

export function getQueues() {
  if (!queues) {
    const connection = new IORedis(config.REDIS_URL, { maxRetriesPerRequest: null });
    const opts = { connection: connection as unknown as ConnectionOptions, prefix: config.QUEUE_PREFIX };
    queues = { connection, email: new Queue(EMAIL_QUEUE, opts), inventory: new Queue(INVENTORY_QUEUE, opts) };
  }
  return queues;
}

export async function closeQueues() {
  if (!queues) return;
  const q = queues;
  queues = undefined;
  await Promise.all([q.email.close(), q.inventory.close()]);
  q.connection.disconnect();
}

const cleanup: JobsOptions = { removeOnComplete: { age: 24 * 3600 }, removeOnFail: { age: 7 * 24 * 3600 } };

/** Deterministic job id: enqueueing the same email twice is a no-op while the job is retained. */
export const enqueueEmail = (notificationId: string) =>
  getQueues().email.add(
    'send',
    { notificationId },
    { ...cleanup, jobId: `email-${notificationId}`, attempts: EMAIL_ATTEMPTS, backoff: { type: 'exponential', delay: config.EMAIL_RETRY_DELAY_MS } },
  );

export const enqueueHoldExpiry = (loanId: string, delayMs = HOLD_DURATION_MS) =>
  getQueues().inventory.add('hold-expiry', { loanId }, { ...cleanup, jobId: `hold-expiry-${loanId}`, delay: delayMs, attempts: 3, backoff: { type: 'exponential', delay: 2000 } });

// Promotion is idempotent, so no deduplication: every freed copy gets a fresh run.
export const enqueuePromoteWaitlist = (bookId: string) =>
  getQueues().inventory.add('promote-waitlist', { bookId }, { ...cleanup, attempts: 3, backoff: { type: 'exponential', delay: 2000 } });

export const enqueueClearWaitlists = (memberId: string) =>
  getQueues().inventory.add('clear-waitlists', { memberId }, { ...cleanup, attempts: 3 });

export const DAILY_SWEEP_ID = 'daily-sweep';
export const scheduleDailySweep = () =>
  getQueues().inventory.upsertJobScheduler(DAILY_SWEEP_ID, { pattern: '0 2 * * *', tz: 'Europe/Brussels' }, { name: 'daily-sweep', opts: cleanup });
