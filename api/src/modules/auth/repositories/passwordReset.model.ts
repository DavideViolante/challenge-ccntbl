import { Schema, Types, model } from 'mongoose';

const passwordResetSchema = new Schema(
  {
    _id: { type: String, required: true }, // sha256 of the emailed token
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    expiresAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

export interface PasswordResetDoc {
  _id: string;
  userId: Types.ObjectId;
  expiresAt: Date;
}

export const PasswordReset = model<PasswordResetDoc>('PasswordReset', passwordResetSchema);
