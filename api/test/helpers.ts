import request from 'supertest';
import type { Express } from 'express';
import { seedLibrarian } from '../src/seed/librarian';

let counter = 0;
export const uniqueEmail = () => `user${++counter}-${Date.now()}@example.com`;
export const PASSWORD = 'correct-horse';

export async function memberAgent(app: Express, email = uniqueEmail()) {
  const agent = request.agent(app);
  const res = await agent.post('/auth/signup').send({ email, password: PASSWORD });
  expect(res.status).toBe(201);
  return { agent, id: res.body.user.id as string, email };
}

export async function librarianAgent(app: Express) {
  await seedLibrarian();
  const agent = request.agent(app);
  await agent.post('/auth/login').send({ email: 'librarian@library.local', password: 'librarian123' }).expect(200);
  return agent;
}
