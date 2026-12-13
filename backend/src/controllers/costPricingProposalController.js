import mongoose from 'mongoose'
import { isDeepStrictEqual } from 'node:util'
import CostPricingProposal from '../models/CostPricingProposal.js'
import Order from '../models/Order.js'
import { calculateCosting } from '../utils/costPricing.js'
import { HttpError } from '../utils/httpError.js'
import { tenantFilter, tenantIdFromUser } from '../utils/tenant.js'
import { boundedInteger, onlyKeys, requireObjectBody, requiredString } from '../utils/validation.js'

const proposalTtlMs = 15 * 60 * 1000
const traceIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const proposalFields = [
  'traceId',
  'orderId',
  'quantity',
  'currency',
  'materials',
  'labour',
  'overheads',
  'desiredProfitMarginPercent',
  'calculations',
]
const historyPageSize = 50
const maxHistoryPageSize = 100
const maxHistoryPage = 100_000

function serializeProposal(proposal) {
  return {
    id: proposal._id.toString(),
    traceId: proposal.traceId,
    state: proposal.state,
    orderId: proposal.orderId?.toString() ?? null,
    orderNumber: proposal.orderNumber ?? null,
    product: proposal.product ?? null,
    quantity: proposal.quantity,
    currency: proposal.currency,
    materials: proposal.materials.map((line) => ({
      item: line.item,
      unit: line.unit,
      quantity: line.quantity.toString(),
      unitCostMinor: line.unitCostMinor,
      lineCostMinor: line.lineCostMinor,
    })),
    labour: proposal.labour.map((line) => ({
      description: line.description,
      hours: line.hours.toString(),
      hourlyRateMinor: line.hourlyRateMinor,
      lineCostMinor: line.lineCostMinor,
    })),
    overheads: proposal.overheads.map((line) => ({
      description: line.description,
      costMinor: line.costMinor,
    })),
    desiredProfitMarginPercent: proposal.desiredProfitMarginPercent.toString(),
    calculations: {
      materialCostMinor: proposal.calculations.materialCostMinor,
      labourCostMinor: proposal.calculations.labourCostMinor,
      overheadCostMinor: proposal.calculations.overheadCostMinor,
      totalProductionCostMinor: proposal.calculations.totalProductionCostMinor,
      costPerUnitMinor: proposal.calculations.costPerUnitMinor,
      suggestedSellingPricePerUnitMinor: proposal.calculations.suggestedSellingPricePerUnitMinor,
      expectedTotalRevenueMinor: proposal.calculations.expectedTotalRevenueMinor,
      expectedProfitMinor: proposal.calculations.expectedProfitMinor,
      profitMarginPercent: proposal.calculations.profitMarginPercent,
      roundingRule: proposal.calculations.roundingRule,
    },
    formulas: proposal.formulas,
    expiresAt: proposal.expiresAt,
    createdAt: proposal.createdAt,
    approvedAt: proposal.approvedAt ?? null,
    approvedBy: proposal.approvedBy?.toString() ?? null,
    rejectedAt: proposal.rejectedAt ?? null,
    rejectedBy: proposal.rejectedBy?.toString() ?? null,
    rejectionReason: proposal.rejectionReason ?? null,
    auditHistory: proposal.auditHistory.map((entry) => ({
      action: entry.action,
      actorId: entry.actorId.toString(),
      timestamp: entry.timestamp,
      reason: entry.reason ?? null,
    })),
  }
}

function costingData(serialized) {
  return {
    orderId: serialized.orderId,
    quantity: serialized.quantity,
    currency: serialized.currency,
    materials: serialized.materials,
    labour: serialized.labour,
    overheads: serialized.overheads,
    desiredProfitMarginPercent: serialized.desiredProfitMarginPercent,
    calculations: serialized.calculations,
  }
}

function parseProposalBody(body) {
  requireObjectBody(body)
  onlyKeys(body, proposalFields)

  const traceId = requiredString(body.traceId, 'Trace ID', { max: 36 })
  if (!traceIdPattern.test(traceId)) {
    throw new HttpError(400, 'Trace ID must be a UUID.', 'VALIDATION_ERROR')
  }
  const orderId = body.orderId === undefined || body.orderId === null
    ? null
    : mongoose.isObjectIdOrHexString(body.orderId)
      ? new mongoose.Types.ObjectId(body.orderId)
      : (() => { throw new HttpError(400, 'Order ID is invalid.', 'VALIDATION_ERROR') })()

  const quantity = boundedInteger(body.quantity, 'Order quantity', { min: 1, max: Number.MAX_SAFE_INTEGER })
  if (!Array.isArray(body.materials)) throw new HttpError(400, 'Materials must be a list.', 'VALIDATION_ERROR')
  body.materials.forEach((line) => {
    requireObjectBody(line)
    onlyKeys(line, ['item', 'unit', 'quantity', 'unitCostMinor'])
  })
  if (!Array.isArray(body.labour)) throw new HttpError(400, 'Labour must be a list.', 'VALIDATION_ERROR')
  body.labour.forEach((line) => {
    requireObjectBody(line)
    onlyKeys(line, ['description', 'hours', 'hourlyRateMinor'])
  })
  if (!Array.isArray(body.overheads)) throw new HttpError(400, 'Overheads must be a list.', 'VALIDATION_ERROR')
  body.overheads.forEach((line) => {
    requireObjectBody(line)
    onlyKeys(line, ['description', 'costMinor'])
  })
  const currency = body.currency
  const normalized = calculateCosting({
    quantity,
    currency,
    materials: body.materials,
    labour: body.labour,
    overheads: body.overheads,
    desiredProfitMarginPercent: body.desiredProfitMarginPercent,
  })

  if (!body.calculations || !isDeepStrictEqual(body.calculations, normalized.calculations)) {
    throw new HttpError(400, 'The submitted calculation does not match the costing inputs.', 'CALCULATION_MISMATCH')
  }

  return {
    traceId,
    orderId,
    quantity,
    currency,
    materials: normalized.materials,
    labour: normalized.labour,
    overheads: normalized.overheads,
    desiredProfitMarginPercent: normalized.desiredProfitMarginPercent,
    calculations: normalized.calculations,
    formulas: normalized.formulas,
  }
}

function sameProposalData(existing, parsed, order) {
  const current = serializeProposal(existing)
  return isDeepStrictEqual(costingData(current), {
    orderId: order?._id.toString() ?? null,
    quantity: parsed.quantity,
    currency: parsed.currency,
    materials: parsed.materials,
    labour: parsed.labour,
    overheads: parsed.overheads,
    desiredProfitMarginPercent: parsed.desiredProfitMarginPercent,
    calculations: parsed.calculations,
  })
}

async function findOwnedProposal(user, proposalId) {
  if (!mongoose.isObjectIdOrHexString(proposalId)) {
    throw new HttpError(400, 'Proposal ID is invalid.', 'INVALID_PROPOSAL_ID')
  }
  const proposal = await CostPricingProposal.findOne(
    tenantFilter(user, { _id: proposalId, leaderId: user._id }),
  ).lean()
  if (!proposal) throw new HttpError(404, 'The proposal could not be found.', 'PROPOSAL_NOT_FOUND')
  return proposal
}

async function expireProposalIfNeeded(proposal) {
  if (proposal.state !== 'pending' || proposal.expiresAt > new Date()) return proposal
  await CostPricingProposal.updateOne(
    { _id: proposal._id, shgId: proposal.shgId, leaderId: proposal.leaderId, state: 'pending' },
    { $set: { state: 'expired' } },
  )
  return CostPricingProposal.findById(proposal._id).lean()
}

export async function createCostPricingProposal(req, res, next) {
  try {
    const parsed = parseProposalBody(req.body)
    const ownerFilter = {
      shgId: tenantIdFromUser(req.user),
      leaderId: req.user._id,
      traceId: parsed.traceId,
    }

    let order = null
    if (parsed.orderId) {
      order = await Order.findOne(tenantFilter(req.user, { _id: parsed.orderId })).lean()
      if (!order) throw new HttpError(404, 'The order could not be found.', 'ORDER_NOT_FOUND')
      if (order.quantity !== parsed.quantity) {
        throw new HttpError(409, 'The costing quantity must match the linked order quantity.', 'ORDER_QUANTITY_MISMATCH')
      }
    }

    let existing = await CostPricingProposal.findOne(ownerFilter).lean()
    if (existing) {
      if (!sameProposalData(existing, parsed, order)) {
        throw new HttpError(409, 'This trace ID is already associated with different costing data.', 'PROPOSAL_TRACE_CONFLICT')
      }
      if (existing.state !== 'pending' || existing.expiresAt <= new Date()) {
        throw new HttpError(409, 'This proposal can no longer be submitted.', 'PROPOSAL_NOT_PENDING')
      }
      return res.status(200).json({ proposal: serializeProposal(existing) })
    }

    let proposal
    try {
      proposal = await CostPricingProposal.create({
        ...ownerFilter,
        orderId: order?._id ?? null,
        orderNumber: order?.orderNumber ?? null,
        product: order?.product ?? null,
        quantity: parsed.quantity,
        currency: parsed.currency,
        materials: parsed.materials.map((line) => ({
          ...line,
          quantity: mongoose.Types.Decimal128.fromString(line.quantity),
        })),
        labour: parsed.labour.map((line) => ({
          ...line,
          hours: mongoose.Types.Decimal128.fromString(line.hours),
        })),
        overheads: parsed.overheads,
        desiredProfitMarginPercent: mongoose.Types.Decimal128.fromString(parsed.desiredProfitMarginPercent),
        calculations: parsed.calculations,
        formulas: parsed.formulas,
        state: 'pending',
        expiresAt: new Date(Date.now() + proposalTtlMs),
        auditHistory: [{ action: 'created', actorId: req.user._id, timestamp: new Date() }],
      })
    } catch (error) {
      if (error?.code !== 11000) throw error
      existing = await CostPricingProposal.findOne(ownerFilter).lean()
      if (!existing) throw error
      if (!sameProposalData(existing, parsed, order)) {
        throw new HttpError(409, 'This trace ID is already associated with different costing data.', 'PROPOSAL_TRACE_CONFLICT')
      }
      return res.status(200).json({ proposal: serializeProposal(existing) })
    }
    return res.status(201).json({ proposal: serializeProposal(proposal) })
  } catch (error) {
    return next(error)
  }
}

export async function getCostPricingProposal(req, res, next) {
  try {
    let proposal = await findOwnedProposal(req.user, req.params.proposalId)
    proposal = await expireProposalIfNeeded(proposal)
    return res.json({ proposal: serializeProposal(proposal) })
  } catch (error) {
    return next(error)
  }
}

export async function listCostPricingProposals(req, res, next) {
  try {
    const filter = {}
    if (req.query.orderId !== undefined) {
      if (!mongoose.isObjectIdOrHexString(req.query.orderId)) {
        throw new HttpError(400, 'Order ID is invalid.', 'INVALID_ORDER_ID')
      }
      filter.orderId = req.query.orderId
    }
    const page = parseHistoryInteger(req.query.page, 'Page', 1, maxHistoryPage)
    const limit = parseHistoryInteger(req.query.limit, 'Page size', historyPageSize, maxHistoryPageSize)
    const rows = await CostPricingProposal.find(tenantFilter(req.user, filter))
      .select('_id orderId orderNumber product quantity state createdAt')
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit + 1)
      .lean()
    const hasMore = rows.length > limit
    if (hasMore) rows.pop()
    return res.json({
      proposals: rows.map((proposal) => ({
        id: proposal._id.toString(),
        orderId: proposal.orderId?.toString() ?? null,
        orderNumber: proposal.orderNumber ?? null,
        product: proposal.product ?? null,
        quantity: proposal.quantity,
        state: proposal.state,
        createdAt: proposal.createdAt,
      })),
      pagination: { page, limit, hasMore },
    })
  } catch (error) {
    return next(error)
  }
}

function parseHistoryInteger(value, field, defaultValue, max) {
  if (value === undefined) return defaultValue
  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    throw new HttpError(400, `${field} must be a positive integer.`, 'VALIDATION_ERROR')
  }
  return boundedInteger(Number(value), field, { min: 1, max })
}

async function transitionProposal(req, res, next, targetState) {
  try {
    let proposal = await findOwnedProposal(req.user, req.params.proposalId)
    if (proposal.state === targetState) {
      const actorId = targetState === 'approved' ? proposal.approvedBy : proposal.rejectedBy
      if (actorId?.toString() === req.user._id.toString()) {
        return res.json({ proposal: serializeProposal(proposal) })
      }
    }
    if (proposal.state === 'pending' && proposal.expiresAt <= new Date()) {
      proposal = await expireProposalIfNeeded(proposal)
      throw new HttpError(410, 'This costing proposal has expired.', 'PROPOSAL_EXPIRED')
    }
    if (proposal.state === 'expired') {
      throw new HttpError(410, 'This costing proposal has expired.', 'PROPOSAL_EXPIRED')
    }
    if (proposal.state !== 'pending') {
      throw new HttpError(409, 'This proposal has already been decided.', 'PROPOSAL_ALREADY_DECIDED')
    }

    const now = new Date()
    const update = targetState === 'approved'
      ? {
        $set: { state: 'approved', approvedAt: now, approvedBy: req.user._id },
        $push: { auditHistory: { action: 'approved', actorId: req.user._id, timestamp: now } },
      }
      : {
        $set: {
          state: 'rejected',
          rejectedAt: now,
          rejectedBy: req.user._id,
          rejectionReason: req.body.reason ?? null,
        },
        $push: {
          auditHistory: {
            action: 'rejected',
            actorId: req.user._id,
            timestamp: now,
            reason: req.body.reason ?? null,
          },
        },
      }
    const updated = await CostPricingProposal.findOneAndUpdate(
      {
        _id: proposal._id,
        shgId: proposal.shgId,
        leaderId: req.user._id,
        state: 'pending',
        expiresAt: { $gt: now },
      },
      update,
      { new: true },
    ).lean()
    if (updated) return res.json({ proposal: serializeProposal(updated) })

    proposal = await CostPricingProposal.findById(proposal._id).lean()
    if (proposal?.state === targetState) {
      const actorId = targetState === 'approved' ? proposal.approvedBy : proposal.rejectedBy
      if (actorId?.toString() === req.user._id.toString()) {
        return res.json({ proposal: serializeProposal(proposal) })
      }
    }
    if (proposal?.state === 'pending' && proposal.expiresAt <= new Date()) {
      await expireProposalIfNeeded(proposal)
      throw new HttpError(410, 'This costing proposal has expired.', 'PROPOSAL_EXPIRED')
    }
    throw new HttpError(409, 'The proposal changed while the decision was being saved.', 'PROPOSAL_STATE_CHANGED')
  } catch (error) {
    return next(error)
  }
}

export async function approveCostPricingProposal(req, res, next) {
  try {
    requireObjectBody(req.body)
    onlyKeys(req.body, [])
  } catch (error) {
    return next(error)
  }
  return transitionProposal(req, res, next, 'approved')
}

export async function rejectCostPricingProposal(req, res, next) {
  try {
    requireObjectBody(req.body)
    onlyKeys(req.body, ['reason'])
    if (req.body.reason !== undefined) {
      req.body.reason = requiredString(req.body.reason, 'Rejection reason', { max: 500 })
    }
  } catch (error) {
    return next(error)
  }
  return transitionProposal(req, res, next, 'rejected')
}
