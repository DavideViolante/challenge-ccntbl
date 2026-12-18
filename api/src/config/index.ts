import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(3000),
  LOG_LEVEL: z.string().default('info'),
  MONGO_URL: z.string().default('mongodb://127.0.0.1:27017/library?replicaSet=rs0&directConnection=true'),
  REDIS_URL: z.string().default('redis://127.0.0.1:6379'),
  SMTP_HOST: z.string().default('127.0.0.1'),
  SMTP_PORT: z.coerce.number().default(1025),
  MAIL_FROM: z.string().default('Royal Library <no-reply@library.local>'),
  WEB_URL: z.string().default('http://localhost:5173'),
  SESSION_TTL_DAYS: z.coerce.number().default(7),
  LIBRARIAN_EMAIL: z.string().default('librarian@library.local'),
  LIBRARIAN_PASSWORD: z.string().default('librarian123'),
  BOOKS_CSV_PATH: z.string().default('../books_sample.csv'),
  EMAIL_RETRY_DELAY_MS: z.coerce.number().default(5000),
  QUEUE_PREFIX: z.string().default('library'),
  API_RATE_LIMIT_MAX: z.coerce.number().default(600),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().default(30),
  AUTH_RATE_LIMIT_WINDOW_SEC: z.coerce.number().default(900),
  LOGIN_MAX_FAILURES: z.coerce.number().default(5),
  LOGIN_LOCKOUT_MINUTES: z.coerce.number().default(15),
  RUN_WORKERS: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return schema.parse(env);
}

export const config = loadConfig();
