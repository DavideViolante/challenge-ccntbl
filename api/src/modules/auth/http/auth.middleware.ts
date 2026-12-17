import type { NextFunction, Request, Response } from 'express';
import { forbidden, unauthorized } from '../../../shared/errors';
import { resolveSession, type AuthUser } from '../services/auth.service';
import type { Role } from '../repositories/user.model';

export const SESSION_COOKIE = 'sid';

declare module 'express-serve-static-core' {
  interface Request {
    auth?: AuthUser;
  }
}

export async function authenticate(req: Request, _res: Response, next: NextFunction) {
  const token = req.cookies?.[SESSION_COOKIE];
  if (!token || typeof token !== 'string') throw unauthorized('not_authenticated', 'Login required');
  const user = await resolveSession(token);
  if (!user) throw unauthorized('not_authenticated', 'Login required');
  req.auth = user;
  next();
}

export const requireRole = (role: Role) => (req: Request, _res: Response, next: NextFunction) => {
  if (req.auth?.role !== role) throw forbidden('insufficient_role', `Requires ${role} role`);
  next();
};

export const memberOnly = requireRole('member');
export const librarianOnly = requireRole('librarian');
