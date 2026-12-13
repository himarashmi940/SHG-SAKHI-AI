import { Router } from 'express'
import {
  approveOrderProposal,
  createOrderProposal,
  getOrderProposal,
} from '../controllers/orderProposalController.js'
import { authenticate } from '../middleware/authenticate.js'
import { authorizeRoles } from '../middleware/authorizeRoles.js'

const router = Router()

router.use(authenticate, authorizeRoles('leader'))
router.post('/', createOrderProposal)
router.get('/:proposalId', getOrderProposal)
router.post('/:proposalId/approve', approveOrderProposal)

export default router
