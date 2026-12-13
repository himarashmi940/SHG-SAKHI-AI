import { Router } from 'express'
import { listWorkTasks, updateOwnTaskProgress } from '../controllers/workTaskController.js'
import { authenticate } from '../middleware/authenticate.js'
import { authorizeRoles } from '../middleware/authorizeRoles.js'

const router = Router()

router.get('/', authenticate, listWorkTasks)
router.patch('/:taskId/progress', authenticate, authorizeRoles('member'), updateOwnTaskProgress)

export default router
