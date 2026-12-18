import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from 'react';
import { ApiError } from '../api/client';

export function Button({ variant = 'primary', className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'danger' | 'accent' }) {
  const styles = {
    primary: 'bg-brand-600 text-white shadow-sm hover:bg-brand-700',
    secondary: 'border border-stone-300 bg-white text-stone-700 hover:bg-stone-100',
    danger: 'bg-red-700 text-white hover:bg-red-600',
    accent: 'rounded-full bg-accent font-semibold text-brand-600 hover:brightness-95',
  }[variant];
  return <button className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 disabled:cursor-not-allowed disabled:opacity-50 ${styles} ${className}`} {...props} />;
}

/** Strips characters that can't be part of a number: digits only, or digits with one dot and up to 2 decimals. */
function sanitizeNumeric(value: string, mode: 'numeric' | 'decimal') {
  if (mode === 'numeric') return value.replace(/\D/g, '');
  const cleaned = value.replace(/,/g, '.').replace(/[^\d.]/g, '');
  const [int = '', ...rest] = cleaned.split('.');
  return rest.length ? `${int}.${rest.join('').slice(0, 2)}` : int;
}

export function Field({ label, error, onChange, ...props }: InputHTMLAttributes<HTMLInputElement> & { label: string; error?: string }) {
  const mode = props.inputMode === 'numeric' || props.inputMode === 'decimal' ? props.inputMode : undefined;
  const handleChange: typeof onChange = onChange && mode
    ? (e) => {
        e.target.value = sanitizeNumeric(e.target.value, mode);
        onChange(e);
      }
    : onChange;
  return (
    <div className="text-sm">
      <label>
        <span className="mb-1 block font-medium text-stone-700">{label}</span>
        <input className="w-full rounded-md border border-stone-300 bg-white px-3 py-1.5 shadow-sm outline-none focus:border-brand-600 focus:ring-2 focus:ring-brand-200" aria-invalid={Boolean(error)} onChange={handleChange} {...props} />
      </label>
      {error && <span role="alert" className="mt-1 block text-red-700">{error}</span>}
    </div>
  );
}

export function SelectField({ label, children, ...props }: SelectHTMLAttributes<HTMLSelectElement> & { label: string }) {
  return (
    <div className="text-sm">
      <label>
        <span className="mb-1 block font-medium text-stone-700">{label}</span>
        <select className="w-full rounded-md border border-stone-300 bg-white px-3 py-1.5 shadow-sm outline-none focus:border-brand-600 focus:ring-2 focus:ring-brand-200" {...props}>{children}</select>
      </label>
    </div>
  );
}

export function ErrorMessage({ error }: { error: unknown }) {
  if (!error) return null;
  const message = error instanceof ApiError ? error.message : 'Something went wrong';
  return <p role="alert" className="rounded bg-red-50 px-3 py-2 text-sm text-red-800">{message}</p>;
}

export const Card = ({ children, className = '' }: { children: ReactNode; className?: string }) => (
  <div className={`rounded-xl border border-stone-200 bg-white p-4 shadow-sm ${className}`}>{children}</div>
);

export const Badge = ({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'good' | 'warn' | 'bad' }) => {
  const tones = { neutral: 'bg-stone-100 text-stone-700', good: 'bg-green-100 text-green-800', warn: 'bg-amber-100 text-amber-800', bad: 'bg-red-100 text-red-800' };
  return <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${tones[tone]}`}>{children}</span>;
};
