import mongoose from 'mongoose'

const settlementTaskClaimSchema = new mongoose.Schema(
  {
    shgId: { type: mongoose.Schema.Types.ObjectId, ref: 'Shg', required: true, index: true },
    memberId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    taskId: { type: mongoose.Schema.Types.ObjectId, ref: 'WorkTask', required: true },
    proposalId: { type: mongoose.Schema.Types.ObjectId, ref: 'MemberSettlementProposal', required: true },
    active: { type: Boolean, required: true, default: true },
  },
  { timestamps: true, strict: 'throw' },
)

settlementTaskClaimSchema.index(
  { shgId: 1, taskId: 1 },
  { unique: true, partialFilterExpression: { active: true } },
)
settlementTaskClaimSchema.index({ shgId: 1, proposalId: 1 })

export default mongoose.model('SettlementTaskClaim', settlementTaskClaimSchema)
