import jwt from 'jsonwebtoken'
import { config } from '../config/env.js'

const issuer = 'shg-sakhi-ai-api'
const audience = 'shg-sakhi-ai-web'

export function createSessionToken(user) {
  return jwt.sign(
    { role: user.role, tokenVersion: user.tokenVersion },
    config.jwtSecret,
    {
      algorithm: 'HS256',
      subject: user.id ?? user._id.toString(),
      issuer,
      audience,
      expiresIn: '8h',
    },
  )
}

export function verifySessionToken(token) {
  return jwt.verify(token, config.jwtSecret, {
    algorithms: ['HS256'],
    issuer,
    audience,
  })
}
