import User from '../models/User.js'
import { tenantFilter } from '../utils/tenant.js'

export async function listMembers(req, res, next) {
  try {
    const members = await User.find(tenantFilter(req.user, { role: 'member', accountStatus: 'active' }))
      .select('name email phone createdAt')
      .sort({ name: 1 })
      .lean()
    return res.json({
      members: members.map((member) => ({
        id: member._id.toString(),
        name: member.name,
        email: member.email,
        phone: member.phone,
        joinedAt: member.createdAt,
      })),
    })
  } catch (error) {
    return next(error)
  }
}
