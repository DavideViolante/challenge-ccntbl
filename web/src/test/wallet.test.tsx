import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { apiError, loan, member, mockApi, page, renderApp } from './utils';

const entry = (over = {}) => ({ id: 'e1', amountCents: 1000, balanceAfterCents: 1000, type: 'topup', refType: 'payment', refId: 'p', createdAt: '2025-01-01T10:00:00Z', ...over });

describe('wallet page', () => {
  it('a top-up updates the balance and the transaction list', async () => {
    let balance = 500;
    let entries: unknown[] = [];
    const api = mockApi({
      'GET /auth/me': () => ({ user: member({ balanceCents: balance }) }),
      'GET /wallet': () => ({ balanceCents: balance }),
      'GET /wallet/transactions': () => page(entries),
      'POST /wallet/top-ups': ({ body }) => {
        balance += body.amountCents;
        entries = [entry({ amountCents: body.amountCents, balanceAfterCents: balance })];
        return { entry: entries[0], balanceAfterCents: balance };
      },
    });
    renderApp('/wallet');
    await waitFor(() => expect(screen.getByLabelText('Wallet balance')).toHaveTextContent('5.00'));
    await userEvent.clear(screen.getByLabelText('Top-up amount (€)'));
    await userEvent.type(screen.getByLabelText('Top-up amount (€)'), '25');
    await userEvent.click(screen.getByRole('button', { name: 'Top up' }));
    await waitFor(() => expect(screen.getByLabelText('Wallet balance')).toHaveTextContent('30.00'));
    expect(await screen.findByRole('listitem')).toHaveTextContent(/Top-up.*€25\.00/);
    expect(api.calls.find((c) => c.key === 'POST /wallet/top-ups')!.body).toMatchObject({ amountCents: 2500 });
    expect(api.calls.find((c) => c.key === 'POST /wallet/top-ups')!.body.paymentId).toBeTruthy();
  });

  it('rejects out-of-range amounts without calling the API', async () => {
    const api = mockApi({ 'GET /auth/me': () => ({ user: member() }), 'GET /wallet': () => ({ balanceCents: 0 }), 'GET /wallet/transactions': () => page([]) });
    renderApp('/wallet');
    await userEvent.clear(await screen.findByLabelText('Top-up amount (€)'));
    await userEvent.type(screen.getByLabelText('Top-up amount (€)'), '9999');
    await userEvent.click(screen.getByRole('button', { name: 'Top up' }));
    expect(await screen.findByText('Enter an amount between €1 and €500')).toBeInTheDocument();
    expect(api.count('POST /wallet/top-ups')).toBe(0);
  });

  it('a negative balance explains that holds are blocked', async () => {
    mockApi({ 'GET /auth/me': () => ({ user: member({ balanceCents: -120 }) }), 'GET /wallet': () => ({ balanceCents: -120 }), 'GET /wallet/transactions': () => page([entry({ type: 'late_fee', amountCents: -120 })]) });
    renderApp('/wallet');
    expect(await screen.findByText(/Holds are blocked until you top up/)).toBeInTheDocument();
    expect(screen.getByRole('listitem')).toHaveTextContent(/Late fee.*-€1\.20/);
  });

  it('shows the server error when the top-up fails', async () => {
    mockApi({
      'GET /auth/me': () => ({ user: member() }),
      'GET /wallet': () => ({ balanceCents: 0 }),
      'GET /wallet/transactions': () => page([]),
      'POST /wallet/top-ups': () => { throw apiError(409, 'payment_conflict', 'This payment was already used'); },
    });
    renderApp('/wallet');
    await userEvent.click(await screen.findByRole('button', { name: 'Top up' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('already used');
  });
});

describe('my loans page', () => {
  const setup = (items: ReturnType<typeof loan>[]) =>
    mockApi({ 'GET /auth/me': () => ({ user: member() }), 'GET /loans': () => page(items), 'GET /waitlist': () => ({ items: [] }) });

  it('shows the due date and the late fee building up', async () => {
    setup([loan({ lateDays: 3, lateFeeCents: 60 })]);
    renderApp('/loans');
    expect(await screen.findByText('Overdue')).toBeInTheDocument();
    expect(screen.getByText(/Due 23 Jan 2025/)).toBeInTheDocument();
    expect(screen.getByText(/Late fee: €0\.60 \(3 days late\)/)).toBeInTheDocument();
  });

  it('renders a bought-out loan with its final fee', async () => {
    setup([loan({ status: 'bought', lateDays: 100, lateFeeCents: 2000, lateFeeChargedCents: 2000 })]);
    renderApp('/loans');
    expect(await screen.findByText('Bought out')).toBeInTheDocument();
    expect(screen.getByText(/the book is yours/)).toBeInTheDocument();
  });

  it('lets the member cancel a hold', async () => {
    let items = [loan({ status: 'held' })];
    const api = mockApi({
      'GET /auth/me': () => ({ user: member() }),
      'GET /loans': () => page(items),
      'GET /waitlist': () => ({ items: [] }),
      'POST /loans/x1/cancel': () => { items = [loan({ status: 'cancelled' })]; return items[0]; },
    });
    renderApp('/loans');
    await userEvent.click(await screen.findByRole('button', { name: /Cancel hold/ }));
    expect(await screen.findByText('Cancelled')).toBeInTheDocument();
    expect(api.count('POST /loans/x1/cancel')).toBe(1);
  });
});
