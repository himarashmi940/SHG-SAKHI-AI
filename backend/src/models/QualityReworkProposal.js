import mongoose from 'mongoose'

const assignmentSchema = new mongoose.Schema(
  {
    memberId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    quantity: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
  },
  { _id: false, strict: 'throw' },
)

const auditEntrySchema = new mongoose.Schema(
  {
    action: { type: String, enum: ['created', 'approved', 'rejected', 'expired'], required: true },
    actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    timestamp: { type: Date, required: true },
    reason: { type: String, trim: true, maxlength: 500, default: null },
  },
  { _id: false, strict: 'throw' },
)

const qualityReworkProposalSchema = new mongoose.Schema(
  {
    shgId: { type: mongoose.Schema.Types.ObjectId, ref: 'Shg', required: true, index: true },
    leaderId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    traceId: {
      type: String,
      required: true,
      match: /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    },
    inspectionId: { type: mongoose.Schema.Types.ObjectId, ref: 'QualityInspection', required: true },
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', required: true },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    stage: { type: String, trim: true, maxlength: 100, default: '' },
    assignments: { type: [assignmentSchema], required: true },
    state: {
      type: String,
      enum: ['pending', 'approving', 'consumed', 'rejected', 'expired', 'failed'],
      default: 'pending',
      required: true,
    },
    expiresAt: { type: Date, required: true },
    approvedAt: { type: Date, default: null },
    approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    rejectedAt: { type: Date, default: null },
    rejectedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    rejectionReason: { type: String, trim: true, maxlength: 500, default: null },
    consumedAt: { type: Date, default: null },
    taskIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'WorkTask' }],
    auditHistory: { type: [auditEntrySchema], required: true, default: [] },
  },
  { timestamps: true, strict: 'throw' },
)

qualityReworkProposalSchema.index({ shgId: 1, leaderId: 1, traceId: 1 }, { unique: true })
qualityReworkProposalSchema.index(
  { shgId: 1, inspectionId: 1 },
  { unique: true, partialFilterExpression: { state: 'pending' } },
)
qualityReworkProposalSchema.index({ shgId: 1, inspectionId: 1, state: 1 })

export default mongoose.model('QualityReworkProposal', qualityReworkProposalSchema)
