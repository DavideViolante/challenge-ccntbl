import { Schema, model, type Types } from 'mongoose';

export const NOTIFICATION_TYPES = ['hold_ready', 'hold_expired', 'due_soon', 'overdue'] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

// One row per (type, entity): the unique key is what guarantees "once per event" across instances.
const notificationSchema = new Schema(
  {
    type: { type: String, enum: NOTIFICATION_TYPES, required: true },
    entityId: { type: String, required: true }, // the loan/hold id
    memberId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    to: { type: String, required: true },
    subject: { type: String, required: true },
    text: { type: String, required: true },
    status: { type: String, enum: ['pending', 'sent', 'failed'], default: 'pending' },
    attempts: { type: Number, default: 0 },
    sentAt: Date,
    lastError: String,
  },
  { timestamps: true },
);

notificationSchema.index({ type: 1, entityId: 1 }, { unique: true });

export interface NotificationDoc {
  _id: Types.ObjectId;
  type: NotificationType;
  entityId: string;
  memberId: Types.ObjectId;
  to: string;
  subject: string;
  text: string;
  status: 'pending' | 'sent' | 'failed';
  attempts: number;
  sentAt?: Date;
}

export const Notification = model<NotificationDoc>('Notification', notificationSchema);
