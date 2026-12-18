import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { z } from 'zod';
import { api, fieldErrors } from '../api/client';
import { useAuthActions } from '../components/AuthContext';
import { Button, Card, ErrorMessage, Field } from '../components/ui';

const emailSchema = z.email('Enter a valid email address');
const passwordSchema = z.string().min(8, 'Password must have at least 8 characters');

type Errors = Record<string, string>;

function validate(schema: z.ZodType, values: Record<string, string>): Errors {
  const result = schema.safeParse(values);
  if (result.success) return {};
  const out: Errors = {};
  for (const issue of result.error.issues) out[String(issue.path[0])] ??= issue.message;
  return out;
}

/** Shared form state: client-side Zod validation first, then the server's errors. */
function useForm(schema: z.ZodType, submit: (values: Record<string, string>) => Promise<void>) {
  const [errors, setErrors] = useState<Errors>({});
  const [serverError, setServerError] = useState<unknown>();
  const [pending, setPending] = useState(false);
  return {
    errors,
    serverError,
    pending,
    async onSubmit(e: FormEvent<HTMLFormElement>) {
      e.preventDefault();
      const values = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
      const local = validate(schema, values);
      setErrors(local);
      setServerError(undefined);
      if (Object.keys(local).length) return;
      setPending(true);
      try {
        await submit(values);
      } catch (err) {
        const fields = fieldErrors(err);
        if (Object.keys(fields).length) setErrors(fields);
        else setServerError(err);
      } finally {
        setPending(false);
      }
    },
  };
}

export function LoginPage() {
  const { authenticate } = useAuthActions();
  const navigate = useNavigate();
  const location = useLocation();
  const form = useForm(z.object({ email: emailSchema, password: z.string().min(1, 'Password is required') }), async (v) => {
    const user = await authenticate('/auth/login', { email: v.email!, password: v.password! });
    navigate(user.role === 'librarian' ? '/librarian/desk' : ((location.state as { from?: string })?.from ?? '/'), { replace: true });
  });
  return (
    <Card className="mx-auto mt-6 max-w-sm p-6">
      <h1 className="mb-4 text-2xl font-bold tracking-tight">Log in</h1>
      <form onSubmit={form.onSubmit} className="space-y-3" noValidate>
        <ErrorMessage error={form.serverError} />
        <Field label="Email" name="email" type="email" autoComplete="email" error={form.errors.email} />
        <Field label="Password" name="password" type="password" autoComplete="current-password" error={form.errors.password} />
        <Button type="submit" disabled={form.pending}>Log in</Button>
      </form>
      <p className="mt-4 text-sm"><Link className="underline" to="/forgot-password">Forgot your password?</Link></p>
    </Card>
  );
}

export function SignupPage() {
  const { authenticate } = useAuthActions();
  const navigate = useNavigate();
  const form = useForm(z.object({ email: emailSchema, password: passwordSchema }), async (v) => {
    await authenticate('/auth/signup', { email: v.email!, password: v.password!, name: v.name || undefined });
    navigate('/', { replace: true });
  });
  return (
    <Card className="mx-auto mt-6 max-w-sm p-6">
      <h1 className="mb-4 text-2xl font-bold tracking-tight">Create an account</h1>
      <form onSubmit={form.onSubmit} className="space-y-3" noValidate>
        <ErrorMessage error={form.serverError} />
        <Field label="Name (optional)" name="name" autoComplete="name" />
        <Field label="Email" name="email" type="email" autoComplete="email" error={form.errors.email} />
        <Field label="Password" name="password" type="password" autoComplete="new-password" error={form.errors.password} />
        <Button type="submit" disabled={form.pending}>Sign up</Button>
      </form>
    </Card>
  );
}

export function ForgotPasswordPage() {
  const [sent, setSent] = useState(false);
  const form = useForm(z.object({ email: emailSchema }), async (v) => {
    await api('/auth/password-reset/request', { method: 'POST', body: { email: v.email } });
    setSent(true);
  });
  return (
    <Card className="mx-auto mt-6 max-w-sm p-6">
      <h1 className="mb-4 text-2xl font-bold tracking-tight">Reset your password</h1>
      {sent ? (
        <p role="status">If this email is registered, a reset link is on its way.</p>
      ) : (
        <form onSubmit={form.onSubmit} className="space-y-3" noValidate>
          <ErrorMessage error={form.serverError} />
          <Field label="Email" name="email" type="email" error={form.errors.email} />
          <Button type="submit" disabled={form.pending}>Send reset link</Button>
        </form>
      )}
    </Card>
  );
}

export function ResetPasswordPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const form = useForm(z.object({ password: passwordSchema }), async (v) => {
    await api('/auth/password-reset/confirm', { method: 'POST', body: { token: params.get('token') ?? '', password: v.password } });
    navigate('/login', { replace: true });
  });
  return (
    <Card className="mx-auto mt-6 max-w-sm p-6">
      <h1 className="mb-4 text-2xl font-bold tracking-tight">Choose a new password</h1>
      <form onSubmit={form.onSubmit} className="space-y-3" noValidate>
        <ErrorMessage error={form.serverError} />
        <Field label="New password" name="password" type="password" autoComplete="new-password" error={form.errors.password} />
        <Button type="submit" disabled={form.pending}>Save password</Button>
      </form>
    </Card>
  );
}
