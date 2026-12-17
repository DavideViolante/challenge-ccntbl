import { DateTime } from 'luxon';
import { LIBRARY_ZONE } from '../../inventory/domain/lateFees';
import type { NotificationType } from '../repositories/notification.model';

const fmt = (d: Date) => DateTime.fromJSDate(d, { zone: LIBRARY_ZONE }).setLocale('en-GB').toFormat('ccc d LLL yyyy, HH:mm');

export interface TemplateInput {
  bookTitle: string;
  holdExpiresAt?: Date;
  dueAt?: Date;
}

export function render(type: NotificationType, i: TemplateInput): { subject: string; text: string } {
  switch (type) {
    case 'hold_ready':
      return {
        subject: `Your hold is ready: ${i.bookTitle}`,
        text: `"${i.bookTitle}" is waiting for you at the desk. Collect it before ${fmt(i.holdExpiresAt!)} (Brussels time) or the hold expires without refund.`,
      };
    case 'hold_expired':
      return {
        subject: `Your hold expired: ${i.bookTitle}`,
        text: `You did not collect "${i.bookTitle}" in time, so the hold has expired and the €3 fee is not refunded.`,
      };
    case 'due_soon':
      return {
        subject: `Due in 2 days: ${i.bookTitle}`,
        text: `"${i.bookTitle}" is due on ${fmt(i.dueAt!)}. From the next day a late fee of €0.20 per day applies.`,
      };
    case 'overdue':
      return {
        subject: `Overdue: ${i.bookTitle}`,
        text: `"${i.bookTitle}" is a week overdue (due ${fmt(i.dueAt!)}). Late fees of €0.20 per day keep building until the book's price is reached.`,
      };
  }
}
