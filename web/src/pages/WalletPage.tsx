import { useState, type FormEvent } from 'react';
import { useTopUp, useTransactions, useWallet } from '../api/hooks';
import { Button, Card, ErrorMessage, Field } from '../components/ui';
import { formatCents, formatDate } from '../lib/format';

const labels = { topup: 'Top-up', hold_charge: 'Hold fee', hold_refund: 'Hold refund', late_fee: 'Late fee' } as const;

export function WalletPage() {
  const wallet = useWallet();
  const transactions = useTransactions();
  const topUp = useTopUp();
  // One payment id per attempt: retrying a failed request cannot credit twice.
  const [paymentId, setPaymentId] = useState(() => crypto.randomUUID());
  const [amount, setAmount] = useState('10');
  const [error, setError] = useState<string>();

  const balance = wallet.data?.balanceCents;
  const entries = transactions.data?.pages.flatMap((p) => p.items) ?? [];

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const euros = Number(amount);
    if (!Number.isFinite(euros) || euros < 1 || euros > 500) return setError('Enter an amount between €1 and €500');
    setError(undefined);
    topUp.mutate({ paymentId, amountCents: Math.round(euros * 100) }, { onSuccess: () => setPaymentId(crypto.randomUUID()) });
  };

  return (
    <div className="space-y-6">
      <Card>
        <h1 className="text-2xl font-bold tracking-tight">Wallet</h1>
        <p className="mt-2 text-3xl font-semibold" aria-label="Wallet balance">{balance === undefined ? '…' : formatCents(balance)}</p>
        {balance !== undefined && balance < 0 && (
          <p role="alert" className="mt-2 text-red-700">Your balance is negative because of late fees. Holds are blocked until you top up.</p>
        )}
      </Card>
      <Card>
        <form onSubmit={submit} className="flex flex-wrap items-end gap-3" noValidate>
          <div className="w-40"><Field label="Top-up amount (€)" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} error={error} /></div>
          <Button type="submit" disabled={topUp.isPending}>Top up</Button>
        </form>
        <p className="mt-2 text-xs text-stone-500">Mock payment: no real money is charged.</p>
        <ErrorMessage error={topUp.error} />
      </Card>
      <section>
        <h2 className="mb-2 text-lg font-semibold">Transactions</h2>
        <ul className="divide-y divide-stone-200 rounded-lg border border-stone-200 bg-white">
          {entries.map((t) => (
            <li key={t.id} className="flex items-center justify-between px-4 py-2 text-sm">
              <span>{labels[t.type]} <span className="text-stone-500">· {formatDate(t.createdAt)}</span></span>
              <span className={t.amountCents < 0 ? 'text-red-700' : 'text-green-700'}>{formatCents(t.amountCents)}</span>
            </li>
          ))}
          {transactions.isSuccess && entries.length === 0 && <li className="px-4 py-2 text-sm text-stone-500">No transactions yet.</li>}
        </ul>
        {transactions.hasNextPage && <Button className="mt-2" variant="secondary" onClick={() => transactions.fetchNextPage()}>Load more</Button>}
      </section>
    </div>
  );
}
