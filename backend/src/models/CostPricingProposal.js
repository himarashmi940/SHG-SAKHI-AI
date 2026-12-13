import mongoose from 'mongoose'

const materialLineSchema = new mongoose.Schema(
  {
    item: { type: String, required: true, trim: true, maxlength: 200 },
    unit: { type: String, required: true, trim: true, maxlength: 80 },
    quantity: { type: mongoose.Schema.Types.Decimal128, required: true },
    unitCostMinor: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
    lineCostMinor: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
  },
  { _id: false, strict: 'throw' },
)

const labourLineSchema = new mongoose.Schema(
  {
    description: { type: String, required: true, trim: true, maxlength: 200 },
    hours: { type: mongoose.Schema.Types.Decimal128, required: true },
    hourlyRateMinor: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
    lineCostMinor: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
  },
  { _id: false, strict: 'throw' },
)

const overheadLineSchema = new mongoose.Schema(
  {
    description: { type: String, required: true, trim: true, maxlength: 200 },
    costMinor: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
  },
  { _id: false, strict: 'throw' },
)

const calculationSchema = new mongoose.Schema(
  {
    materialCostMinor: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
    labourCostMinor: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
    overheadCostMinor: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
    totalProductionCostMinor: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
    costPerUnitMinor: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
    suggestedSellingPricePerUnitMinor: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
    expectedTotalRevenueMinor: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
    expectedProfitMinor: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
    profitMarginPercent: { type: String, default: null, match: /^(?:\d+)(?:\.\d{2})$/ },
    roundingRule: { type: String, required: true, maxlength: 200 },
  },
  { _id: false, strict: 'throw' },
)

const auditEntrySchema = new mongoose.Schema(
  {
    action: { type: String, enum: ['created', 'approved', 'rejected'], required: true },
    actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    timestamp: { type: Date, required: true },
    reason: { type: String, trim: true, maxlength: 500, default: null },
  },
  { _id: false, strict: 'throw' },
)

const costPricingProposalSchema = new mongoose.Schema(
  {
    shgId: { type: mongoose.Schema.Types.ObjectId, ref: 'Shg', required: true, index: true },
    leaderId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    traceId: {
      type: String,
      required: true,
      match: /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    },
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', default: null },
    orderNumber: { type: String, trim: true, maxlength: 80, default: null },
    product: { type: String, trim: true, maxlength: 200, default: null },
    quantity: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
    currency: { type: String, enum: ['INR'], required: true },
    materials: { type: [materialLineSchema], required: true },
    labour: { type: [labourLineSchema], required: true },
    overheads: { type: [overheadLineSchema], required: true },
    desiredProfitMarginPercent: { type: mongoose.Schema.Types.Decimal128, required: true },
    calculations: { type: calculationSchema, required: true },
    formulas: { type: [String], required: true },
    state: {
      type: String,
      enum: ['pending', 'approved', 'rejected', 'expired'],
      default: 'pending',
      required: true,
    },
    expiresAt: { type: Date, required: true },
    approvedAt: { type: Date, default: null },
    approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    rejectedAt: { type: Date, default: null },
    rejectedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    rejectionReason: { type: String, trim: true, maxlength: 500, default: null },
    auditHistory: { type: [auditEntrySchema], required: true, default: [] },
  },
  { timestamps: true, strict: 'throw' },
)

costPricingProposalSchema.index({ shgId: 1, leaderId: 1, traceId: 1 }, { unique: true })
costPricingProposalSchema.index({ shgId: 1, state: 1, expiresAt: 1 })
costPricingProposalSchema.index({ shgId: 1, createdAt: -1, _id: -1 })
costPricingProposalSchema.index({ shgId: 1, orderId: 1, createdAt: -1, _id: -1 })

export default mongoose.model('CostPricingProposal', costPricingProposalSchema)
