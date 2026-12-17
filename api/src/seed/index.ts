import mongoose from 'mongoose';
import { config } from '../config';
import { logger } from '../shared/logger';
import { initModels } from '../shared/db';
import { seedLibrarian } from './librarian';

async function main() {
  await mongoose.connect(config.MONGO_URL);
  await initModels();
  await seedLibrarian();
  logger.info('seed complete');
  await mongoose.disconnect();
}

main().catch((err) => {
  logger.error({ err }, 'seed failed');
  process.exit(1);
});
