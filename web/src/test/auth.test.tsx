import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { apiError, librarian, member, mockApi, page, renderApp } from './utils';

describe('auth guard', () => {
  it('redirects anonymous users to the login page', async () => {
    mockApi({ 'GET /auth/me': () => { throw apiError(401, 'not_authenticated', 'Login required'); } });
    renderApp('/wallet');
    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeInTheDocument();
  });

  it('redirects signed-in users away from the login page', async () => {
    mockApi({ 'GET /auth/me': () => ({ user: member() }), 'GET /books': () => page([]) });
    renderApp('/login');
    expect(await screen.findByRole('search')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Log in' })).not.toBeInTheDocument();
  });

  it('hides the librarian desk from members and redirects them away from it', async () => {
    mockApi({
      'GET /auth/me': () => ({ user: member() }),
      'GET /books': () => page([]),
    });
    renderApp('/librarian/desk');
    expect(await screen.findByRole('search')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Desk' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'My loans' })).toBeInTheDocument();
  });

  it('shows the desk to librarians and hides member pages', async () => {
    mockApi({
      'GET /auth/me': () => ({ user: librarian() }),
      'GET /librarian/loans': () => page([]),
    });
    renderApp('/librarian/desk');
    expect(await screen.findByRole('heading', { name: 'Desk' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Wallet' })).not.toBeInTheDocument();
  });
});

describe('login form', () => {
  const anonymous = { 'GET /auth/me': () => { throw apiError(401, 'not_authenticated', 'Login required'); } };

  it('shows client-side validation errors without calling the API', async () => {
    const api = mockApi(anonymous);
    renderApp('/login');
    await userEvent.click(await screen.findByRole('button', { name: 'Log in' }));
    expect(await screen.findByText('Enter a valid email address')).toBeInTheDocument();
    expect(screen.getByText('Password is required')).toBeInTheDocument();
    expect(api.count('POST /auth/login')).toBe(0);
  });

  it("shows the server's error message", async () => {
    mockApi({ ...anonymous, 'POST /auth/login': () => { throw apiError(401, 'invalid_credentials', 'Invalid email or password'); } });
    renderApp('/login');
    await userEvent.type(await screen.findByLabelText('Email'), 'ann@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'whatever');
    await userEvent.click(screen.getByRole('button', { name: 'Log in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid email or password');
  });

  it('logs in and lands on the search page', async () => {
    let loggedIn = false;
    mockApi({
      'GET /auth/me': () => { if (!loggedIn) throw apiError(401, 'not_authenticated', 'x'); return { user: member() }; },
      'POST /auth/login': () => { loggedIn = true; return { user: member() }; },
      'GET /books': () => page([]),
    });
    renderApp('/login');
    await userEvent.type(await screen.findByLabelText('Email'), 'ann@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'correct-horse');
    await userEvent.click(screen.getByRole('button', { name: 'Log in' }));
    await waitFor(() => expect(screen.getByRole('search')).toBeInTheDocument());
  });
});

describe('signup and reset forms', () => {
  const anonymous = { 'GET /auth/me': () => { throw apiError(401, 'not_authenticated', 'Login required'); } };

  it('sign-up validates the password length and shows a taken-email error from the server', async () => {
    mockApi({ ...anonymous, 'POST /auth/signup': () => { throw apiError(409, 'email_taken', 'Email already registered'); } });
    renderApp('/signup');
    await userEvent.type(await screen.findByLabelText('Email'), 'ann@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'short');
    await userEvent.click(screen.getByRole('button', { name: 'Sign up' }));
    expect(await screen.findByText('Password must have at least 8 characters')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Password'), 'long-enough');
    await userEvent.click(screen.getByRole('button', { name: 'Sign up' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Email already registered');
  });

  it('password reset request shows a neutral confirmation', async () => {
    mockApi({ ...anonymous, 'POST /auth/password-reset/request': () => ({ message: 'ok' }) });
    renderApp('/forgot-password');
    await userEvent.type(await screen.findByLabelText('Email'), 'ann@example.com');
    await userEvent.click(screen.getByRole('button', { name: 'Send reset link' }));
    expect(await screen.findByRole('status')).toHaveTextContent(/reset link is on its way/);
  });

  it('reset confirmation validates the new password', async () => {
    mockApi({ ...anonymous });
    renderApp('/reset-password?token=abc');
    await userEvent.type(await screen.findByLabelText('New password'), 'x');
    await userEvent.click(screen.getByRole('button', { name: 'Save password' }));
    expect(await screen.findByText('Password must have at least 8 characters')).toBeInTheDocument();
  });
});
