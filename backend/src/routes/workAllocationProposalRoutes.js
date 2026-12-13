import { Router } from 'express'
import {
  approveWorkAllocationProposal,
  createWorkAllocationProposal,
  getWorkAllocationProposal,
} from '../controllers/workAllocationProposalController.js'
import { authenticate } from '../middleware/authenticate.js'
import { authorizeRoles } from '../middleware/authorizeRoles.js'

const router = Router()

router.use(authenticate, authorizeRoles('leader'))
router.post('/', createWorkAllocationProposal)
router.get('/:proposalId', getWorkAllocationProposal)
router.post('/:proposalId/approve', approveWorkAllocationProposal)

export default router
