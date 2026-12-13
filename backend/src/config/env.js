import dotenv from 'dotenv'

dotenv.config()

const jwtSecret = process.env.JWT_SECRET ?? ''
const frontendOrigin = process.env.FRONTEND_ORIGIN ?? ''

if (jwtSecret.length < 32 || jwtSecret === 'replace-with-at-least-32-random-characters') {
  throw new Error('JWT_SECRET must be set to at least 32 characters.')
}

const port = Number.parseInt(process.env.PORT ?? '4000', 10)
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be an integer between 1 and 65535.')
}

const trustProxyHops = Number.parseInt(process.env.TRUST_PROXY_HOPS ?? '0', 10)
if (!Number.isInteger(trustProxyHops) || trustProxyHops < 0) {
  throw new Error('TRUST_PROXY_HOPS must be a non-negative integer.')
}

const cookieName = process.env.COOKIE_NAME ?? 'shg_session'
if (!/^[A-Za-z0-9_-]+$/.test(cookieName)) {
  throw new Error('COOKIE_NAME may contain only letters, numbers, underscores, and hyphens.')
}

let parsedOrigin
try {
  parsedOrigin = new URL(frontendOrigin)
} catch {
  throw new Error('FRONTEND_ORIGIN must be an absolute origin URL.')
}

if (parsedOrigin.origin !== frontendOrigin || !['http:', 'https:'].includes(parsedOrigin.protocol)) {
  throw new Error('FRONTEND_ORIGIN must contain only an http(s) origin, without a path.')
}

export const config = Object.freeze({
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port,
  mongoUri: process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27017/shg_sakhi_ai',
  jwtSecret,
  frontendOrigin,
  cookieName,
  trustProxyHops,
})
