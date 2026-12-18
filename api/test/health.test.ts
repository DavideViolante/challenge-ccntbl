import request from 'supertest';
import { createApp } from '../src/app';
import { config } from '../src/config';

describe('health', () => {
  it('reports ok when the database is connected', async () => {
    const res = await request(createApp()).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', db: true });
  });

  it('sends security headers', async () => {
    const res = await request(createApp()).get('/health');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['strict-transport-security']).toBeDefined();
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('returns a JSON 404 for unknown routes', async () => {
    const res = await request(createApp()).get('/nope');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('route_not_found');
  });

  it('rejects state-changing requests from another origin', async () => {
    const app = createApp();
    const evil = await request(app).post('/auth/logout').set('Origin', 'https://evil.example');
    expect(evil.status).toBe(403);
    expect(evil.body.error.code).toBe('bad_origin');
    await request(app).post('/auth/logout').set('Origin', 'http://127.0.0.1:5173').set('Host', '127.0.0.1:5173').expect(204);
    await request(app).get('/health').set('Origin', 'https://evil.example').expect(200);
  });

  it('rejects oversized bodies', async () => {
    const res = await request(createApp()).post('/auth/login').send({ email: 'a@b.co', password: 'x'.repeat(20_000) });
    expect(res.status).toBe(413);
  });

  it('applies a global per-IP rate limit', async () => {
    const previous = config.API_RATE_LIMIT_MAX;
    config.API_RATE_LIMIT_MAX = 2;
    try {
      const app = createApp();
      const ip = `10.8.${Date.now() % 250}.${process.pid % 250}`;
      const get = () => request(app).get('/books').set('X-Forwarded-For', ip);
      expect((await get()).status).toBe(401);
      expect((await get()).status).toBe(401);
      expect((await get()).status).toBe(429);
    } finally {
      config.API_RATE_LIMIT_MAX = previous;
    }
  });
});
