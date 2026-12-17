import { Schema, model, Document, Types } from 'mongoose';

export interface IPushSubscription extends Document {
  tenantId?: Types.ObjectId | null;
  adminId?: Types.ObjectId | null;
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  userAgent?: string;
  isActive: boolean;
  lastUsedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const pushSubscriptionSchema = new Schema<IPushSubscription>(
  {
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', default: null, index: true },
    adminId: { type: Schema.Types.ObjectId, ref: 'Admin', default: null, index: true },
    endpoint: { type: String, required: true, unique: true },
    keys: {
      p256dh: { type: String, required: true },
      auth: { type: String, required: true },
    },
    userAgent: { type: String, default: '' },
    isActive: { type: Boolean, default: true, index: true },
    lastUsedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

export default model<IPushSubscription>('PushSubscription', pushSubscriptionSchema);
