import { NavLink, Outlet, useNavigate } from 'react-router';
import { useMe } from '../api/hooks';
import { formatCents } from '../lib/format';
import { useAuthActions } from './AuthContext';
import { Button } from './ui';

const link = ({ isActive }: { isActive: boolean }) => `rounded px-2 py-1 text-sm ${isActive ? 'bg-stone-900 text-white' : 'hover:bg-stone-200'}`;

export function Layout() {
  const { data: user } = useMe();
  const { logout } = useAuthActions();
  const navigate = useNavigate();
  return (
    <div className="mx-auto max-w-5xl px-4">
      <header className="flex flex-wrap items-center gap-2 border-b border-stone-200 py-3">
        <NavLink to="/" className="mr-4 text-lg font-semibold">Royal Library</NavLink>
        <nav aria-label="Main" className="flex flex-wrap items-center gap-1">
          <NavLink to="/" end className={link}>Search</NavLink>
          {user?.role === 'member' && (
            <>
              <NavLink to="/loans" className={link}>My loans</NavLink>
              <NavLink to="/wallet" className={link}>Wallet</NavLink>
            </>
          )}
          {user?.role === 'librarian' && (
            <>
              <NavLink to="/librarian/desk" className={link}>Desk</NavLink>
              <NavLink to="/librarian/books" className={link}>References</NavLink>
            </>
          )}
        </nav>
        <div className="ml-auto flex items-center gap-3 text-sm">
          {user ? (
            <>
              {user.role === 'member' && <span aria-label="Balance" className={user.balanceCents < 0 ? 'text-red-700' : ''}>{formatCents(user.balanceCents)}</span>}
              <span className="text-stone-500">{user.email}</span>
              <Button variant="secondary" onClick={async () => { await logout(); navigate('/login'); }}>Log out</Button>
            </>
          ) : (
            <>
              <NavLink to="/login" className={link}>Log in</NavLink>
              <NavLink to="/signup" className={link}>Sign up</NavLink>
            </>
          )}
        </div>
      </header>
      <main className="py-6"><Outlet /></main>
    </div>
  );
}
