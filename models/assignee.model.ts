import mongoose, { Schema, Document, Types } from "mongoose";

export interface IAssignee extends Document {
  tenantId?: Types.ObjectId | null;
  name: string;
  isActive?: boolean;
  projectIds?: Types.ObjectId[];
  minBudgetLakhs?: number;
  maxBudgetLakhs?: number;
  lastAssignedAt?: Date | null;
  createdAt?: Date;
}

const AssigneeSchema = new Schema<IAssignee>(
  {
    tenantId: { type: Schema.Types.ObjectId, ref: "Tenant", default: null, index: true },
    name: { type: String, required: true, trim: true },
    isActive: { type: Boolean, default: true, index: true },
    projectIds: [{ type: Schema.Types.ObjectId, ref: "Project" }],
    minBudgetLakhs: { type: Number, default: 0 },
    maxBudgetLakhs: { type: Number, default: 0 },
    lastAssignedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

AssigneeSchema.index(
  { tenantId: 1, name: 1 },
  { unique: true, collation: { locale: "en", strength: 2 } }
);

export default mongoose.model<IAssignee>("Assignee", AssigneeSchema);
