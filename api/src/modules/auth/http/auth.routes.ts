import { Router, type Response } from 'express';
import { config } from '../../../config';
import { AppError, unauthorized } from '../../../shared/errors';
import { loginFailures, rateLimit } from '../../../shared/rateLimit';
import * as auth from '../services/auth.service';
import { SESSION_COOKIE, authenticate } from './auth.middleware';
import {
  deleteAccountSchema,
  loginSchema,
  resetConfirmSchema,
  resetRequestSchema,
  signupSchema,
} from './auth.schemas';

function setSessionCookie(res: Response, session: { token: string; expiresAt: Date }) {
  res.cookie(SESSION_COOKIE, session.token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.NODE_ENV === 'production' && config.WEB_URL.startsWith('https'),
    expires: session.expiresAt,
    path: '/',
  });
}

export const authRouter = Router();

// Brute-force and email-spam protection on the unauthenticated endpoints.
const authLimit = rateLimit('auth', config.AUTH_RATE_LIMIT_WINDOW_SEC, () => config.AUTH_RATE_LIMIT_MAX);
authRouter.post(['/auth/signup', '/auth/login', '/auth/password-reset/request', '/auth/password-reset/confirm'], authLimit);

authRouter.post('/auth/signup', async (req, res) => {
  const { user, session } = await auth.signup(signupSchema.parse(req.body));
  setSessionCookie(res, session);
  res.status(201).json({ user });
});

authRouter.post('/auth/login', async (req, res) => {
  const input = loginSchema.parse(req.body);
  await loginFailures.assertNotLocked(input.email);
  try {
    const { user, session } = await auth.login(input);
    await loginFailures.clear(input.email);
    setSessionCookie(res, session);
    res.json({ user });
  } catch (err) {
    if (err instanceof AppError && err.status === 401) await loginFailures.record(input.email);
    throw err;
  }
});

authRouter.post('/auth/logout', async (req, res) => {
  const token = req.cookies?.[SESSION_COOKIE];
  if (typeof token === 'string') await auth.logout(token);
  res.clearCookie(SESSION_COOKIE, { path: '/' });
  res.status(204).end();
});

// Anonymous visitors get { user: null } instead of a 401, so the SPA's first load is not an error.
authRouter.get('/auth/me', async (req, res) => {
  const token = req.cookies?.[SESSION_COOKIE];
  const session = typeof token === 'string' ? await auth.resolveSession(token) : null;
  res.json({ user: session ? await auth.getProfile(session.id) : null });
});

authRouter.post('/auth/password-reset/request', async (req, res) => {
  await auth.requestPasswordReset(resetRequestSchema.parse(req.body).email);
  res.status(202).json({ message: 'If the email is registered, a reset link has been sent' });
});

authRouter.post('/auth/password-reset/confirm', async (req, res) => {
  const { token, password } = resetConfirmSchema.parse(req.body);
  await auth.confirmPasswordReset(token, password);
  res.status(204).end();
});

authRouter.delete('/auth/me', authenticate, async (req, res) => {
  await auth.deleteAccount(req.auth!.id, deleteAccountSchema.parse(req.body).password);
  res.clearCookie(SESSION_COOKIE, { path: '/' });
  res.status(204).end();
});
