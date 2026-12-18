import type { NextFunction, Request, Response } from 'express';
import IORedis from 'ioredis';
import { config } from '../config';
import { AppError } from './errors';
import { logger } from './logger';

let redis: IORedis | undefined;
const client = () => (redis ??= new IORedis(config.REDIS_URL, { maxRetriesPerRequest: 1 }));

export async function closeRateLimiter() {
  await redis?.quit();
  redis = undefined;
}

const tooMany = () => new AppError(429, 'too_many_requests', 'Too many attempts, please try again later');
const redisKey = (name: string, id: string) => `${config.QUEUE_PREFIX}:rl:${name}:${id}`;

/** Fixed-window counter in Redis. Fails open: a Redis outage must not take the API down. */
async function hit(key: string, windowSec: number): Promise<number> {
  try {
    const count = await client().incr(key);
    if (count === 1) await client().expire(key, windowSec);
    return count;
  } catch (err) {
    logger.warn({ err }, 'rate limiter unavailable');
    return 0;
  }
}

/** Limits requests per client IP. `max` is read on every request so tests can lower it. */
export function rateLimit(name: string, windowSec: number, max: () => number) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    if ((await hit(redisKey(name, req.ip ?? 'unknown'), windowSec)) > max()) throw tooMany();
    next();
  };
}

/** Account lockout: counts failed logins per email and blocks further attempts once the limit is reached. */
export const loginFailures = {
  async assertNotLocked(email: string) {
    try {
      const count = Number((await client().get(redisKey('login-fail', email.toLowerCase()))) ?? 0);
      if (count >= config.LOGIN_MAX_FAILURES) throw tooMany();
    } catch (err) {
      if (err instanceof AppError) throw err;
      logger.warn({ err }, 'rate limiter unavailable');
    }
  },
  record: (email: string) => hit(redisKey('login-fail', email.toLowerCase()), config.LOGIN_LOCKOUT_MINUTES * 60),
  async clear(email: string) {
    await client().del(redisKey('login-fail', email.toLowerCase())).catch(() => undefined);
  },
};
