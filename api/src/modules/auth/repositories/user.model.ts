import { Schema, model, type InferSchemaType } from 'mongoose';

export const ROLES = ['member', 'librarian'] as const;
export type Role = (typeof ROLES)[number];

const userSchema = new Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    name: { type: String, trim: true, default: null },
    passwordHash: { type: String, default: null },
    role: { type: String, enum: ROLES, required: true, default: 'member' },
    status: { type: String, enum: ['active', 'deleted'], default: 'active' },
    // Cached wallet balance in cents; the source of truth is the ledger (see wallet module).
    balanceCents: { type: Number, default: 0 },
    // Number of active holds + active loans, used to enforce the 3-item limit atomically.
    activeCount: { type: Number, default: 0 },
  },
  { timestamps: true },
);

export type UserDoc = InferSchemaType<typeof userSchema>;
export const User = model('User', userSchema);
