import { HttpError } from '../utils/httpError.js'

export function authorizeRoles(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return next(new HttpError(403, 'You do not have permission to perform this action.', 'FORBIDDEN'))
    }
    return next()
  }
}
