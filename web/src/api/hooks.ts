import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './client';
import type { Book, LedgerEntry, Loan, LoanStatus, Page, User, WaitlistItem } from './types';

export const useMe = () =>
  useQuery({
    queryKey: ['me'],
    queryFn: async ({ signal }) => {
      return (await api<{ user: User | null }>('/auth/me', { signal })).user;
    },
    staleTime: 60_000,
    retry: false,
  });

export interface SearchFilters {
  title: string;
  author: string;
  yearFrom: string;
  yearTo: string;
}

// React Query aborts the previous request (via `signal`) when the key changes, so stale results never win.
export const useBookSearch = (filters: SearchFilters) =>
  useInfiniteQuery({
    queryKey: ['books', filters],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => api<Page<Book>>('/books', { query: { ...filters, limit: 20, cursor: pageParam }, signal }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: (previous) => previous,
  });

const DAY_MS = 24 * 60 * 60 * 1000;

/** The catalogue's year range barely changes, so it is kept for a day (the API sends a matching Cache-Control). */
export const useYearRange = () =>
  useQuery({
    queryKey: ['book-years'],
    queryFn: ({ signal }) => api<{ min: number | null; max: number | null }>('/books/years', { signal }),
    staleTime: DAY_MS,
    gcTime: DAY_MS,
  });

export const useBook = (id: string) => useQuery({ queryKey: ['book', id], queryFn: async ({ signal }) => (await api<{ book: Book }>(`/books/${id}`, { signal })).book });

export const useMyLoans = (status?: LoanStatus | 'open') =>
  useQuery({
    queryKey: ['loans', status ?? 'all'],
    queryFn: ({ signal }) => api<Page<Loan>>('/loans', { query: { status, limit: 100 }, signal }),
    refetchInterval: 60_000, // late fees build up with time
  });

export const useWaitlist = () => useQuery({ queryKey: ['waitlist'], queryFn: ({ signal }) => api<{ items: WaitlistItem[] }>('/waitlist', { signal }) });

export const useWallet = () => useQuery({ queryKey: ['wallet'], queryFn: ({ signal }) => api<{ balanceCents: number }>('/wallet', { signal }) });

export const useTransactions = () =>
  useInfiniteQuery({
    queryKey: ['transactions'],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => api<Page<LedgerEntry>>('/wallet/transactions', { query: { cursor: pageParam, limit: 20 }, signal }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

/** Everything that can change after a hold, cancel, top-up, pickup or return. */
export function useInvalidateMemberData() {
  const qc = useQueryClient();
  return () =>
    Promise.all(['me', 'wallet', 'transactions', 'loans', 'waitlist', 'book', 'books', 'librarian-loans'].map((key) => qc.invalidateQueries({ queryKey: [key] })));
}

export function usePlaceHold(bookId: string) {
  const invalidate = useInvalidateMemberData();
  return useMutation({ mutationFn: () => api<Loan>(`/books/${bookId}/holds`, { method: 'POST' }), onSettled: invalidate });
}

export function useJoinWaitlist(bookId: string) {
  const invalidate = useInvalidateMemberData();
  return useMutation({ mutationFn: () => api(`/books/${bookId}/waitlist`, { method: 'POST' }), onSettled: invalidate });
}

export function useLeaveWaitlist(bookId: string) {
  const invalidate = useInvalidateMemberData();
  return useMutation({ mutationFn: () => api(`/books/${bookId}/waitlist`, { method: 'DELETE' }), onSettled: invalidate });
}

export function useCancelHold() {
  const invalidate = useInvalidateMemberData();
  return useMutation({ mutationFn: (loanId: string) => api<Loan>(`/loans/${loanId}/cancel`, { method: 'POST' }), onSettled: invalidate });
}

export function useTopUp() {
  const invalidate = useInvalidateMemberData();
  return useMutation({
    mutationFn: (input: { paymentId: string; amountCents: number }) => api('/wallet/top-ups', { method: 'POST', body: input }),
    onSuccess: invalidate,
  });
}

export function useLibrarianLoans(filters: { memberEmail: string; status: string }) {
  return useQuery({
    queryKey: ['librarian-loans', filters],
    queryFn: ({ signal }) => api<Page<Loan>>('/librarian/loans', { query: { ...filters, limit: 50 }, signal }),
  });
}

export function useDeskAction(action: 'pickup' | 'return') {
  const invalidate = useInvalidateMemberData();
  return useMutation({ mutationFn: (loanId: string) => api<Loan>(`/librarian/loans/${loanId}/${action}`, { method: 'POST' }), onSettled: invalidate });
}
