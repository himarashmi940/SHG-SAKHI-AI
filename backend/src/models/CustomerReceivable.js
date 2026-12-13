import mongoose from 'mongoose'

const receiptSchema = new mongoose.Schema(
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
    evidenceNote: { type: String, trim: true, maxlength: 500, default: null },
    recordedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    recordedAt: { type: Date, required: true },
  },
  { _id: false, strict: 'throw' },
)

const auditEntrySchema = new mongoose.Schema(
  {
    action: { type: String, enum: ['created', 'receipt_recorded', 'voided'], required: true },
    actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    timestamp: { type: Date, required: true },
    traceId: { type: String, required: true },
    reason: { type: String, trim: true, maxlength: 500, default: null },
  },
  { _id: false, strict: 'throw' },
)

const customerReceivableSchema = new mongoose.Schema(
  {
    shgId: { type: mongoose.Schema.Types.ObjectId, ref: 'Shg', required: true, index: true },
    leaderId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    traceId: {
      type: String,
      required: true,
      match: /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    },
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', required: true },
    orderNumber: { type: String, required: true, trim: true, maxlength: 80 },
    product: { type: String, required: true, trim: true, maxlength: 200 },
    invoiceReference: { type: String, required: true, trim: true, maxlength: 120 },
    currency: { type: String, enum: ['INR'], required: true },
    amountDueMinor: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
    amountReceivedMinor: { type: Number, required: true, min: 0, validate: Number.isSafeInteger, default: 0 },
    state: {
      type: String,
      enum: ['pending', 'partially_paid', 'paid', 'voided'],
      required: true,
      default: 'pending',
    },
    receipts: { type: [receiptSchema], default: [] },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    voidedAt: { type: Date, default: null },
    voidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    voidReason: { type: String, trim: true, maxlength: 500, default: null },
    auditHistory: { type: [auditEntrySchema], required: true, default: [] },
  },
  { timestamps: true, strict: 'throw' },
)

customerReceivableSchema.index({ shgId: 1, leaderId: 1, traceId: 1 }, { unique: true })
customerReceivableSchema.index(
  { shgId: 1, invoiceReference: 1 },
  { unique: true, name: 'customer_invoice_reference_unique' },
)
customerReceivableSchema.index(
  { shgId: 1, 'receipts.traceId': 1 },
  { unique: true, partialFilterExpression: { 'receipts.traceId': { $exists: true } } },
)
customerReceivableSchema.index({ shgId: 1, state: 1, createdAt: -1 })

export default mongoose.model('CustomerReceivable', customerReceivableSchema)
