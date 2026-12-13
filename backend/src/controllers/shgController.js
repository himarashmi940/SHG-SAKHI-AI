import { randomBytes, createHash } from 'node:crypto'
import InviteCode from '../models/InviteCode.js'
import Shg from '../models/Shg.js'
import { HttpError } from '../utils/httpError.js'
import { tenantIdFromUser } from '../utils/tenant.js'
import { boundedInteger, onlyKeys, optionalString, requireObjectBody, requiredString } from '../utils/validation.js'

function shgResponse(shg) {
  return {
    id: shg._id.toString(),
    name: shg.name,
    registrationNumber: shg.registrationNumber,
    location: shg.location,
    description: shg.description,
    createdAt: shg.createdAt,
    updatedAt: shg.updatedAt,
  }
}

export async function getMyShg(req, res, next) {
  try {
    const shg = await Shg.findOne({ _id: tenantIdFromUser(req.user), status: 'active' })
      .select('name registrationNumber location description createdAt updatedAt')
      .lean()
    if (!shg) throw new HttpError(404, 'The SHG profile could not be found.', 'SHG_NOT_FOUND')
    return res.json({ shg: shgResponse(shg) })
  } catch (error) {
    return next(error)
  }
}

export async function updateMyShg(req, res, next) {
  try {
    requireObjectBody(req.body)
    onlyKeys(req.body, ['name', 'registrationNumber', 'location', 'description'])
    const updates = {}
    if (Object.hasOwn(req.body, 'name')) updates.name = requiredString(req.body.name, 'SHG name', { max: 160 })
    if (Object.hasOwn(req.body, 'registrationNumber')) {
      updates.registrationNumber = optionalString(req.body.registrationNumber, 'Registration number', 100)
    }
    if (Object.hasOwn(req.body, 'location')) updates.location = requiredString(req.body.location, 'Location', { max: 200 })
    if (Object.hasOwn(req.body, 'description')) updates.description = optionalString(req.body.description, 'Description', 1000)
    if (Object.keys(updates).length === 0) throw new HttpError(400, 'At least one SHG field must be provided.', 'VALIDATION_ERROR')

    const shg = await Shg.findOneAndUpdate(
      { _id: tenantIdFromUser(req.user), leaderId: req.user._id, status: 'active' },
      { $set: updates },
      { new: true, runValidators: true },
    ).select('name registrationNumber location description createdAt updatedAt')
    if (!shg) throw new HttpError(404, 'The SHG profile could not be found.', 'SHG_NOT_FOUND')
    return res.json({ shg: shgResponse(shg) })
  } catch (error) {
    return next(error)
  }
}

export async function createInviteCode(req, res, next) {
  try {
    requireObjectBody(req.body)
    onlyKeys(req.body, ['expiresInDays', 'usageLimit'])
    const expiresInDays = req.body.expiresInDays === undefined
      ? 7
      : boundedInteger(req.body.expiresInDays, 'Expiration days', { min: 1, max: 30 })
    const usageLimit = req.body.usageLimit === undefined
      ? 1
      : boundedInteger(req.body.usageLimit, 'Usage limit', { min: 1, max: 100 })

    const code = randomBytes(32).toString('base64url')
    const expiresAt = new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000)
    await InviteCode.create({
      codeHash: createHash('sha256').update(code).digest('hex'),
      shgId: tenantIdFromUser(req.user),
      createdBy: req.user._id,
      expiresAt,
      usageLimit,
    })

    return res.status(201).json({ inviteCode: { code, expiresAt, usageLimit } })
  } catch (error) {
    return next(error)
  }
}
