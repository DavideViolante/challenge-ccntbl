import mongoose from 'mongoose';
import { config } from './config';
import { createApp } from './app';
import { logger } from './shared/logger';

async function main() {
  await mongoose.connect(config.MONGO_URL);
  const app = createApp();
  const server = app.listen(config.PORT, () => logger.info(`API listening on :${config.PORT}`));

  const shutdown = async () => {
    server.close();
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
