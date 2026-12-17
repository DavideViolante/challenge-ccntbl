import { DateTime } from 'luxon';
import { logger } from '../shared/logger';
import { LIBRARY_ZONE, lateDays } from '../modules/inventory/domain/lateFees';
import { Loan } from '../modules/inventory/repositories/loan.model';
import { WaitlistEntry } from '../modules/inventory/repositories/waitlist.model';
import { expireHold, sweepLateFees } from '../modules/inventory/services/inventory.service';
import { Notification, type NotificationType } from '../modules/notifications/repositories/notification.model';
import { createNotification } from '../modules/notifications/services/notification.service';
import { enqueueEmail, enqueuePromoteWaitlist } from './queues';

export async function notifyOnce(type: NotificationType, loanId: string) {
  const id = await createNotification(type, loanId);
  if (id) await enqueueEmail(id);
  return Boolean(id);
}

const daysUntilDue = (dueAt: Date, now: Date) => {
  const startOf = (d: Date) => DateTime.fromJSDate(d, { zone: LIBRARY_ZONE }).startOf('day');
  return Math.round(startOf(dueAt).diff(startOf(now), 'days').days);
};

/**
 * Daily job, and the safety net for everything event-driven: it re-derives what should have
 * happened from the database, so a lost event only delays the effect. Every step is idempotent.
 */
export async function runDailySweep(now = new Date()) {
  const expiring = await Loan.find({ status: 'held', holdExpiresAt: { $lte: now } }, { _id: 1 }).limit(1000).lean();
  for (const { _id } of expiring) await expireHold(_id.toString(), now);

  const lateFees = await sweepLateFees(now);

  let reminders = 0;
  const soon = await Loan.find({ status: 'active', dueAt: { $gte: now, $lt: new Date(now.getTime() + 4 * 24 * 3600 * 1000) } }).lean();
  for (const loan of soon) {
    if (daysUntilDue(loan.dueAt!, now) <= 2 && (await notifyOnce('due_soon', loan._id.toString()))) reminders++;
  }
  const overdue = await Loan.find({ status: 'active', dueAt: { $lt: new Date(now.getTime() - 6 * 24 * 3600 * 1000) } }).lean();
  for (const loan of overdue) {
    if (lateDays(loan.dueAt!, now) >= 7 && (await notifyOnce('overdue', loan._id.toString()))) reminders++;
  }

  // Missed "hold ready" emails (the notification is unique per hold, so this cannot duplicate).
  const held = await Loan.find({ status: 'held' }, { _id: 1 }).limit(1000).lean();
  for (const { _id } of held) if (await notifyOnce('hold_ready', _id.toString())) reminders++;

  // Emails recorded but never enqueued (crash between the two steps). The job id dedupes re-adds.
  const stuck = await Notification.find({ status: 'pending', createdAt: { $lt: new Date(now.getTime() - 10 * 60 * 1000) } }, { _id: 1 }).limit(1000).lean();
  for (const { _id } of stuck) await enqueueEmail(_id.toString());

  const waitingBooks = await WaitlistEntry.distinct('bookId');
  for (const bookId of waitingBooks.slice(0, 1000)) await enqueuePromoteWaitlist(bookId.toString());

  logger.info({ expired: expiring.length, lateFees, reminders }, 'daily sweep done');
}
