import { Route, Routes } from 'react-router';
import { GuestOnly, RequireAuth } from './components/AuthContext';
import { Layout } from './components/Layout';
import { ForgotPasswordPage, LoginPage, ResetPasswordPage, SignupPage } from './pages/AuthPages';
import { BookPage } from './pages/BookPage';
import { BooksAdminPage, DeskPage } from './pages/LibrarianPages';
import { LoansPage } from './pages/LoansPage';
import { SearchPage } from './pages/SearchPage';
import { WalletPage } from './pages/WalletPage';

export function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route element={<GuestOnly />}>
          <Route path="login" element={<LoginPage />} />
          <Route path="signup" element={<SignupPage />} />
        </Route>
        <Route path="forgot-password" element={<ForgotPasswordPage />} />
        <Route path="reset-password" element={<ResetPasswordPage />} />
        <Route element={<RequireAuth />}>
          <Route index element={<SearchPage />} />
          <Route path="books/:id" element={<BookPage />} />
        </Route>
        <Route element={<RequireAuth role="member" />}>
          <Route path="loans" element={<LoansPage />} />
          <Route path="wallet" element={<WalletPage />} />
        </Route>
        <Route element={<RequireAuth role="librarian" />}>
          <Route path="librarian/desk" element={<DeskPage />} />
          <Route path="librarian/books" element={<BooksAdminPage />} />
        </Route>
      </Route>
    </Routes>
  );
}
