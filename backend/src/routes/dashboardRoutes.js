import { Router } from 'express'
import { getDashboardSummary } from '../controllers/dashboardController.js'
import { getReports } from '../controllers/reportsController.js'
import { authenticate } from '../middleware/authenticate.js'

const router = Router()

router.get('/summary', authenticate, getDashboardSummary)
router.get('/reports', authenticate, getReports)

export default router
