import { Router } from 'express'
import {
  approveMemberSettlementProposal,
  createMemberSettlementProposal,
  getMemberSettlementProposal,
  getOwnMemberSettlements,
  listMemberSettlementProposals,
  recordMemberSettlementPayment,
  rejectMemberSettlementProposal,
} from '../controllers/memberSettlementController.js'
import { authenticate } from '../middleware/authenticate.js'
import { authorizeRoles } from '../middleware/authorizeRoles.js'

const router = Router()

router.get('/me', authenticate, authorizeRoles('member'), getOwnMemberSettlements)
router.use(authenticate, authorizeRoles('leader'))
router.get('/', listMemberSettlementProposals)
router.post('/', createMemberSettlementProposal)
router.get('/:proposalId', getMemberSettlementProposal)
router.post('/:proposalId/approve', approveMemberSettlementProposal)
router.post('/:proposalId/reject', rejectMemberSettlementProposal)
router.post('/:proposalId/payments', recordMemberSettlementPayment)

export default router
