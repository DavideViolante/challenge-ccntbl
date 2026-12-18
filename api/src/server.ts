import mongoose from 'mongoose';
import { config } from './config';
import { createApp } from './app';
import { logger } from './shared/logger';
import { initModels } from './shared/db';
import { registerEventHandlers } from './jobs/handlers';
import { closeQueues, scheduleDailySweep } from './jobs/queues';
import { startWorkers } from './jobs/workers';
import { closeRateLimiter } from './shared/rateLimit';

async function main() {
  await mongoose.connect(config.MONGO_URL);
  await initModels();
  registerEventHandlers();
  const workers = config.RUN_WORKERS ? startWorkers() : undefined;
  if (workers) await scheduleDailySweep();
  const app = createApp();
  const server = app.listen(config.PORT, () => logger.info(`API listening on :${config.PORT}`));

  const shutdown = async () => {
    server.close();
    await workers?.close();
    await closeQueues();
    await closeRateLimiter();
    await mongoose.disconnect();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err) => {
  logger.error({ err }, 'fatal startup error');
  process.exit(1);
});
