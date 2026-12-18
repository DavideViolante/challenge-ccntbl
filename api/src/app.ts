import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import pinoHttp from 'pino-http';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { originCheck } from './shared/originCheck';
import { rateLimit } from './shared/rateLimit';
import { config } from './config';
import { logger } from './shared/logger';
import { errorHandler, notFoundHandler } from './shared/errors';
import { authRouter } from './modules/auth/http/auth.routes';
import { catalogueRouter } from './modules/catalogue/http/catalogue.routes';
import { inventoryRouter } from './modules/inventory/http/inventory.routes';
import { walletRouter } from './modules/wallet/http/wallet.routes';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // behind the nginx proxy: req.ip is the real client
  app.use(helmet());
  app.use(
    pinoHttp({
      logger,
      genReqId: (req, res) => {
        const id = (req.headers['x-request-id'] as string) ?? randomUUID();
        res.setHeader('x-request-id', id);
        return id;
      },
    }),
  );
  app.use(express.json({ limit: '10kb' }));
  app.use(cookieParser());
  app.use(originCheck);

  app.get('/health', (_req, res) => {
    const dbUp = mongoose.connection.readyState === 1;
    res.status(dbUp ? 200 : 503).json({ status: dbUp ? 'ok' : 'degraded', db: dbUp });
  });

  // Generous per-IP ceiling for the whole API (about 10 requests per second); /health is exempt.
  app.use(rateLimit('api', 60, () => config.API_RATE_LIMIT_MAX));

  app.use(authRouter);
  app.use(catalogueRouter);
  app.use(walletRouter);
  app.use(inventoryRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
