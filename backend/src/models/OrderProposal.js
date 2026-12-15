import mongoose from 'mongoose'

const proposedOrderSchema = new mongoose.Schema(
  {
    orderNumber: { type: String, required: true, trim: true, maxlength: 80 },
    product: { type: String, required: true, trim: true, maxlength: 200 },
    quantity: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
    deadline: { type: Date },
  },
  { _id: false, strict: 'throw' },
)

const orderProposalSchema = new mongoose.Schema(
  {
    shgId: { type: mongoose.Schema.Types.ObjectId, ref: 'Shg', required: true, index: true },
    leaderId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    traceId: { type: String, required: true, match: /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i },
    generatedOrderId: { type: mongoose.Schema.Types.ObjectId, required: true },
    order: { type: proposedOrderSchema, required: true },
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
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'Order' },
  },
  { timestamps: true, strict: 'throw' },
)

orderProposalSchema.index({ shgId: 1, leaderId: 1, traceId: 1 }, { unique: true })
orderProposalSchema.index(
  { generatedOrderId: 1 },
  { unique: true, partialFilterExpression: { generatedOrderId: { $exists: true } } },
)
orderProposalSchema.index({ shgId: 1, state: 1, expiresAt: 1 })

export default mongoose.model('OrderProposal', orderProposalSchema)
