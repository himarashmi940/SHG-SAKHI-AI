import mongoose from 'mongoose'

const workEvidenceSchema = new mongoose.Schema(
  {
    taskId: { type: mongoose.Schema.Types.ObjectId, ref: 'WorkTask', required: true },
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', required: true },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    quantity: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
    isRework: { type: Boolean, required: true },
  },
  { _id: false, strict: 'throw' },
)

const qualityEvidenceSchema = new mongoose.Schema(
  {
    inspectionId: { type: mongoose.Schema.Types.ObjectId, ref: 'QualityInspection', required: true },
    taskId: { type: mongoose.Schema.Types.ObjectId, ref: 'WorkTask', required: true },
    inspectionReference: { type: String, required: true, trim: true, maxlength: 120 },
    acceptedQuantity: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
    rejectedQuantity: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
  },
  { _id: false, strict: 'throw' },
)

const settlementPaymentSchema = new mongoose.Schema(
  {
    traceId: {
      type: String,
      required: true,
      match: /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    },
    amountMinor: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
    paidAt: { type: Date, required: true },
    paymentMethod: {
      type: String,
      enum: ['cash', 'upi', 'bank_transfer', 'cheque', 'other'],
      required: true,
    },
    transactionReference: { type: String, trim: true, maxlength: 160, default: null },
    evidenceDescription: { type: String, required: true, trim: true, maxlength: 500 },
    actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    recordedAt: { type: Date, required: true },
  },
  { _id: false, strict: 'throw' },
)

const auditEntrySchema = new mongoose.Schema(
  {
    action: {
      type: String,
      enum: ['created', 'approved', 'rejected', 'payment_recorded', 'expired'],
      required: true,
    },
    actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    timestamp: { type: Date, required: true },
    traceId: { type: String, required: true },
    reason: { type: String, trim: true, maxlength: 500, default: null },
  },
  { _id: false, strict: 'throw' },
)

const memberSettlementProposalSchema = new mongoose.Schema(
  {
    shgId: { type: mongoose.Schema.Types.ObjectId, ref: 'Shg', required: true, index: true },
    leaderId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    memberId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    traceId: {
      type: String,
      required: true,
      match: /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    },
    proposedAmountMinor: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
    approvedAmountMinor: {
      type: Number,
      default: null,
      validate: {
        validator: (value) => value === null || (Number.isSafeInteger(value) && value > 0),
        message: 'Approved amount must be a positive whole number of paise.',
      },
    },
    settledAmountMinor: { type: Number, required: true, min: 0, validate: Number.isSafeInteger, default: 0 },
    currency: { type: String, enum: ['INR'], required: true },
    basisDescription: { type: String, required: true, trim: true, maxlength: 1000 },
    reworkTreatment: { type: String, trim: true, maxlength: 500, default: null },
    workEvidence: { type: [workEvidenceSchema], required: true },
    qualityEvidence: { type: [qualityEvidenceSchema], required: true },
    state: {
      type: String,
      enum: ['pending', 'approved', 'partially_settled', 'settled', 'rejected', 'expired'],
      required: true,
      default: 'pending',
    },
    expiresAt: { type: Date, required: true },
    approvedAt: { type: Date, default: null },
    approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    rejectedAt: { type: Date, default: null },
    rejectedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    rejectionReason: { type: String, trim: true, maxlength: 500, default: null },
    payments: { type: [settlementPaymentSchema], default: [] },
    auditHistory: { type: [auditEntrySchema], required: true, default: [] },
  },
  { timestamps: true, strict: 'throw' },
)

memberSettlementProposalSchema.index({ shgId: 1, leaderId: 1, traceId: 1 }, { unique: true })
memberSettlementProposalSchema.index({ shgId: 1, memberId: 1, state: 1, createdAt: -1 })
memberSettlementProposalSchema.index(
  { shgId: 1, 'payments.traceId': 1 },
  { unique: true, partialFilterExpression: { 'payments.traceId': { $exists: true } } },
)

export default mongoose.model('MemberSettlementProposal', memberSettlementProposalSchema)
