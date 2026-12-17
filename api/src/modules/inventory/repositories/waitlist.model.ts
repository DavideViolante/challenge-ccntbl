import { Schema, model, type Types } from 'mongoose';

const waitlistSchema = new Schema(
  {
    memberId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    bookId: { type: Schema.Types.ObjectId, ref: 'Book', required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

waitlistSchema.index({ memberId: 1, bookId: 1 }, { unique: true });
// FIFO order is the _id (ObjectIds are monotonic per process, createdAt breaks ties across them).
waitlistSchema.index({ bookId: 1, _id: 1 });

export interface WaitlistDoc {
  _id: Types.ObjectId;
  memberId: Types.ObjectId;
  bookId: Types.ObjectId;
  createdAt: Date;
}

export const WaitlistEntry = model<WaitlistDoc>('WaitlistEntry', waitlistSchema);
