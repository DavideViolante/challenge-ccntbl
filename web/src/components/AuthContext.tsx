import { useQueryClient } from '@tanstack/react-query';
import { Navigate, Outlet, useLocation } from 'react-router';
import { api } from '../api/client';
import { useMe } from '../api/hooks';
import type { User } from '../api/types';

export function useAuthActions() {
  const qc = useQueryClient();
  return {
    async authenticate(path: '/auth/login' | '/auth/signup', body: { email: string; password: string; name?: string }) {
      const { user } = await api<{ user: User }>(path, { method: 'POST', body });
      qc.clear();
      qc.setQueryData(['me'], user);
      return user;
    },
    async logout() {
      await api('/auth/logout', { method: 'POST' });
      qc.clear();
      qc.setQueryData(['me'], null);
    },
  };
}

/** Redirects anonymous visitors to the login page; wrong-role users to the home page. */
export function RequireAuth({ role }: { role?: User['role'] }) {
  const { data: user, isPending } = useMe();
  const location = useLocation();
  if (isPending) return <p className="p-6 text-stone-500">Loading…</p>;
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  if (role && user.role !== role) return <Navigate to="/" replace />;
  return <Outlet />;
}

/** Sends already signed-in users away from the login and signup pages. */
export function GuestOnly() {
  const { data: user, isPending } = useMe();
  if (isPending) return <p className="p-6 text-stone-500">Loading…</p>;
  if (user) return <Navigate to={user.role === 'librarian' ? '/librarian/desk' : '/'} replace />;
  return <Outlet />;
}
