import { Router } from 'express'
import {
  assignOrderMembers,
  createOrder,
  getOrder,
  listOrders,
  updateOrder,
  updateOrderStatus,
} from '../controllers/orderController.js'
import { authenticate } from '../middleware/authenticate.js'
import { authorizeRoles } from '../middleware/authorizeRoles.js'

const router = Router()

router.use(authenticate, authorizeRoles('leader'))
router.post('/', createOrder)
router.get('/', listOrders)
router.get('/:orderId', getOrder)
router.patch('/:orderId', updateOrder)
router.patch('/:orderId/status', updateOrderStatus)
router.patch('/:orderId/assign', assignOrderMembers)

export default router
