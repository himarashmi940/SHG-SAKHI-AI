import mongoose from 'mongoose'

const inviteCodeSchema = new mongoose.Schema(
  {
    codeHash: { type: String, required: true, unique: true, select: false },
    shgId: { type: mongoose.Schema.Types.ObjectId, ref: 'Shg', required: true, index: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    expiresAt: { type: Date, required: true },
    usageLimit: { type: Number, required: true, min: 1, max: 100 },
    usedCount: { type: Number, required: true, default: 0, min: 0 },
  },
  { timestamps: true, strict: 'throw' },
)

inviteCodeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })
inviteCodeSchema.index({ shgId: 1, createdAt: -1 })

export default mongoose.model('InviteCode', inviteCodeSchema)
