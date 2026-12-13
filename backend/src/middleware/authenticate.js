import User from '../models/User.js'
import { config } from '../config/env.js'
import { HttpError } from '../utils/httpError.js'
import { verifySessionToken } from '../utils/sessionToken.js'

export async function authenticate(req, res, next) {
  try {
    const token = req.cookies?.[config.cookieName]
    if (!token) throw new HttpError(401, 'Authentication is required.', 'AUTHENTICATION_REQUIRED')

    let payload
    try {
      payload = verifySessionToken(token)
    } catch {
      throw new HttpError(401, 'Your session is invalid or has expired. Please sign in again.', 'INVALID_SESSION')
    }

    const user = await User.findById(payload.sub).select('+tokenVersion')
    if (
      !user
      || user.accountStatus !== 'active'
      || user.role !== payload.role
      || user.tokenVersion !== payload.tokenVersion
    ) {
      throw new HttpError(401, 'Your session is no longer active. Please sign in again.', 'INVALID_SESSION')
    }

    req.user = user
    return next()
  } catch (error) {
    return next(error)
  }
}
