import { Link } from 'react-router';
import type { Loan } from '../api/types';
import { useCancelHold, useMyLoans, useWaitlist } from '../api/hooks';
import { Badge, Button, Card, ErrorMessage } from '../components/ui';
import { formatCents, formatDate } from '../lib/format';

export function LoanStatusBadge({ loan }: { loan: Loan }) {
  const labels: Record<Loan['status'], [string, 'neutral' | 'good' | 'warn' | 'bad']> = {
    held: ['Hold ready for pickup', 'warn'],
    active: [loan.lateDays > 0 ? 'Overdue' : 'On loan', loan.lateDays > 0 ? 'bad' : 'good'],
    returned: ['Returned', 'neutral'],
    bought: ['Bought out', 'bad'],
    cancelled: ['Cancelled', 'neutral'],
    expired: ['Expired', 'neutral'],
  };
  const [label, tone] = labels[loan.status];
  return <Badge tone={tone}>{label}</Badge>;
}

function LoanCard({ loan }: { loan: Loan }) {
  const cancel = useCancelHold();
  return (
    <Card className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <Link to={`/books/${loan.bookId}`} className="font-medium underline">{loan.bookTitle}</Link>
        <LoanStatusBadge loan={loan} />
      </div>
      {loan.status === 'held' && (
        <div className="flex items-center justify-between text-sm">
          <span>Collect before {formatDate(loan.holdExpiresAt)}</span>
          <Button variant="secondary" disabled={cancel.isPending} onClick={() => cancel.mutate(loan.id)}>Cancel hold (refund €3.00)</Button>
        </div>
      )}
      {(loan.status === 'active' || loan.status === 'bought' || loan.status === 'returned') && loan.dueAt && (
        <p className="text-sm">Due {formatDate(loan.dueAt)}</p>
      )}
      {loan.lateFeeCents > 0 && (
        <p className="text-sm text-red-700">
          Late fee: {formatCents(loan.lateFeeCents)} ({loan.lateDays} {loan.lateDays === 1 ? 'day' : 'days'} late)
          {loan.status === 'active' && ` — the book is yours to keep once fees reach ${formatCents(loan.bookPriceCents)}`}
        </p>
      )}
      {loan.status === 'bought' && <p className="text-sm">Late fees reached the book price, so the loan was closed and the book is yours.</p>}
      <ErrorMessage error={cancel.error} />
    </Card>
  );
}

export function LoansPage() {
  const loans = useMyLoans();
  const waitlist = useWaitlist();
  const items = loans.data?.items ?? [];
  const current = items.filter((l) => l.status === 'held' || l.status === 'active');
  const history = items.filter((l) => l.status !== 'held' && l.status !== 'active');

  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <h1 className="text-2xl font-bold tracking-tight">My loans</h1>
        <ErrorMessage error={loans.error} />
        {loans.isSuccess && current.length === 0 && <p className="text-stone-500">No current holds or loans.</p>}
        {current.map((l) => <LoanCard key={l.id} loan={l} />)}
      </section>
      {(waitlist.data?.items.length ?? 0) > 0 && (
        <section className="space-y-2">
          <h2 className="text-lg font-semibold">Waitlists</h2>
          {waitlist.data!.items.map((w) => (
            <Card key={w.bookId}><Link to={`/books/${w.bookId}`} className="underline">{w.title}</Link> — position #{w.position}</Card>
          ))}
        </section>
      )}
      <section className="space-y-2">
        <h2 className="text-lg font-semibold">History</h2>
        {history.length === 0 && loans.isSuccess && <p className="text-stone-500">Nothing yet.</p>}
        {history.map((l) => <LoanCard key={l.id} loan={l} />)}
      </section>
    </div>
  );
}
