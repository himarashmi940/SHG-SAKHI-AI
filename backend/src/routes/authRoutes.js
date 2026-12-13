import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import { authenticate } from '../middleware/authenticate.js'
import { currentUser, login, logout, registerLeader, registerMember } from '../controllers/authController.js'

const router = Router()
const authRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: { code: 'RATE_LIMITED', message: 'Too many authentication attempts. Try again later.' } },
})

router.post('/register/leader', authRateLimit, registerLeader)
router.post('/register/member', authRateLimit, registerMember)
router.post('/login', authRateLimit, login)
router.post('/logout', authenticate, logout)
router.get('/me', authenticate, currentUser)

export default router
