import { Types } from 'mongoose';
import { sendMail } from '../../../shared/mailer';
import { User } from '../../auth/repositories/user.model';
import { Loan } from '../../inventory/repositories/loan.model';
import { isDuplicateKey } from '../../wallet/services/wallet.service';
import { render } from '../domain/templates';
import { Notification, type NotificationType } from '../repositories/notification.model';

/**
 * Records that `type` must be emailed for this loan. Returns the notification id only when it was
 * created by this call, so only one caller (instance, retry, sweep) ever enqueues the email.
 */
export async function createNotification(type: NotificationType, loanId: string): Promise<string | undefined> {
  const loan = await Loan.findById(loanId).lean();
  if (!loan) return undefined;
  const user = await User.findById(loan.memberId, { email: 1, status: 1 }).lean();
  if (!user || user.status !== 'active') return undefined;
  const mail = render(type, { bookTitle: loan.bookTitle, holdExpiresAt: loan.holdExpiresAt, dueAt: loan.dueAt });
  try {
    const created = await Notification.create({ type, entityId: loanId, memberId: loan.memberId, to: user.email, ...mail });
    return created.id;
  } catch (err) {
    if (isDuplicateKey(err)) return undefined;
    throw err;
  }
}

/** Sends one pending notification. A failure throws so the queue retries it. */
export async function deliverNotification(notificationId: string): Promise<'sent' | 'skipped'> {
  const n = await Notification.findOneAndUpdate(
    { _id: new Types.ObjectId(notificationId), status: { $ne: 'sent' } },
    { $inc: { attempts: 1 } },
    { new: true },
  ).lean();
  if (!n) return 'skipped';
  try {
    await sendMail({ to: n.to, subject: n.subject, text: n.text });
  } catch (err) {
    await Notification.updateOne({ _id: n._id }, { lastError: (err as Error).message });
    throw err;
  }
  await Notification.updateOne({ _id: n._id }, { status: 'sent', sentAt: new Date() });
  return 'sent';
}

export const markFailed = (notificationId: string) =>
  Notification.updateOne({ _id: new Types.ObjectId(notificationId), status: 'pending' }, { status: 'failed' });
