import mongoose from 'mongoose'

const workTaskSchema = new mongoose.Schema(
  {
    shgId: { type: mongoose.Schema.Types.ObjectId, ref: 'Shg', required: true, index: true },
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'Order' },
    allocationProposalId: { type: mongoose.Schema.Types.ObjectId, ref: 'WorkAllocationProposal' },
    qualityReworkProposalId: { type: mongoose.Schema.Types.ObjectId, ref: 'QualityReworkProposal' },
    assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    assignedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    stage: { type: String, trim: true, maxlength: 100, default: '' },
    quantity: { type: Number, min: 1, validate: Number.isSafeInteger, default: 1, required: true },
    status: { type: String, enum: ['assigned', 'in_progress', 'quality_check', 'completed'], default: 'assigned', required: true },
    progress: { type: Number, min: 0, max: 100, default: 0, required: true },
    dueAt: { type: Date },
    auditHistory: {
      type: [{
        action: { type: String, enum: ['created', 'progress_updated'], required: true },
        actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
        timestamp: { type: Date, required: true },
        changes: {
          type: [{
            field: { type: String, required: true },
            before: { type: mongoose.Schema.Types.Mixed, default: null },
            after: { type: mongoose.Schema.Types.Mixed, default: null },
          }],
          default: [],
        },
      }],
      default: [],
    },
  },
  { timestamps: true, strict: 'throw' },
)

workTaskSchema.index({ shgId: 1, assignedTo: 1, status: 1 })
workTaskSchema.index({ shgId: 1, updatedAt: -1 })
workTaskSchema.index(
  { shgId: 1, allocationProposalId: 1, assignedTo: 1 },
  { unique: true, partialFilterExpression: { allocationProposalId: { $exists: true } } },
)
workTaskSchema.index(
  { shgId: 1, qualityReworkProposalId: 1, assignedTo: 1 },
  { unique: true, partialFilterExpression: { qualityReworkProposalId: { $exists: true } } },
)

export default mongoose.model('WorkTask', workTaskSchema)
