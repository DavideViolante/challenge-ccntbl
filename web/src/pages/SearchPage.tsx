import { useState } from 'react';
import { Link } from 'react-router';
import { useBookSearch, useYearRange, type SearchFilters } from '../api/hooks';
import { Badge, Button, Card, ErrorMessage, Field, SelectField } from '../components/ui';
import { useDebouncedValue } from '../lib/useDebouncedValue';

const PRE_MODERN_YEAR = 1900;

export function SearchPage() {
  const [filters, setFilters] = useState<SearchFilters>({ title: '', author: '', yearFrom: '', yearTo: '' });
  const debounced = useDebouncedValue(filters, 300);
  const search = useBookSearch(debounced);
  const set = (key: keyof SearchFilters) => (e: React.ChangeEvent<HTMLInputElement>) => setFilters((f) => ({ ...f, [key]: e.target.value }));
  const { data: range } = useYearRange();
  // Individual years from 1900; everything older is one "Before 1900" choice (a "to" value only: "from" already has "Any").
  const hasRange = range?.min != null && range.max != null;
  const firstYear = hasRange ? Math.max(range.min!, PRE_MODERN_YEAR) : 0;
  const years = hasRange ? Array.from({ length: Math.max(0, range.max! - firstYear + 1) }, (_, i) => range.max! - i) : [];
  const hasOlder = hasRange && range.min! < PRE_MODERN_YEAR;
  const setYear = (key: 'yearFrom' | 'yearTo') => (e: React.ChangeEvent<HTMLSelectElement>) => setFilters((f) => ({ ...f, [key]: e.target.value }));
  const books = search.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <div className="space-y-4">
      <Card>
        <form role="search" className="grid gap-3 sm:grid-cols-4" onSubmit={(e) => e.preventDefault()}>
          <Field label="Title" value={filters.title} onChange={set('title')} placeholder="e.g. pride prej" />
          <Field label="Author" value={filters.author} onChange={set('author')} placeholder="e.g. austen" />
          <SelectField label="Year from" value={filters.yearFrom} onChange={setYear('yearFrom')}>
            <option value="">Any</option>
            {years.map((y) => <option key={y} value={y} disabled={Boolean(filters.yearTo) && y > Number(filters.yearTo)}>{y}</option>)}
          </SelectField>
          <SelectField label="Year to" value={filters.yearTo} onChange={setYear('yearTo')}>
            <option value="">Any</option>
            {years.map((y) => <option key={y} value={y} disabled={Boolean(filters.yearFrom) && y < Number(filters.yearFrom)}>{y}</option>)}
            {hasOlder && <option value={PRE_MODERN_YEAR - 1} disabled={Boolean(filters.yearFrom) && PRE_MODERN_YEAR - 1 < Number(filters.yearFrom)}>Before {PRE_MODERN_YEAR}</option>}
          </SelectField>
        </form>
      </Card>
      <ErrorMessage error={search.error} />
      <ul className="space-y-2" aria-busy={search.isFetching}>
        {books.map((b) => (
          <li key={b.id}>
            <Card className="flex items-center justify-between gap-3 transition-shadow hover:shadow-md">
              <div>
                <Link to={`/books/${b.id}`} className="font-medium text-indigo-700 hover:underline">{b.title}</Link>
                <p className="text-sm text-stone-600">{b.author} · {b.year}</p>
              </div>
              <Badge tone={b.availableCopies > 0 ? 'good' : 'warn'}>
                {b.availableCopies > 0 ? `${b.availableCopies} available` : 'All copies out'}
              </Badge>
            </Card>
          </li>
        ))}
      </ul>
      {search.isSuccess && books.length === 0 && <p className="text-stone-500">No books found.</p>}
      {search.hasNextPage && (
        <Button variant="secondary" disabled={search.isFetchingNextPage} onClick={() => search.fetchNextPage()}>Load more</Button>
      )}
    </div>
  );
}
