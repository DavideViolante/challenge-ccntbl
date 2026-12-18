import { useParams } from 'react-router';
import { useBook, useCancelHold, useJoinWaitlist, useLeaveWaitlist, useMe, useMyLoans, usePlaceHold, useWaitlist } from '../api/hooks';
import { Badge, Button, Card, ErrorMessage } from '../components/ui';
import { formatCents, formatDate } from '../lib/format';

const MAX_ACTIVE = 3;
const HOLD_FEE_CENTS = 300;

export function BookPage() {
  const { id = '' } = useParams();
  const { data: me } = useMe();
  const book = useBook(id);
  const isMember = me?.role === 'member';
  const open = useMyLoans('open');
  const waitlist = useWaitlist();
  const hold = usePlaceHold(id);
  const join = useJoinWaitlist(id);
  const leave = useLeaveWaitlist(id);
  const cancel = useCancelHold();

  if (book.isPending) return <p>Loading…</p>;
  if (book.error || !book.data) return <ErrorMessage error={book.error ?? new Error('not found')} />;
  const b = book.data;

  const openLoans = open.data?.items ?? [];
  const mine = openLoans.find((l) => l.bookId === b.id);
  const position = waitlist.data?.items.find((w) => w.bookId === b.id)?.position;
  const atLimit = openLoans.length >= MAX_ACTIVE;
  const broke = (me?.balanceCents ?? 0) < HOLD_FEE_CENTS;

  let action: React.ReactNode = null;
  if (isMember) {
    if (mine) {
      action =
        mine.status === 'held' ? (
          <div className="flex items-center gap-3">
            <p role="status">You have a hold on this book. Collect it at the desk before {formatDate(mine.holdExpiresAt)}.</p>
            <Button variant="secondary" disabled={cancel.isPending} onClick={() => cancel.mutate(mine.id)}>Cancel hold (refund {formatCents(HOLD_FEE_CENTS)})</Button>
          </div>
        ) : (
          <p role="status">You are currently borrowing this book{mine.dueAt ? `, due ${formatDate(mine.dueAt)}` : ''}.</p>
        );
    } else if (position) {
      action = (
        <div className="flex items-center gap-3">
          <p role="status">You are #{position} on the waitlist.</p>
          <Button variant="secondary" onClick={() => leave.mutate()}>Leave waitlist</Button>
        </div>
      );
    } else if (atLimit) {
      action = <p role="status">You reached the limit of {MAX_ACTIVE} books (holds and loans).</p>;
    } else if (b.availableCopies > 0) {
      action = (
        <div className="space-y-2">
          <Button onClick={() => hold.mutate()} disabled={hold.isPending || broke}>Place hold ({formatCents(HOLD_FEE_CENTS)})</Button>
          {broke && <p className="text-sm text-red-700">Your balance is too low to place a hold. Top up your wallet first.</p>}
        </div>
      );
    } else {
      action = <Button onClick={() => join.mutate()} disabled={join.isPending}>Join waitlist</Button>;
    }
  }

  return (
    <Card className="space-y-3">
      <h1 className="text-2xl font-bold tracking-tight">{b.title}</h1>
      <p className="text-stone-600">{b.author} · {b.year}{b.publisher ? ` · ${b.publisher}` : ''}</p>
      <p className="text-sm text-stone-500">ISBN {b.isbn}</p>
      <Badge tone={b.availableCopies > 0 ? 'good' : 'warn'}>{b.availableCopies} of {b.totalCopies} copies available</Badge>
      <ErrorMessage error={hold.error ?? join.error ?? leave.error ?? cancel.error} />
      {action}
      {isMember && <p className="text-xs text-stone-500">A hold keeps a copy for you for 48 hours and costs {formatCents(HOLD_FEE_CENTS)}, refunded if you cancel before it expires.</p>}
    </Card>
  );
}
