import { Router } from 'express'
import {
  approveQualityInspection,
  approveQualityReworkProposal,
  createQualityInspection,
  createQualityReworkProposal,
  getQualityInspection,
  getQualityReworkProposal,
  listQualityInspections,
  rejectQualityInspection,
  rejectQualityReworkProposal,
} from '../controllers/qualityInspectionController.js'
import { authenticate } from '../middleware/authenticate.js'
import { authorizeRoles } from '../middleware/authorizeRoles.js'

const router = Router()

router.use(authenticate, authorizeRoles('leader'))
router.post('/', createQualityInspection)
router.get('/', listQualityInspections)
router.get('/rework-proposals/:proposalId', getQualityReworkProposal)
router.post('/rework-proposals/:proposalId/approve', approveQualityReworkProposal)
router.post('/rework-proposals/:proposalId/reject', rejectQualityReworkProposal)
router.get('/:inspectionId', getQualityInspection)
router.post('/:inspectionId/approve', approveQualityInspection)
router.post('/:inspectionId/reject', rejectQualityInspection)
router.post('/:inspectionId/rework-proposals', createQualityReworkProposal)

export default router
