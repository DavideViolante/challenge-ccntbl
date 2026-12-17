import { Worker, type Job } from 'bullmq';
import { config } from '../config';
import { logger } from '../shared/logger';
import { clearWaitlistsFor, expireHold, promoteWaitlist } from '../modules/inventory/services/inventory.service';
import { deliverNotification, markFailed } from '../modules/notifications/services/notification.service';
import { runDailySweep } from './dailySweep';
import { EMAIL_ATTEMPTS, EMAIL_QUEUE, INVENTORY_QUEUE, asOptions, newConnection } from './queues';

export async function processInventoryJob(job: Job) {
  switch (job.name) {
    case 'hold-expiry':
      return expireHold(job.data.loanId); // re-checks state: no-op if collected or cancelled
    case 'promote-waitlist':
      return promoteWaitlist(job.data.bookId);
    case 'clear-waitlists':
      return clearWaitlistsFor(job.data.memberId);
    case 'daily-sweep':
      return runDailySweep();
    default:
      throw new Error(`Unknown job ${job.name}`);
  }
}

export function startWorkers() {
  const common = { prefix: config.QUEUE_PREFIX };
  const emailConnection = newConnection();
  const inventoryConnection = newConnection();
  const email = new Worker(EMAIL_QUEUE, (job) => deliverNotification(job.data.notificationId), {
    ...common,
    connection: asOptions(emailConnection),
    concurrency: 5,
  });
  const inventory = new Worker(INVENTORY_QUEUE, processInventoryJob, { ...common, connection: asOptions(inventoryConnection), concurrency: 5 });

  email.on('failed', async (job, err) => {
    logger.warn({ err, jobId: job?.id, attempt: job?.attemptsMade }, 'email job failed');
    if (job && job.attemptsMade >= EMAIL_ATTEMPTS) await markFailed(job.data.notificationId);
  });
  inventory.on('failed', (job, err) => logger.error({ err, job: job?.name }, 'inventory job failed'));

  return {
    close: async () => {
      await Promise.all([email.close(), inventory.close()]);
      emailConnection.disconnect();
      inventoryConnection.disconnect();
    },
  };
}
