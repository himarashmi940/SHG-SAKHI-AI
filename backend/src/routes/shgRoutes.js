import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import { createInviteCode, getMyShg, updateMyShg } from '../controllers/shgController.js'
import { listMembers } from '../controllers/memberController.js'
import { authenticate } from '../middleware/authenticate.js'
import { authorizeRoles } from '../middleware/authorizeRoles.js'

const router = Router()
const inviteRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 15,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: { code: 'RATE_LIMITED', message: 'Too many invitation codes have been requested. Try again later.' } },
})

router.use(authenticate)
router.get('/me', getMyShg)
router.put('/me', authorizeRoles('leader'), updateMyShg)
router.get('/me/members', authorizeRoles('leader'), listMembers)
router.post('/invite-codes', authorizeRoles('leader'), inviteRateLimit, createInviteCode)

export default router
