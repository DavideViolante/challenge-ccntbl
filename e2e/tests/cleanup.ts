import { MongoClient } from 'mongodb';

/** Deletes everything the suite created: its members (and all their records) and its books. The seed data is left alone. */
export async function cleanupTestData(mongoUrl: string) {
  const client = await MongoClient.connect(mongoUrl);
  try {
    const db = client.db();
    const users = db.collection('users');
    const ids = (await users.find({ email: /@e2e\.test$/ }, { projection: { _id: 1 } }).toArray()).map((u) => u._id);
    for (const { name } of await db.listCollections().toArray()) {
      if (name === 'users' || name === 'books') continue;
      await db.collection(name).deleteMany({ $or: [{ memberId: { $in: ids } }, { userId: { $in: ids } }] });
    }
    await users.deleteMany({ _id: { $in: ids } });
    await db.collection('books').deleteMany({ isbn: /^E2E-/ });
  } finally {
    await client.close();
  }
}
