import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { book, member, mockApi, page, renderApp } from './utils';

describe('search', () => {
  it('debounces typing into a single request', async () => {
    const api = mockApi({
      'GET /auth/me': () => ({ user: member() }),
      'GET /books': ({ url }) => page(url.searchParams.get('title') ? [book({ title: 'Dune' })] : []),
    });
    renderApp('/');
    await screen.findByRole('search');
    await waitFor(() => expect(api.count('GET /books')).toBe(1)); // initial, empty query
    await userEvent.type(screen.getByLabelText('Title'), 'dune');
    expect(await screen.findByText('Dune')).toBeInTheDocument();
    const queries = api.calls.filter((c) => c.key === 'GET /books').map((c) => c.url.searchParams.get('title'));
    expect(queries).toEqual([null, 'dune']); // four keystrokes, one request
  });

  it('only accepts digits in the year fields', async () => {
    mockApi({ 'GET /auth/me': () => ({ user: member() }), 'GET /books': () => page([]) });
    renderApp('/');
    await userEvent.type(await screen.findByLabelText('Year from'), '19a9-x8');
    expect(screen.getByLabelText('Year from')).toHaveValue('1998');
  });

  it('aborts the stale request so old results never overwrite newer ones', async () => {
    const aborted: string[] = [];
    mockApi({
      'GET /auth/me': () => ({ user: member() }),
      'GET /books': ({ url, signal }) => {
        const title = url.searchParams.get('title') ?? '';
        if (title === 'slow') {
          return new Promise((resolve) => {
            const timer = setTimeout(() => resolve(page([book({ id: 's', title: 'Slow result' })])), 400);
            signal?.addEventListener('abort', () => { aborted.push(title); clearTimeout(timer); });
          });
        }
        return page(title === 'fast' ? [book({ id: 'f', title: 'Fast result' })] : []);
      },
    });
    renderApp('/');
    const input = await screen.findByLabelText('Title');
    await userEvent.type(input, 'slow');
    await new Promise((r) => setTimeout(r, 350)); // debounce fires, slow request is in flight
    await userEvent.clear(input);
    await userEvent.type(input, 'fast');
    expect(await screen.findByText('Fast result')).toBeInTheDocument();
    await waitFor(() => expect(aborted).toContain('slow'));
    await new Promise((r) => setTimeout(r, 500));
    expect(screen.queryByText('Slow result')).not.toBeInTheDocument();
  });
});
