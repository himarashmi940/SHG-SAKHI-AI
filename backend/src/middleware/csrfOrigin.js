import { config } from '../config/env.js'
import { HttpError } from '../utils/httpError.js'

const unsafeMethods = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

export function requireTrustedOrigin(req, res, next) {
  if (unsafeMethods.has(req.method) && req.get('origin') !== config.frontendOrigin) {
    return next(new HttpError(403, 'Request origin is not allowed.', 'ORIGIN_NOT_ALLOWED'))
  }
  return next()
}
