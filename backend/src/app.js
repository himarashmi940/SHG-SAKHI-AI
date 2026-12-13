import cors from 'cors'
import cookieParser from 'cookie-parser'
import express from 'express'
import helmet from 'helmet'
import { config } from './config/env.js'
import { requireTrustedOrigin } from './middleware/csrfOrigin.js'
import { errorHandler } from './middleware/errorHandler.js'
import authRoutes from './routes/authRoutes.js'
import dashboardRoutes from './routes/dashboardRoutes.js'
import orderRoutes from './routes/orderRoutes.js'
import orderProposalRoutes from './routes/orderProposalRoutes.js'
import costPricingProposalRoutes from './routes/costPricingProposalRoutes.js'
import customerReceivableRoutes from './routes/customerReceivableRoutes.js'
import memberSettlementRoutes from './routes/memberSettlementRoutes.js'
import qualityInspectionRoutes from './routes/qualityInspectionRoutes.js'
import shgRoutes from './routes/shgRoutes.js'
import workTaskRoutes from './routes/workTaskRoutes.js'
import workAllocationProposalRoutes from './routes/workAllocationProposalRoutes.js'

export function createApp() {
  const app = express()
  app.disable('x-powered-by')
  app.set('trust proxy', config.trustProxyHops || false)
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        styleSrcAttr: ["'unsafe-inline'"],
      },
    },
  }))
  app.use(cors({
    origin: config.frontendOrigin,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type'],
  }))
  app.use(express.json({ limit: '32kb', strict: true }))
  app.use(cookieParser())
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store')
    next()
  })
  app.use('/api', requireTrustedOrigin)

  app.get('/health', (req, res) => res.json({ status: 'ok' }))
  app.use('/api/auth', authRoutes)
  app.use('/api/shgs', shgRoutes)
  app.use('/api/dashboard', dashboardRoutes)
  app.use('/api/orders', orderRoutes)
  app.use('/api/order-proposals', orderProposalRoutes)
  app.use('/api/cost-pricing-proposals', costPricingProposalRoutes)
  app.use('/api/customer-receivables', customerReceivableRoutes)
  app.use('/api/member-settlements', memberSettlementRoutes)
  app.use('/api/quality-inspections', qualityInspectionRoutes)
  app.use('/api/work-tasks', workTaskRoutes)
  app.use('/api/work-allocation-proposals', workAllocationProposalRoutes)
  app.use((req, res) => res.status(404).json({
    error: { code: 'NOT_FOUND', message: 'This API endpoint does not exist.' },
  }))
  app.use(errorHandler)
  return app
}
