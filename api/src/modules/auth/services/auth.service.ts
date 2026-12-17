import argon2 from 'argon2';
import { createHash, randomBytes } from 'node:crypto';
import { Types } from 'mongoose';
import { config } from '../../../config';
import { conflict, forbidden, unauthorized, badRequest } from '../../../shared/errors';
import { eventBus } from '../../../shared/events';
import { sendMail } from '../../../shared/mailer';
import { logger } from '../../../shared/logger';
import { User, type Role } from '../repositories/user.model';
import { Session } from '../repositories/session.model';
import { PasswordReset } from '../repositories/passwordReset.model';

const RESET_TTL_MS = 60 * 60 * 1000;
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const newToken = () => randomBytes(32).toString('base64url');

// Verified against when the email is unknown so login timing does not reveal which accounts exist.
const dummyHashPromise = argon2.hash('not-a-real-password');

export interface AuthUser {
  id: string;
  email: string;
  name: string | null;
  role: Role;
  balanceCents: number;
}

export interface MemberDeletedEvent {
  type: 'member.deleted';
  memberId: string;
}

function toAuthUser(user: InstanceType<typeof User>): AuthUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name ?? null,
    role: user.role,
    balanceCents: user.balanceCents,
  };
}

async function createSession(userId: Types.ObjectId) {
  const token = newToken();
  const expiresAt = new Date(Date.now() + config.SESSION_TTL_DAYS * 24 * 3600 * 1000);
  await Session.create({ _id: sha256(token), userId, expiresAt });
  return { token, expiresAt };
}

export async function signup(input: { email: string; password: string; name?: string }) {
  const passwordHash = await argon2.hash(input.password);
  try {
    const user = await User.create({ email: input.email, name: input.name, passwordHash, role: 'member' });
    const session = await createSession(user._id);
    return { user: toAuthUser(user), session };
  } catch (err) {
    if ((err as { code?: number }).code === 11000) throw conflict('email_taken', 'Email already registered');
    throw err;
  }
}

export async function login(input: { email: string; password: string }) {
  const user = await User.findOne({ email: input.email, status: 'active' });
  const hash = user?.passwordHash ?? (await dummyHashPromise);
  const valid = await argon2.verify(hash, input.password);
  if (!user || !valid) throw unauthorized('invalid_credentials', 'Invalid email or password');
  const session = await createSession(user._id);
  return { user: toAuthUser(user), session };
}

export async function logout(token: string) {
  await Session.deleteOne({ _id: sha256(token) });
}

export async function resolveSession(token: string): Promise<AuthUser | null> {
  const session = await Session.findById(sha256(token));
  if (!session || session.expiresAt <= new Date()) return null;
  const user = await User.findOne({ _id: session.userId, status: 'active' });
  return user ? toAuthUser(user) : null;
}

export async function getProfile(userId: string): Promise<AuthUser | null> {
  const user = await User.findOne({ _id: userId, status: 'active' });
  return user ? toAuthUser(user) : null;
}

/** Always resolves silently so the endpoint cannot be used to discover registered emails. */
export async function requestPasswordReset(email: string) {
  const user = await User.findOne({ email, status: 'active' });
  if (!user) return;
  const token = newToken();
  await PasswordReset.create({ _id: sha256(token), userId: user._id, expiresAt: new Date(Date.now() + RESET_TTL_MS) });
  const link = `${config.WEB_URL}/reset-password?token=${token}`;
  try {
    await sendMail({
      to: user.email,
      subject: 'Reset your password',
      text: `Use this link within 1 hour to reset your password:\n\n${link}\n\nIf you did not ask for it, ignore this email.`,
    });
  } catch (err) {
    logger.error({ err }, 'failed to send password reset email');
  }
}

export async function confirmPasswordReset(token: string, newPassword: string) {
  // findOneAndDelete makes the token single-use even under concurrent requests.
  const reset = await PasswordReset.findOneAndDelete({ _id: sha256(token), expiresAt: { $gt: new Date() } });
  if (!reset) throw badRequest('invalid_reset_token', 'Reset link is invalid or expired');
  const passwordHash = await argon2.hash(newPassword);
  await User.updateOne({ _id: reset.userId, status: 'active' }, { passwordHash });
  await Session.deleteMany({ userId: reset.userId });
  await PasswordReset.deleteMany({ userId: reset.userId });
}

/**
 * Anonymises the account (keeps ledger and history consistent) instead of hard deleting.
 * The conditional update is atomic, so it cannot race with a hold being placed.
 */
export async function deleteAccount(userId: string, password: string) {
  const user = await User.findOne({ _id: userId, status: 'active', role: 'member' });
  if (!user) throw forbidden('not_a_member', 'Only member accounts can be deleted');
  if (!user.passwordHash || !(await argon2.verify(user.passwordHash, password))) {
    throw unauthorized('invalid_credentials', 'Invalid password');
  }
  const updated = await User.findOneAndUpdate(
    { _id: user._id, status: 'active', activeCount: 0, balanceCents: { $gte: 0 } },
    {
      status: 'deleted',
      email: `deleted-${user.id}@deleted.invalid`,
      name: null,
      passwordHash: null,
    },
  );
  if (!updated) {
    throw conflict('account_has_obligations', 'Return books, cancel holds and settle negative balance first');
  }
  await Session.deleteMany({ userId: user._id });
  await PasswordReset.deleteMany({ userId: user._id });
  eventBus.publish<MemberDeletedEvent>({ type: 'member.deleted', memberId: user.id });
}
