import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { book, librarian, mockApi, page, renderApp } from './utils';

describe('references page', () => {
  it('searches by title and by author', async () => {
    const api = mockApi({
      'GET /auth/me': () => ({ user: librarian() }),
      'GET /books': ({ url }) => page(url.searchParams.get('author') ? [book({ title: 'Emma', author: 'Jane Austen' })] : []),
    });
    renderApp('/librarian/books');
    await userEvent.type(await screen.findByLabelText('Search by title'), 'emm');
    await userEvent.type(screen.getByLabelText('Search by author'), 'austen');
    expect(await screen.findByText('Emma')).toBeInTheDocument();
    await waitFor(() => expect(api.calls.some((c) => c.url.searchParams.get('title') === 'emm' && c.url.searchParams.get('author') === 'austen')).toBe(true));
  });
});
