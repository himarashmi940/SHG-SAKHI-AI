import mongoose from 'mongoose'

const defectSchema = new mongoose.Schema(
  {
    category: {
      type: String,
      enum: [
        'stitching_defect',
        'measurement_mismatch',
        'material_defect',
        'colour_mismatch',
        'finishing_defect',
        'damaged_product',
        'packaging_defect',
        'other',
      ],
      required: true,
    },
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

const qualityInspectionSchema = new mongoose.Schema(
  {
    shgId: { type: mongoose.Schema.Types.ObjectId, ref: 'Shg', required: true, index: true },
    leaderId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    traceId: {
      type: String,
      required: true,
      match: /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    },
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', required: true },
    workTaskId: { type: mongoose.Schema.Types.ObjectId, ref: 'WorkTask', default: null },
    previousInspectionId: { type: mongoose.Schema.Types.ObjectId, ref: 'QualityInspection', default: null },
    inspectionReference: { type: String, required: true, trim: true, maxlength: 120 },
    inspectedQuantity: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
    acceptedQuantity: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
    rejectedQuantity: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
    defects: { type: [defectSchema], required: true, default: [] },
    notes: { type: String, trim: true, maxlength: 2000, default: '' },
    inspectorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    inspectionDate: { type: Date, required: true },
    status: {
      type: String,
      enum: ['pending_approval', 'passed', 'rework_required', 'reinspection_required', 'rejected', 'expired'],
      default: 'pending_approval',
      required: true,
    },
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

qualityInspectionSchema.index({ shgId: 1, leaderId: 1, traceId: 1 }, { unique: true })
qualityInspectionSchema.index(
  { shgId: 1, orderId: 1, inspectionReference: 1 },
  { unique: true, name: 'quality_inspection_reference_unique' },
)
qualityInspectionSchema.index(
  { shgId: 1, orderId: 1 },
  { unique: true, partialFilterExpression: { state: 'pending' } },
)
qualityInspectionSchema.index({ shgId: 1, orderId: 1, createdAt: -1 })
qualityInspectionSchema.index({ shgId: 1, previousInspectionId: 1, state: 1 })

export default mongoose.model('QualityInspection', qualityInspectionSchema)
