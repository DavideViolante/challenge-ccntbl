import type { DomainEvent } from '../../../shared/events';

interface LoanEvent extends DomainEvent {
  loanId: string;
  memberId: string;
  bookId: string;
}

export interface HoldPlacedEvent extends LoanEvent {
  type: 'hold.placed';
  source: 'member' | 'waitlist';
}
export interface HoldCancelledEvent extends LoanEvent {
  type: 'hold.cancelled';
}
export interface HoldExpiredEvent extends LoanEvent {
  type: 'hold.expired';
}
export interface LoanStartedEvent extends LoanEvent {
  type: 'loan.started';
}
export interface LoanReturnedEvent extends LoanEvent {
  type: 'loan.returned';
}
export interface LoanBoughtOutEvent extends LoanEvent {
  type: 'loan.bought_out';
}
