import mongoose from 'mongoose'
import Order from '../models/Order.js'
import OrderProposal from '../models/OrderProposal.js'
import { createOrderRecord, serializeOrder } from '../services/orderService.js'
import { HttpError } from '../utils/httpError.js'
import { parseOrderDeadline } from '../utils/orderValidation.js'
import { tenantFilter, tenantIdFromUser } from '../utils/tenant.js'
import { boundedInteger, onlyKeys, requireObjectBody, requiredString } from '../utils/validation.js'

const proposalTtlMs = 15 * 60 * 1000
const traceIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const proposalFields = ['traceId', 'orderNumber', 'product', 'quantity', 'deadline']

function serializeProposal(proposal) {
  return {
    id: proposal._id.toString(),
    traceId: proposal.traceId,
    state: proposal.state,
    generatedOrderId: (proposal.generatedOrderId ?? proposal._id).toString(),
    order: {
      orderNumber: proposal.order.orderNumber,
      product: proposal.order.product,
      quantity: proposal.order.quantity,
      deadline: proposal.order.deadline ?? null,
    },
    expiresAt: proposal.expiresAt,
    createdAt: proposal.createdAt,
    orderId: proposal.orderId?.toString() ?? null,
  }
}

function orderMatchesProposal(order, proposal) {
  const orderDeadline = order.deadline ? new Date(order.deadline).getTime() : null
  const proposalDeadline = proposal.order.deadline ? new Date(proposal.order.deadline).getTime() : null
  return order
    && order.orderNumber === proposal.order.orderNumber
    && order.product === proposal.order.product
    && order.quantity === proposal.order.quantity
    && orderDeadline === proposalDeadline
}

async function findOwnedProposal(user, proposalId) {
  if (!mongoose.isObjectIdOrHexString(proposalId)) {
    throw new HttpError(400, 'Proposal ID is invalid.', 'INVALID_PROPOSAL_ID')
  }

  const proposal = await OrderProposal.findOne(
    tenantFilter(user, { _id: proposalId, leaderId: user._id }),
  ).lean()
  if (!proposal) throw new HttpError(404, 'The proposal could not be found.', 'PROPOSAL_NOT_FOUND')
  return proposal
}

async function expireProposalIfNeeded(proposal) {
  if (proposal.state !== 'pending' || proposal.expiresAt > new Date()) return proposal

  await OrderProposal.updateOne(
    { _id: proposal._id, shgId: proposal.shgId, leaderId: proposal.leaderId, state: 'pending' },
    { $set: { state: 'expired' } },
  )
  return OrderProposal.findById(proposal._id).lean()
}

function parseProposalBody(body) {
  requireObjectBody(body)
  onlyKeys(body, proposalFields)

  const traceId = requiredString(body.traceId, 'Trace ID', { max: 36 })
  if (!traceIdPattern.test(traceId)) {
    throw new HttpError(400, 'Trace ID must be a UUID.', 'VALIDATION_ERROR')
  }

  const order = {
    orderNumber: body.orderNumber === undefined || body.orderNumber === null
      ? null
      : requiredString(body.orderNumber, 'Order number', { max: 80 }),
    product: requiredString(body.product, 'Product', { max: 200 }),
    quantity: boundedInteger(body.quantity, 'Quantity', {
      min: 1,
      max: Number.MAX_SAFE_INTEGER,
    }),
  }
  const deadline = parseOrderDeadline(body.deadline)
  if (deadline !== undefined) order.deadline = deadline
  return { traceId, order }
}

function sameProposalData(existing, order) {
  const existingDeadline = existing.order.deadline ? new Date(existing.order.deadline).getTime() : null
  const newDeadline = order.deadline ? order.deadline.getTime() : null
  return (order.orderNumber === null || existing.order.orderNumber === order.orderNumber)
    && existing.order.product === order.product
    && existing.order.quantity === order.quantity
    && existingDeadline === newDeadline
}

function existingProposalResponse(proposal, order) {
  if (!sameProposalData(proposal, order)) {
    throw new HttpError(409, 'This trace ID is already associated with a different proposal.', 'PROPOSAL_TRACE_CONFLICT')
  }
  if (proposal.state !== 'pending' || proposal.expiresAt <= new Date()) {
    throw new HttpError(409, 'This proposal can no longer be submitted.', 'PROPOSAL_NOT_PENDING')
  }
  return proposal
}

export async function createOrderProposal(req, res, next) {
  try {
    const { traceId, order } = parseProposalBody(req.body)
    const shgId = tenantIdFromUser(req.user)
    const ownerFilter = { shgId, leaderId: req.user._id, traceId }
    let existing = await OrderProposal.findOne(ownerFilter).lean()
    if (existing) {
      existing = existingProposalResponse(existing, order)
      return res.status(200).json({ proposal: serializeProposal(existing) })
    }

    const generatedOrderId = new mongoose.Types.ObjectId()
    const proposalOrder = {
      ...order,
      orderNumber: order.orderNumber ?? generatedOrderId.toString(),
    }

    let proposal
    try {
      proposal = await OrderProposal.create({
        ...ownerFilter,
        generatedOrderId,
        order: proposalOrder,
        state: 'pending',
        expiresAt: new Date(Date.now() + proposalTtlMs),
      })
    } catch (error) {
      if (error?.code !== 11000) throw error
      existing = await OrderProposal.findOne(ownerFilter).lean()
      if (!existing) throw error
      existing = existingProposalResponse(existing, order)
      return res.status(200).json({ proposal: serializeProposal(existing) })
    }

    return res.status(201).json({ proposal: serializeProposal(proposal) })
  } catch (error) {
    return next(error)
  }
}

export async function getOrderProposal(req, res, next) {
  try {
    let proposal = await findOwnedProposal(req.user, req.params.proposalId)
    proposal = await expireProposalIfNeeded(proposal)
    return res.json({ proposal: serializeProposal(proposal) })
  } catch (error) {
    return next(error)
  }
}

async function markProposalFailed(proposal) {
  await OrderProposal.updateOne(
    { _id: proposal._id, shgId: proposal.shgId, leaderId: proposal.leaderId, state: 'approving' },
    { $set: { state: 'failed' } },
  )
}

async function markProposalConsumed(proposal, order) {
  const consumed = await OrderProposal.findOneAndUpdate(
    {
      _id: proposal._id,
      shgId: proposal.shgId,
      leaderId: proposal.leaderId,
      state: 'approving',
    },
    {
      $set: {
        state: 'consumed',
        orderId: order._id,
        consumedAt: new Date(),
      },
    },
    { new: true },
  ).lean()
  if (consumed) return consumed

  const current = await OrderProposal.findById(proposal._id).lean()
  if (current?.state === 'consumed' && current.orderId?.toString() === order._id.toString()) {
    return current
  }
  throw new HttpError(409, 'The proposal changed while approval was being processed.', 'PROPOSAL_STATE_CHANGED')
}

async function persistApprovedOrder(req, proposal) {
  const orderFilter = tenantFilter(req.user, { sourceProposalId: proposal._id })
  let order = await Order.findOne(orderFilter).lean()
  let created = false

  if (!order) {
    try {
      order = await createOrderRecord({
        shgId: proposal.shgId,
        actorId: req.user._id,
        orderId: proposal.generatedOrderId ?? proposal._id,
        sourceProposalId: proposal._id,
        ...proposal.order,
      })
      created = true
    } catch (error) {
      if (error?.code === 11000) {
        order = await Order.findOne(orderFilter).lean()
        if (!order) {
          await markProposalFailed(proposal)
          throw new HttpError(
            409,
            'An order with this order number already exists in your SHG.',
            'ORDER_NUMBER_CONFLICT',
          )
        }
      } else if (error?.code === 'ORDER_NUMBER_CONFLICT') {
        await markProposalFailed(proposal)
        throw error
      } else {
        throw error
      }
    }
  }

  if (!orderMatchesProposal(order, proposal)) {
    throw new HttpError(409, 'The stored order does not match this proposal.', 'PROPOSAL_ORDER_MISMATCH')
  }

  const consumed = await markProposalConsumed(proposal, order)
  return { order, proposal: consumed, created }
}

export async function approveOrderProposal(req, res, next) {
  try {
    if (req.body !== undefined) {
      requireObjectBody(req.body)
      onlyKeys(req.body, [])
    }

    let proposal = await findOwnedProposal(req.user, req.params.proposalId)
    if (proposal.state === 'pending') {
      const now = new Date()
      if (proposal.expiresAt <= now) {
        await expireProposalIfNeeded(proposal)
        throw new HttpError(410, 'This proposal has expired.', 'PROPOSAL_EXPIRED')
      }

      const claimed = await OrderProposal.findOneAndUpdate(
        {
          _id: proposal._id,
          shgId: proposal.shgId,
          leaderId: req.user._id,
          state: 'pending',
          expiresAt: { $gt: now },
        },
        {
          $set: {
            state: 'approving',
            approvedAt: now,
            approvedBy: req.user._id,
          },
        },
        { new: true },
      ).lean()
      proposal = claimed ?? await OrderProposal.findById(proposal._id).lean()
    }

    if (proposal.state === 'expired') {
      throw new HttpError(410, 'This proposal has expired.', 'PROPOSAL_EXPIRED')
    }
    if (proposal.state === 'consumed') {
      throw new HttpError(409, 'This proposal has already been used.', 'PROPOSAL_ALREADY_CONSUMED')
    }
    if (proposal.state === 'failed') {
      throw new HttpError(409, 'This proposal cannot be approved. Create a new proposal.', 'PROPOSAL_FAILED')
    }
    if (proposal.state !== 'approving' || proposal.approvedBy?.toString() !== req.user._id.toString()) {
      throw new HttpError(409, 'The proposal is not available for approval.', 'PROPOSAL_NOT_APPROVABLE')
    }

    const result = await persistApprovedOrder(req, proposal)
    return res
      .status(result.created ? 201 : 200)
      .json({
        proposal: serializeProposal(result.proposal),
        order: serializeOrder(result.order, { includeAudit: true }),
      })
  } catch (error) {
    return next(error)
  }
}
