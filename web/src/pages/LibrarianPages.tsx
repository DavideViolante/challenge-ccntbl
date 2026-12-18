import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api } from '../api/client';
import { useBookSearch, useDeskAction, useLibrarianLoans } from '../api/hooks';
import type { Book } from '../api/types';
import { Badge, Button, Card, ErrorMessage, Field } from '../components/ui';
import { formatCents, formatDate } from '../lib/format';
import { useDebouncedValue } from '../lib/useDebouncedValue';
import { LoanStatusBadge } from './LoansPage';

export function DeskPage() {
  const [email, setEmail] = useState('');
  const [status, setStatus] = useState('held');
  const filters = useDebouncedValue({ memberEmail: email.trim().toLowerCase(), status }, 300);
  const loans = useLibrarianLoans(filters);
  const pickup = useDeskAction('pickup');
  const ret = useDeskAction('return');

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold tracking-tight">Desk</h1>
      <Card className="flex flex-wrap items-end gap-3">
        <div className="w-72"><Field label="Member email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Leave empty for everyone" /></div>
        <label className="text-sm">
          <span className="mb-1 block font-medium">Status</span>
          <select className="rounded border border-stone-300 bg-white px-3 py-1.5" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="held">Holds to collect</option>
            <option value="active">On loan</option>
            <option value="">All history</option>
          </select>
        </label>
      </Card>
      <ErrorMessage error={loans.error ?? pickup.error ?? ret.error} />
      <ul className="space-y-2">
        {loans.data?.items.map((l) => (
          <li key={l.id}>
            <Card className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="font-medium">{l.bookTitle}</p>
                <p className="text-sm text-stone-600">
                  {l.memberEmail ?? `Member ${l.memberId.slice(-6)}`} · {l.status === 'held' ? `hold until ${formatDate(l.holdExpiresAt)}` : `due ${formatDate(l.dueAt)}`}
                  {l.lateFeeCents > 0 && ` · late fee ${formatCents(l.lateFeeCents)}`}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <LoanStatusBadge loan={l} />
                {l.status === 'held' && <Button onClick={() => pickup.mutate(l.id)} disabled={pickup.isPending}>Confirm pickup</Button>}
                {l.status === 'active' && <Button onClick={() => ret.mutate(l.id)} disabled={ret.isPending}>Record return</Button>}
              </div>
            </Card>
          </li>
        ))}
      </ul>
      {loans.isSuccess && loans.data.items.length === 0 && <p className="text-stone-500">Nothing to show.</p>}
    </div>
  );
}

interface BookForm { isbn: string; title: string; author: string; year: string; publisher: string; priceEuros: string; totalCopies: string }
const emptyForm: BookForm = { isbn: '', title: '', author: '', year: '', publisher: '', priceEuros: '20', totalCopies: '4' };

function BookEditor({ book, onDone }: { book?: Book; onDone: () => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState<BookForm>(
    book
      ? { isbn: book.isbn, title: book.title, author: book.author, year: String(book.year), publisher: book.publisher, priceEuros: String(book.priceCents / 100), totalCopies: String(book.totalCopies) }
      : emptyForm,
  );
  const save = useMutation({
    mutationFn: () => {
      const body = {
        isbn: form.isbn,
        title: form.title,
        author: form.author,
        year: Number(form.year),
        publisher: form.publisher,
        priceCents: Math.round(Number(form.priceEuros) * 100),
        totalCopies: Number(form.totalCopies),
      };
      return book ? api(`/books/${book.id}`, { method: 'PATCH', body }) : api('/books', { method: 'POST', body });
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['books'] });
      onDone();
    },
  });
  const set = (key: keyof BookForm) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  return (
    <Card>
      <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
        <Field label="ISBN" value={form.isbn} onChange={set('isbn')} required />
        <Field label="Title" value={form.title} onChange={set('title')} required />
        <Field label="Author" value={form.author} onChange={set('author')} required />
        <Field label="Year" inputMode="numeric" value={form.year} onChange={set('year')} required />
        <Field label="Publisher" value={form.publisher} onChange={set('publisher')} />
        <Field label="Retail price (€)" inputMode="decimal" value={form.priceEuros} onChange={set('priceEuros')} />
        <Field label="Copies" inputMode="numeric" value={form.totalCopies} onChange={set('totalCopies')} />
        <div className="flex items-end gap-2">
          <Button type="submit" disabled={save.isPending}>Save</Button>
          <Button type="button" variant="secondary" onClick={onDone}>Cancel</Button>
        </div>
      </form>
      <div className="mt-3"><ErrorMessage error={save.error} /></div>
    </Card>
  );
}

export function BooksAdminPage() {
  const [query, setQuery] = useState('');
  const [authorQuery, setAuthorQuery] = useState('');
  const [editing, setEditing] = useState<Book | 'new' | null>(null);
  const debounced = useDebouncedValue({ title: query, author: authorQuery }, 300);
  const search = useBookSearch({ ...debounced, yearFrom: '', yearTo: '' });
  const qc = useQueryClient();
  const remove = useMutation({
    mutationFn: (id: string) => api(`/books/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['books'] }),
  });
  const books = search.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold tracking-tight">References</h1>
        <Button onClick={() => setEditing('new')}>Add book</Button>
      </div>
      {editing && <BookEditor key={editing === 'new' ? 'new' : editing.id} book={editing === 'new' ? undefined : editing} onDone={() => setEditing(null)} />}
      <div className="grid max-w-xl gap-3 sm:grid-cols-2">
        <Field label="Search by title" value={query} onChange={(e) => setQuery(e.target.value)} />
        <Field label="Search by author" value={authorQuery} onChange={(e) => setAuthorQuery(e.target.value)} />
      </div>
      <ErrorMessage error={remove.error} />
      <ul className="space-y-2">
        {books.map((b) => (
          <li key={b.id}>
            <Card className="flex items-center justify-between gap-3">
              <div>
                <p className="font-medium">{b.title}</p>
                <p className="text-sm text-stone-600">{b.author} · {b.year} · {formatCents(b.priceCents)}</p>
              </div>
              <div className="flex items-center gap-2">
                <Badge>{b.availableCopies}/{b.totalCopies} available</Badge>
                <Button variant="secondary" onClick={() => setEditing(b)}>Edit</Button>
                <Button variant="danger" onClick={() => confirm(`Delete "${b.title}"?`) && remove.mutate(b.id)}>Delete</Button>
              </div>
            </Card>
          </li>
        ))}
      </ul>
      {search.hasNextPage && <Button variant="secondary" onClick={() => search.fetchNextPage()}>Load more</Button>}
    </div>
  );
}
