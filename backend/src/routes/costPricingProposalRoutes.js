import { Router } from 'express'
import {
  approveCostPricingProposal,
  createCostPricingProposal,
  getCostPricingProposal,
  listCostPricingProposals,
  rejectCostPricingProposal,
} from '../controllers/costPricingProposalController.js'
import { authenticate } from '../middleware/authenticate.js'
import { authorizeRoles } from '../middleware/authorizeRoles.js'

const router = Router()

router.use(authenticate, authorizeRoles('leader'))
router.post('/', createCostPricingProposal)
router.get('/', listCostPricingProposals)
router.get('/:proposalId', getCostPricingProposal)
router.post('/:proposalId/approve', approveCostPricingProposal)
router.post('/:proposalId/reject', rejectCostPricingProposal)

export default router
