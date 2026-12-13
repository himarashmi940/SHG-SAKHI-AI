import { createHash, randomBytes } from 'node:crypto'
import bcrypt from 'bcryptjs'
import mongoose from 'mongoose'
import InviteCode from '../models/InviteCode.js'
import Shg from '../models/Shg.js'
import User from '../models/User.js'
import { config } from '../config/env.js'
import { HttpError } from '../utils/httpError.js'
import { createSessionToken } from '../utils/sessionToken.js'
import {
  emailAddress,
  onlyKeys,
  optionalString,
  passwordValue,
  requireObjectBody,
  requiredString,
} from '../utils/validation.js'
import { safeUser } from '../utils/safeUser.js'

const cookieOptions = Object.freeze({
  httpOnly: true,
  secure: config.nodeEnv === 'production',
  sameSite: 'lax',
  path: '/api',
  maxAge: 8 * 60 * 60 * 1000,
})
const dummyPasswordHash = bcrypt.hash(randomBytes(32).toString('hex'), 12)

function setSessionCookie(res, user) {
  res.cookie(config.cookieName, createSessionToken(user), cookieOptions)
}

function clearSessionCookie(res) {
  res.clearCookie(config.cookieName, {
    httpOnly: true,
    secure: config.nodeEnv === 'production',
    sameSite: 'lax',
    path: '/api',
  })
}

function codeDigest(code) {
  return createHash('sha256').update(code).digest('hex')
}

export async function registerLeader(req, res, next) {
  let shg
  try {
    requireObjectBody(req.body)
    onlyKeys(req.body, ['name', 'email', 'phone', 'password', 'shg'])
    requireObjectBody(req.body.shg)
    onlyKeys(req.body.shg, ['name', 'registrationNumber', 'location', 'description'])

    const name = requiredString(req.body.name, 'Name', { max: 120 })
    const email = emailAddress(req.body.email)
    const phone = optionalString(req.body.phone, 'Phone', 30)
    const password = passwordValue(req.body.password)
    const shgName = requiredString(req.body.shg.name, 'SHG name', { max: 160 })
    const location = requiredString(req.body.shg.location, 'Location', { max: 200 })
    const registrationNumber = optionalString(req.body.shg.registrationNumber, 'Registration number', 100)
    const description = optionalString(req.body.shg.description, 'Description', 1000)
    const passwordHash = await bcrypt.hash(password, 12)

    shg = await Shg.create({
      name: shgName,
      location,
      registrationNumber,
      description,
      leaderId: new mongoose.Types.ObjectId(),
    })

    const user = await User.create({
      _id: shg.leaderId,
      name,
      email,
      phone,
      passwordHash,
      role: 'leader',
      shgId: shg._id,
    })

    setSessionCookie(res, user)
    return res.status(201).json({ user: safeUser(user) })
  } catch (error) {
    if (shg) await Shg.deleteOne({ _id: shg._id }).catch((cleanupError) => {
      console.error('Failed to clean up incomplete SHG registration:', cleanupError)
    })
    return next(error)
  }
}

export async function registerMember(req, res, next) {
  let claimedInvite
  try {
    requireObjectBody(req.body)
    onlyKeys(req.body, ['name', 'email', 'phone', 'password', 'inviteCode'])

    const name = requiredString(req.body.name, 'Name', { max: 120 })
    const email = emailAddress(req.body.email)
    const phone = optionalString(req.body.phone, 'Phone', 30)
    const password = passwordValue(req.body.password)
    const inviteCode = requiredString(req.body.inviteCode, 'Invitation code', { min: 30, max: 100 })
    const passwordHash = await bcrypt.hash(password, 12)
    const now = new Date()

    claimedInvite = await InviteCode.findOneAndUpdate(
      {
        codeHash: codeDigest(inviteCode),
        expiresAt: { $gt: now },
        $expr: { $lt: ['$usedCount', '$usageLimit'] },
      },
      { $inc: { usedCount: 1 } },
      { new: true },
    )
    if (!claimedInvite) {
      throw new HttpError(400, 'This invitation code is invalid, expired, or has reached its usage limit.', 'INVALID_INVITE')
    }

    const shg = await Shg.findOne({ _id: claimedInvite.shgId, status: 'active' }).select('_id')
    if (!shg) {
      throw new HttpError(400, 'This invitation is no longer available.', 'INVALID_INVITE')
    }

    const user = await User.create({
      name,
      email,
      phone,
      passwordHash,
      role: 'member',
      shgId: shg._id,
    })

    setSessionCookie(res, user)
    return res.status(201).json({ user: safeUser(user) })
  } catch (error) {
    if (claimedInvite) {
      await InviteCode.updateOne({ _id: claimedInvite._id, usedCount: { $gt: 0 } }, { $inc: { usedCount: -1 } }).catch((rollbackError) => {
        console.error('Failed to restore invitation usage after registration error:', rollbackError)
      })
    }
    return next(error)
  }
}

export async function login(req, res, next) {
  try {
    requireObjectBody(req.body)
    onlyKeys(req.body, ['email', 'password'])
    const email = emailAddress(req.body.email)
    const password = requiredString(req.body.password, 'Password', { min: 1, max: 128, trim: false })
    const user = await User.findOne({ email }).select('+passwordHash +tokenVersion')
    const passwordHash = user?.passwordHash ?? await dummyPasswordHash
    const validPassword = await bcrypt.compare(password, passwordHash)

    if (!user || !validPassword || user.accountStatus !== 'active') {
      throw new HttpError(401, 'Email or password is incorrect.', 'INVALID_CREDENTIALS')
    }

    setSessionCookie(res, user)
    return res.json({ user: safeUser(user) })
  } catch (error) {
    return next(error)
  }
}

export async function logout(req, res, next) {
  try {
    await User.updateOne({ _id: req.user._id }, { $inc: { tokenVersion: 1 } })
    clearSessionCookie(res)
    return res.status(204).end()
  } catch (error) {
    return next(error)
  }
}

export function currentUser(req, res) {
  return res.json({ user: safeUser(req.user) })
}

export { cookieOptions }
