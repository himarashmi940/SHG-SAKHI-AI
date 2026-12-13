import mongoose from 'mongoose'
import { HttpError } from '../utils/httpError.js'

export function errorHandler(error, req, res, next) {
  if (res.headersSent) return next(error)

  if (error instanceof HttpError) {
    return res.status(error.status).json({ error: { code: error.code, message: error.message } })
  }
  if (error?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: { code: 'INVALID_JSON', message: 'Request body must be valid JSON.' } })
  }
  if (error instanceof mongoose.Error.ValidationError || error instanceof mongoose.Error.CastError) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'The submitted data is invalid.' } })
  }
  if (error?.code === 11000) {
    return res.status(409).json({ error: { code: 'CONFLICT', message: 'An account or record with those details already exists.' } })
  }

  console.error('Unhandled API error:', error)
  return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'An unexpected server error occurred.' } })
}
