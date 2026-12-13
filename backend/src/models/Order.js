import mongoose from 'mongoose'

const orderAuditChangeSchema = new mongoose.Schema(
  {
    field: { type: String, required: true, trim: true },
    before: { type: mongoose.Schema.Types.Mixed, default: null },
    after: { type: mongoose.Schema.Types.Mixed, default: null },
  },
  { _id: false, strict: 'throw' },
)

const orderAuditEntrySchema = new mongoose.Schema(
  {
    action: {
      type: String,
      enum: ['created', 'updated', 'status_transition', 'accepted', 'cancelled', 'members_assigned'],
      required: true,
    },
    actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    timestamp: { type: Date, required: true },
    changes: { type: [orderAuditChangeSchema], required: true },
  },
  { _id: false, strict: 'throw' },
)

const orderSchema = new mongoose.Schema(
  {
    shgId: { type: mongoose.Schema.Types.ObjectId, ref: 'Shg', required: true, index: true },
    orderNumber: { type: String, required: true, trim: true, maxlength: 80 },
    product: { type: String, required: true, trim: true, maxlength: 200 },
    quantity: { type: Number, required: true, min: 1 },
    deadline: { type: Date },
    status: {
      type: String,
      enum: ['received', 'accepted', 'in_production', 'quality_check', 'ready', 'completed', 'cancelled'],
      default: 'received',
      required: true,
    },
    assignedMemberIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    sourceProposalId: { type: mongoose.Schema.Types.ObjectId, ref: 'OrderProposal' },
    auditHistory: { type: [orderAuditEntrySchema], default: [] },
  },
  { timestamps: true, strict: 'throw' },
)

orderSchema.index({ shgId: 1, createdAt: -1 })
orderSchema.index({ shgId: 1, orderNumber: 1 }, { unique: true })
orderSchema.index(
  { shgId: 1, sourceProposalId: 1 },
  { unique: true, partialFilterExpression: { sourceProposalId: { $exists: true } } },
)

export default mongoose.model('Order', orderSchema)
