import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.RUN_WORKERS = 'false';

const baseUrl = process.env.TEST_MONGO_URL ?? 'mongodb://127.0.0.1:27017';
const dbName = `library_test_${process.pid}_${Date.now()}`;

beforeAll(async () => {
  await mongoose.connect(`${baseUrl}/${dbName}?replicaSet=rs0&directConnection=true`);
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});
