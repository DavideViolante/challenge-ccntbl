import mongoose from 'mongoose';

/** Builds every index of every registered model (needed for unique constraints to be enforced). */
export async function initModels(): Promise<void> {
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
}
