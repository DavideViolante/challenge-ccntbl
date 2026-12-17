import { Schema, Types, model } from 'mongoose';

// _id is the sha256 of the opaque token held in the cookie, so a DB leak does not expose live sessions.
const sessionSchema = new Schema(
  {
    _id: { type: String, required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    expiresAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

export interface SessionDoc {
  _id: string;
  userId: Types.ObjectId;
  expiresAt: Date;
}

export const Session = model<SessionDoc>('Session', sessionSchema);
