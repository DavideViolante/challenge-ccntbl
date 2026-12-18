import request from 'supertest';
import { createApp } from '../src/app';
import { User } from '../src/modules/auth/repositories/user.model';
import { Session } from '../src/modules/auth/repositories/session.model';
import { seedLibrarian } from '../src/seed/librarian';
import { config } from '../src/config';
import * as mailer from '../src/shared/mailer';

jest.mock('../src/shared/mailer', () => ({ sendMail: jest.fn().mockResolvedValue(undefined) }));
const sendMail = mailer.sendMail as jest.Mock;

const app = createApp();
const password = 'correct-horse';
let counter = 0;
const newEmail = () => `user${++counter}-${Date.now()}@example.com`;

async function signedUp(email = newEmail()) {
  const agent = request.agent(app);
  const res = await agent.post('/auth/signup').send({ email, password });
  expect(res.status).toBe(201);
  return { agent, email };
}

describe('signup and sessions', () => {
  it('signs up, keeps the session across requests and ends it on logout (server side)', async () => {
    const signup = await request(app).post('/auth/signup').send({ email: newEmail(), password });
    const cookie = signup.headers['set-cookie']!;
    expect(cookie[0]).toMatch(/HttpOnly/);

    const me = await request(app).get('/auth/me').set('Cookie', cookie);
    expect(me.status).toBe(200);
    expect(me.body.user.role).toBe('member');
    expect(me.body.user).not.toHaveProperty('passwordHash');

    await request(app).post('/auth/logout').set('Cookie', cookie).expect(204);
    // The old cookie is useless after logout: the session is gone from the database.
    expect((await request(app).get('/auth/me').set('Cookie', cookie).expect(200)).body.user).toBeNull();
    expect(await Session.countDocuments({ userId: me.body.user.id })).toBe(0);
  });

  it('rejects duplicate emails (case-insensitive) and weak passwords', async () => {
    const { email } = await signedUp();
    const dup = await request(app).post('/auth/signup').send({ email: email.toUpperCase(), password });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('email_taken');
    const weak = await request(app).post('/auth/signup').send({ email: newEmail(), password: 'short' });
    expect(weak.status).toBe(400);
  });

  it('never lets a client choose the role at signup', async () => {
    const res = await request(app).post('/auth/signup').send({ email: newEmail(), password, role: 'librarian' });
    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe('member');
  });

  it('rejects wrong credentials with the same error for unknown and known emails', async () => {
    const { email } = await signedUp();
    const wrong = await request(app).post('/auth/login').send({ email, password: 'wrong-password' });
    const unknown = await request(app).post('/auth/login').send({ email: newEmail(), password });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body).toEqual(unknown.body);
  });
});

describe('seeded librarian', () => {
  it('is created once and can log in', async () => {
    await seedLibrarian();
    await seedLibrarian();
    expect(await User.countDocuments({ role: 'librarian' })).toBe(1);
    const res = await request(app)
      .post('/auth/login')
      .send({ email: 'librarian@library.local', password: 'librarian123' });
    expect(res.status).toBe(200);
    expect(res.body.user.role).toBe('librarian');
  });
});

describe('password reset', () => {
  beforeEach(() => sendMail.mockClear());

  const tokenFromMail = () => {
    const text: string = sendMail.mock.calls[0]![0].text;
    return /token=([\w-]+)/.exec(text)![1]!;
  };

  it('resets the password once, invalidates sessions and the old password', async () => {
    const { agent, email } = await signedUp();
    await request(app).post('/auth/password-reset/request').send({ email }).expect(202);
    expect(sendMail).toHaveBeenCalledTimes(1);
    const token = tokenFromMail();

    await request(app).post('/auth/password-reset/confirm').send({ token, password: 'brand-new-pass' }).expect(204);
    // single use
    await request(app).post('/auth/password-reset/confirm').send({ token, password: 'another-pass-1' }).expect(400);
    // existing sessions are revoked
    expect((await agent.get('/auth/me')).body.user).toBeNull();
    await request(app).post('/auth/login').send({ email, password }).expect(401);
    await request(app).post('/auth/login').send({ email, password: 'brand-new-pass' }).expect(200);
  });

  it('answers the same way for unknown emails and sends nothing', async () => {
    const res = await request(app).post('/auth/password-reset/request').send({ email: newEmail() });
    expect(res.status).toBe(202);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('rejects unknown tokens', async () => {
    await request(app)
      .post('/auth/password-reset/confirm')
      .send({ token: 'x'.repeat(40), password: 'brand-new-pass' })
      .expect(400);
  });
});

describe('account deletion', () => {
  it('anonymises the account and frees the email', async () => {
    const { agent, email } = await signedUp();
    await agent.delete('/auth/me').send({ password: 'wrong-password' }).expect(401);
    await agent.delete('/auth/me').send({ password }).expect(204);
    await request(app).post('/auth/login').send({ email, password }).expect(401);
    // email can be registered again
    await request(app).post('/auth/signup').send({ email, password }).expect(201);
  });

  it('is blocked while the member has active holds/loans or owes money', async () => {
    const { agent, email } = await signedUp();
    await User.updateOne({ email }, { activeCount: 1 });
    const blocked = await agent.delete('/auth/me').send({ password });
    expect(blocked.status).toBe(409);
    await User.updateOne({ email }, { activeCount: 0, balanceCents: -20 });
    expect((await agent.delete('/auth/me').send({ password })).status).toBe(409);
  });
});

describe('brute-force protection', () => {
  it('locks an account after repeated failed logins, even for the right password', async () => {
    const { email } = await signedUp();
    for (let i = 0; i < config.LOGIN_MAX_FAILURES; i++) {
      await request(app).post('/auth/login').send({ email, password: 'wrong-password' }).expect(401);
    }
    const locked = await request(app).post('/auth/login').send({ email, password });
    expect(locked.status).toBe(429);
    expect(locked.body.error.code).toBe('too_many_requests');
  });

  it('a successful login resets the failure counter', async () => {
    const { email } = await signedUp();
    for (let i = 0; i < config.LOGIN_MAX_FAILURES - 1; i++) {
      await request(app).post('/auth/login').send({ email, password: 'wrong-password' }).expect(401);
    }
    await request(app).post('/auth/login').send({ email, password }).expect(200);
    await request(app).post('/auth/login').send({ email, password: 'wrong-password' }).expect(401);
    await request(app).post('/auth/login').send({ email, password }).expect(200);
  });

  it('limits auth requests per client IP', async () => {
    const previous = config.AUTH_RATE_LIMIT_MAX;
    config.AUTH_RATE_LIMIT_MAX = 2;
    try {
      const ip = `10.9.${Date.now() % 250}.${process.pid % 250}`;
      const send = () => request(app).post('/auth/password-reset/request').set('X-Forwarded-For', ip).send({ email: newEmail() });
      await send().expect(202);
      await send().expect(202);
      await send().expect(429);
    } finally {
      config.AUTH_RATE_LIMIT_MAX = previous;
    }
  });
});
