import mongoose from 'mongoose'

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    email: { type: String, required: true, lowercase: true, trim: true, maxlength: 254 },
    phone: { type: String, trim: true, maxlength: 30, default: '' },
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, enum: ['leader', 'member', 'platform_admin'], required: true },
    shgId: { type: mongoose.Schema.Types.ObjectId, ref: 'Shg', required: true, index: true },
    accountStatus: { type: String, enum: ['active', 'suspended'], default: 'active', required: true },
    tokenVersion: { type: Number, default: 0, select: false },
  },
  { timestamps: true, strict: 'throw' },
)

userSchema.index({ email: 1 }, { unique: true })
userSchema.index({ shgId: 1, role: 1, accountStatus: 1 })

export default mongoose.model('User', userSchema)
