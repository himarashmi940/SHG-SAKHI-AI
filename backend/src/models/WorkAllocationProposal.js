import mongoose from 'mongoose'

const assignmentSchema = new mongoose.Schema(
  {
    memberId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    quantity: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
  },
  { _id: false, strict: 'throw' },
)

const workAllocationProposalSchema = new mongoose.Schema(
  {
    shgId: { type: mongoose.Schema.Types.ObjectId, ref: 'Shg', required: true, index: true },
    leaderId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    traceId: { type: String, required: true, match: /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i },
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', required: true },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    stage: { type: String, trim: true, maxlength: 100, default: '' },
    assignments: { type: [assignmentSchema], required: true },
    state: {
      type: String,
      enum: ['pending', 'approving', 'consumed', 'expired', 'failed'],
      default: 'pending',
      required: true,
    },
    expiresAt: { type: Date, required: true },
    approvedAt: { type: Date },
    approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    consumedAt: { type: Date },
    taskIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'WorkTask' }],
  },
  { timestamps: true, strict: 'throw' },
)

workAllocationProposalSchema.index({ shgId: 1, leaderId: 1, traceId: 1 }, { unique: true })
workAllocationProposalSchema.index({ shgId: 1, state: 1, expiresAt: 1 })

export default mongoose.model('WorkAllocationProposal', workAllocationProposalSchema)
