import { HttpError } from './httpError.js'

export function requireObjectBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'A JSON object body is required.', 'INVALID_BODY')
  }
}

export function onlyKeys(body, allowedKeys) {
  const unexpected = Object.keys(body).filter((key) => !allowedKeys.includes(key))
  if (unexpected.length > 0) {
    throw new HttpError(400, `Unexpected field: ${unexpected[0]}.`, 'VALIDATION_ERROR')
  }
}

export function requiredString(value, field, { min = 1, max = 160, trim = true } = {}) {
  const result = typeof value === 'string' ? (trim ? value.trim() : value) : ''
  if (result.length < min || result.length > max) {
    throw new HttpError(400, `${field} must be between ${min} and ${max} characters.`, 'VALIDATION_ERROR')
  }
  return result
}

export function optionalString(value, field, max = 300) {
  if (value === undefined || value === null || value === '') return ''
  if (typeof value !== 'string' || value.trim().length > max) {
    throw new HttpError(400, `${field} must be at most ${max} characters.`, 'VALIDATION_ERROR')
  }
  return value.trim()
}

export function emailAddress(value) {
  const email = requiredString(value, 'Email', { min: 3, max: 254 }).toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new HttpError(400, 'Enter a valid email address.', 'VALIDATION_ERROR')
  }
  return email
}

export function passwordValue(value) {
  const password = requiredString(value, 'Password', { min: 12, max: 128, trim: false })
  if (!/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/\d/.test(password)) {
    throw new HttpError(400, 'Password must include lowercase, uppercase, and numeric characters.', 'VALIDATION_ERROR')
  }
  return password
}

export function boundedInteger(value, field, { min, max }) {
  const number = typeof value === 'number' ? value : Number.NaN
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new HttpError(400, `${field} must be an integer between ${min} and ${max}.`, 'VALIDATION_ERROR')
  }
  return number
}
