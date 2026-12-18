import { screen, waitFor, within } from '@testing-library/react';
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

  it('offers the catalogue year range in dropdowns that cannot contradict each other', async () => {
    const api = mockApi({
      'GET /auth/me': () => ({ user: member() }),
      'GET /books/years': () => ({ min: 1990, max: 1995 }),
      'GET /books': () => page([]),
    });
    renderApp('/');
    const from = await screen.findByLabelText('Year from');
    const to = screen.getByLabelText('Year to');
    await within(to).findByRole('option', { name: '1995' });
    await userEvent.selectOptions(from, '1993');
    expect(within(to).getByRole('option', { name: '1992' })).toBeDisabled();
    expect(within(to).getByRole('option', { name: '1993' })).toBeEnabled();
    await waitFor(() => expect(api.calls.some((c) => c.url.searchParams.get('yearFrom') === '1993')).toBe(true));
    expect(api.count('GET /books/years')).toBe(1);
  });

  it('groups everything before 1900 into one "to" choice', async () => {
    const api = mockApi({
      'GET /auth/me': () => ({ user: member() }),
      'GET /books/years': () => ({ min: 1450, max: 1902 }),
      'GET /books': () => page([]),
    });
    renderApp('/');
    const to = await screen.findByLabelText('Year to');
    await within(to).findByRole('option', { name: 'Before 1900' });
    expect(within(to).getAllByRole('option')).toHaveLength(1 + 3 + 1); // Any, 1902..1900, Before 1900
    expect(within(screen.getByLabelText('Year from')).queryByRole('option', { name: 'Before 1900' })).not.toBeInTheDocument();
    await userEvent.selectOptions(to, 'Before 1900');
    await waitFor(() => expect(api.calls.some((c) => c.url.searchParams.get('yearTo') === '1899')).toBe(true));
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
