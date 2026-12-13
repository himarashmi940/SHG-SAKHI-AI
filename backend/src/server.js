import { createApp } from './app.js'
import { connectDatabase } from './config/db.js'
import { config } from './config/env.js'

await connectDatabase()

const app = createApp()
const server = app.listen(config.port, () => {
  console.info(`SHG SAKHI AI API listening on port ${config.port}.`)
})

async function shutdown(signal) {
  console.info(`${signal} received; shutting down API.`)
  server.close(async (error) => {
    if (error) {
      console.error('HTTP server shutdown failed:', error)
      process.exitCode = 1
    }
    try {
      const mongoose = await import('mongoose')
      await mongoose.default.disconnect()
    } catch (disconnectError) {
      console.error('MongoDB shutdown failed:', disconnectError)
      process.exitCode = 1
    }
  })
}

process.once('SIGINT', () => shutdown('SIGINT'))
process.once('SIGTERM', () => shutdown('SIGTERM'))
