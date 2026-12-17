import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { vi } from 'vitest';
import { App } from '../App';
import type { Book, Loan, User } from '../api/types';

export type Handler = (req: { url: URL; method: string; body: any; signal?: AbortSignal | null }) => unknown | Promise<unknown>;

/** Routes `fetch('/api/...')` to handlers keyed by "METHOD /path". A thrown {status, code, message} becomes an API error. */
export function mockApi(handlers: Record<string, Handler>) {
  const calls: { key: string; url: URL; body: any }[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method ?? 'GET';
    const key = `${method} ${url.pathname.replace(/^\/api/, '')}`;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ key, url, body });
    const handler = handlers[key];
    if (!handler) return new Response(JSON.stringify({ error: { code: 'not_mocked', message: key } }), { status: 500 });
    try {
      const result = await handler({ url, method, body, signal: init?.signal });
      return result === undefined ? new Response(null, { status: 204 }) : new Response(JSON.stringify(result), { status: method === 'POST' ? 201 : 200 });
    } catch (e) {
      const err = e as { status: number; code: string; message: string; details?: unknown };
      return new Response(JSON.stringify({ error: { code: err.code, message: err.message, details: err.details } }), { status: err.status });
    }
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, count: (key: string) => calls.filter((c) => c.key === key).length };
}

export const apiError = (status: number, code: string, message: string) => ({ status, code, message });

export function renderApp(route = '/') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[route]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

export const member = (over: Partial<User> = {}): User => ({ id: 'm1', email: 'ann@example.com', name: null, role: 'member', balanceCents: 5000, ...over });
export const librarian = (): User => ({ id: 'l1', email: 'librarian@library.local', name: null, role: 'librarian', balanceCents: 0 });

export const book = (over: Partial<Book> = {}): Book => ({
  id: 'b1', isbn: '9780000000001', title: 'Dune', author: 'Frank Herbert', year: 1965, publisher: 'Chilton', priceCents: 2000, totalCopies: 2, availableCopies: 1, ...over,
});

export const loan = (over: Partial<Loan> = {}): Loan => ({
  id: 'x1', memberId: 'm1', bookId: 'b1', bookTitle: 'Dune', bookPriceCents: 2000, status: 'active',
  heldAt: '2025-01-01T10:00:00Z', holdExpiresAt: '2025-01-03T10:00:00Z', pickedUpAt: '2025-01-02T10:00:00Z', dueAt: '2025-01-23T10:00:00Z',
  lateFeeChargedCents: 0, lateDays: 0, lateFeeCents: 0, ...over,
});

export const page = <T,>(items: T[]) => ({ items, nextCursor: null });
