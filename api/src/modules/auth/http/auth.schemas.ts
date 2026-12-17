import { z } from 'zod';

const email = z.string().trim().toLowerCase().pipe(z.email().max(254));
const password = z.string().min(8, 'Password must have at least 8 characters').max(128);

export const signupSchema = z.object({
  email,
  password,
  name: z.string().trim().min(1).max(100).optional(),
});

export const loginSchema = z.object({ email, password: z.string().min(1).max(128) });
export const resetRequestSchema = z.object({ email });
export const resetConfirmSchema = z.object({ token: z.string().min(10).max(200), password });
export const deleteAccountSchema = z.object({ password: z.string().min(1).max(128) });
