import mongoose from 'mongoose'

const shgSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 160 },
    registrationNumber: { type: String, trim: true, maxlength: 100, default: '' },
    location: { type: String, required: true, trim: true, maxlength: 200 },
    description: { type: String, trim: true, maxlength: 1000, default: '' },
    leaderId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    status: { type: String, enum: ['active', 'suspended'], default: 'active', required: true },
  },
  { timestamps: true, strict: 'throw' },
)

export default mongoose.model('Shg', shgSchema)
