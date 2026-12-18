import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { apiError, book, loan, member, mockApi, page, renderApp, type Handler } from './utils';

const base = (over: Record<string, Handler> = {}) => ({
  'GET /auth/me': () => ({ user: member() }),
  'GET /books/b1': () => ({ book: book() }),
  'GET /loans': () => page([]),
  'GET /waitlist': () => ({ items: [] }),
  ...over,
});

describe('book page actions', () => {
  it('offers a hold when a copy is free', async () => {
    mockApi(base());
    renderApp('/books/b1');
    expect(await screen.findByRole('button', { name: /Place hold/ })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Join waitlist' })).not.toBeInTheDocument();
  });

  it('offers the waitlist when no copy is free, then shows the position', async () => {
    let joined = false;
    mockApi(
      base({
        'GET /books/b1': () => ({ book: book({ availableCopies: 0 }) }),
        'GET /waitlist': () => ({ items: joined ? [{ bookId: 'b1', title: 'Dune', joinedAt: '2025-01-01T00:00:00Z', position: 2 }] : [] }),
        'POST /books/b1/waitlist': () => { joined = true; return { bookId: 'b1', position: 2 }; },
      }),
    );
    renderApp('/books/b1');
    await userEvent.click(await screen.findByRole('button', { name: 'Join waitlist' }));
    expect(await screen.findByText(/#2 on the waitlist/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Leave waitlist' })).toBeInTheDocument();
  });

  it('has no hold button when the member already has the book', async () => {
    mockApi(base({ 'GET /loans': () => page([loan({ status: 'held' })]) }));
    renderApp('/books/b1');
    expect(await screen.findByText(/You have a hold on this book/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Place hold/ })).not.toBeInTheDocument();
  });

  it('lets the member cancel a hold from the book page', async () => {
    let cancelled = false;
    const api = mockApi(
      base({
        'GET /loans': () => page(cancelled ? [] : [loan({ id: 'l1', status: 'held' })]),
        'POST /loans/l1/cancel': () => { cancelled = true; return loan({ id: 'l1', status: 'cancelled' }); },
      }),
    );
    renderApp('/books/b1');
    await userEvent.click(await screen.findByRole('button', { name: /Cancel hold/ }));
    expect(await screen.findByRole('button', { name: /Place hold/ })).toBeInTheDocument();
    expect(api.count('POST /loans/l1/cancel')).toBe(1);
  });

  it('has no hold button at the 3-item limit', async () => {
    mockApi(base({ 'GET /loans': () => page([loan({ id: '1', bookId: 'a' }), loan({ id: '2', bookId: 'b' }), loan({ id: '3', bookId: 'c' })]) }));
    renderApp('/books/b1');
    expect(await screen.findByText(/limit of 3 books/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Place hold/ })).not.toBeInTheDocument();
  });

  it('disables the hold button when the balance cannot cover the fee', async () => {
    mockApi(base({ 'GET /auth/me': () => ({ user: member({ balanceCents: -40 }) }) }));
    renderApp('/books/b1');
    expect(await screen.findByRole('button', { name: /Place hold/ })).toBeDisabled();
    expect(screen.getByText(/balance is too low/)).toBeInTheDocument();
  });

  it('hides member actions from librarians', async () => {
    mockApi(base({ 'GET /auth/me': () => ({ user: { ...member(), role: 'librarian' } }) }));
    renderApp('/books/b1');
    await screen.findByRole('heading', { name: 'Dune' });
    expect(screen.queryByRole('button', { name: /Place hold/ })).not.toBeInTheDocument();
  });

  it('a successful hold refreshes the book, loans, waitlist and balance', async () => {
    let held = false;
    const api = mockApi(
      base({
        'GET /auth/me': () => ({ user: member({ balanceCents: held ? 4700 : 5000 }) }),
        'GET /books/b1': () => ({ book: book({ availableCopies: held ? 0 : 1 }) }),
        'GET /loans': () => page(held ? [loan({ status: 'held' })] : []),
        'POST /books/b1/holds': () => { held = true; return loan({ status: 'held' }); },
      }),
    );
    renderApp('/books/b1');
    await userEvent.click(await screen.findByRole('button', { name: /Place hold/ }));
    expect(await screen.findByText(/You have a hold on this book/)).toBeInTheDocument();
    expect(screen.getByText('0 of 2 copies available')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText('Balance')).toHaveTextContent('47.00'));
    expect(api.count('GET /books/b1')).toBeGreaterThanOrEqual(2);
    expect(api.count('GET /waitlist')).toBeGreaterThanOrEqual(2);
  });

  it('shows the API error when the last copy was just taken', async () => {
    mockApi(base({ 'POST /books/b1/holds': () => { throw apiError(409, 'no_copies_available', 'No copy is available; you can join the waitlist'); } }));
    renderApp('/books/b1');
    await userEvent.click(await screen.findByRole('button', { name: /Place hold/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('No copy is available');
  });
});
