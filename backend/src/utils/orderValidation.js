import { HttpError } from './httpError.js'

export function parseOrderDeadline(value, { allowNull = false } = {}) {
  if (value === undefined || (allowNull && value === null)) return value

  const deadlineValue = typeof value === 'string' ? value.trim() : ''
  const isoDate = /^(\d{4}-\d{2}-\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2}))?$/
  const match = deadlineValue.match(isoDate)
  const deadline = new Date(deadlineValue)
  const calendarDate = match ? new Date(`${match[1]}T00:00:00.000Z`) : null

  if (
    !match
    || Number.isNaN(deadline.getTime())
    || !calendarDate
    || Number.isNaN(calendarDate.getTime())
    || calendarDate.toISOString().slice(0, 10) !== match[1]
  ) {
    throw new HttpError(400, 'Deadline must be a valid ISO 8601 date or date-time.', 'VALIDATION_ERROR')
  }

  return deadline
}
