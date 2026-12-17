import argon2 from 'argon2';
import { config } from '../config';
import { User } from '../modules/auth/repositories/user.model';

/** Idempotent: creates the librarian only if it does not exist yet. */
export async function seedLibrarian(): Promise<void> {
  const exists = await User.exists({ email: config.LIBRARIAN_EMAIL });
  if (exists) return;
  await User.create({
    email: config.LIBRARIAN_EMAIL,
    name: 'Librarian',
    role: 'librarian',
    passwordHash: await argon2.hash(config.LIBRARIAN_PASSWORD),
  });
}
