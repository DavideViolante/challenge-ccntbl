import mongoose from 'mongoose';
import { initModels } from '../src/shared/db';

process.env.NODE_ENV = 'test';
process.env.RUN_WORKERS = 'false';
process.env.QUEUE_PREFIX = `test-${process.pid}-${Date.now()}`;
process.env.EMAIL_RETRY_DELAY_MS = '50';

const baseUrl = process.env.TEST_MONGO_URL ?? 'mongodb://127.0.0.1:27017';
const dbName = `library_test_${process.pid}_${Date.now()}`;

beforeAll(async () => {
  await mongoose.connect(`${baseUrl}/${dbName}?replicaSet=rs0&directConnection=true`);
  await initModels();
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});
