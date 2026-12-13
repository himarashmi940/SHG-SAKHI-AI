import { Router } from 'express'
import {
  createCustomerReceivable,
  getCustomerReceivable,
  listCustomerReceivables,
  recordCustomerReceipt,
  voidCustomerReceivable,
} from '../controllers/customerReceivableController.js'
import { authenticate } from '../middleware/authenticate.js'
import { authorizeRoles } from '../middleware/authorizeRoles.js'

const router = Router()

router.use(authenticate, authorizeRoles('leader'))
router.get('/', listCustomerReceivables)
router.post('/', createCustomerReceivable)
router.get('/:receivableId', getCustomerReceivable)
router.post('/:receivableId/receipts', recordCustomerReceipt)
router.post('/:receivableId/void', voidCustomerReceivable)

export default router
