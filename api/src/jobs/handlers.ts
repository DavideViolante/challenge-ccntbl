import { eventBus } from '../shared/events';
import { logger } from '../shared/logger';
import type { MemberDeletedEvent } from '../modules/auth/services/auth.service';
import type { CopiesChangedEvent } from '../modules/catalogue/services/catalogue.service';
import type { HoldExpiredEvent, HoldPlacedEvent } from '../modules/inventory/domain/events';
import { notifyOnce } from './dailySweep';
import { enqueueClearWaitlists, enqueueHoldExpiry, enqueuePromoteWaitlist } from './queues';

/**
 * Wires domain events to the job queue. Handlers never do the work themselves: they only enqueue
 * idempotent jobs. If an enqueue is lost (crash after commit), the daily sweep repairs it.
 */
export function registerEventHandlers() {
  eventBus.subscribe<HoldPlacedEvent>('hold.placed', async (e) => {
    await enqueueHoldExpiry(e.loanId);
    await notifyOnce('hold_ready', e.loanId);
  });
  eventBus.subscribe<HoldExpiredEvent>('hold.expired', async (e) => {
    await notifyOnce('hold_expired', e.loanId);
  });
  eventBus.subscribe<CopiesChangedEvent>('book.copies_increased', async (e) => {
    await enqueuePromoteWaitlist(e.bookId);
  });
  eventBus.subscribe<MemberDeletedEvent>('member.deleted', async (e) => {
    await enqueueClearWaitlists(e.memberId);
  });
  logger.info('event handlers registered');
}
