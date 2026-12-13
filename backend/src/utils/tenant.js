import { HttpError } from './httpError.js'

export function tenantIdFromUser(user) {
  if (!user?.shgId) {
    throw new HttpError(403, 'This account is not associated with an SHG.', 'SHG_REQUIRED')
  }
  return user.shgId
}

export function tenantFilter(user, filter = {}) {
  const shgId = tenantIdFromUser(user)
  return { ...filter, shgId }
}
