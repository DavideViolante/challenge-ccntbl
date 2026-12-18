import { NavLink, Outlet, useNavigate } from 'react-router';
import { useMe } from '../api/hooks';
import { formatCents } from '../lib/format';
import { useAuthActions } from './AuthContext';
import { Button } from './ui';

const link = ({ isActive }: { isActive: boolean }) => `rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${isActive ? 'bg-indigo-50 text-indigo-700' : 'text-stone-600 hover:bg-stone-100'}`;

export function Layout() {
  const { data: user } = useMe();
  const { logout } = useAuthActions();
  const navigate = useNavigate();
  return (
    <div className="min-h-screen">
      <header className="border-b border-stone-200 bg-white shadow-sm">
       <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-2 px-4 py-3">
        <NavLink to="/" className="mr-4 text-lg font-bold tracking-tight text-indigo-700">Royal Library</NavLink>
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
              {user.role === 'member' && <span aria-label="Balance" className={`rounded-full px-2.5 py-0.5 font-medium ${user.balanceCents < 0 ? 'bg-red-100 text-red-800' : 'bg-green-100 text-green-800'}`}>{formatCents(user.balanceCents)}</span>}
              <span className="hidden text-stone-500 sm:inline">{user.email}</span>
              <Button variant="secondary" onClick={async () => { await logout(); navigate('/login'); }}>Log out</Button>
            </>
          ) : (
            <>
              <NavLink to="/login" className={link}>Log in</NavLink>
              <NavLink to="/signup" className={link}>Sign up</NavLink>
            </>
          )}
        </div>
       </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-8"><Outlet /></main>
    </div>
  );
}
