import mongoose from 'mongoose'

const paymentSchema = new mongoose.Schema(
  {
    shgId: { type: mongoose.Schema.Types.ObjectId, ref: 'Shg', required: true, index: true },
    memberId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'Order' },
    amountMinor: { type: Number, required: true, min: 0 },
    currency: { type: String, required: true, uppercase: true, minlength: 3, maxlength: 3, default: 'INR' },
    status: { type: String, enum: ['pending', 'processing', 'paid', 'failed'], required: true, default: 'pending' },
    paidAt: { type: Date },
  },
  { timestamps: true, strict: 'throw' },
)

paymentSchema.index({ shgId: 1, status: 1 })
paymentSchema.index({ shgId: 1, memberId: 1, createdAt: -1 })

export default mongoose.model('Payment', paymentSchema)
