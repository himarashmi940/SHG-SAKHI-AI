import mongoose from 'mongoose'
import Order from '../models/Order.js'
import User from '../models/User.js'
import WorkAllocationProposal from '../models/WorkAllocationProposal.js'
import WorkTask from '../models/WorkTask.js'
import { HttpError } from '../utils/httpError.js'
import { tenantFilter, tenantIdFromUser } from '../utils/tenant.js'
import { boundedInteger, onlyKeys, requireObjectBody, requiredString } from '../utils/validation.js'

const proposalTtlMs = 15 * 60 * 1000
const traceIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function serializeProposal(proposal) {
  return {
    id: proposal._id.toString(),
    traceId: proposal.traceId,
    state: proposal.state,
    orderId: proposal.orderId.toString(),
    title: proposal.title,
    stage: proposal.stage,
    assignments: proposal.assignments.map((assignment) => ({
      memberId: assignment.memberId.toString(),
      quantity: assignment.quantity,
    })),
    expiresAt: proposal.expiresAt,
    createdAt: proposal.createdAt,
    taskIds: (proposal.taskIds ?? []).map((taskId) => taskId.toString()),
  }
}

async function findOwnedProposal(user, proposalId) {
  if (!mongoose.isObjectIdOrHexString(proposalId)) {
    throw new HttpError(400, 'Proposal ID is invalid.', 'INVALID_PROPOSAL_ID')
  }
  const proposal = await WorkAllocationProposal.findOne(
    tenantFilter(user, { _id: proposalId, leaderId: user._id }),
  ).lean()
  if (!proposal) throw new HttpError(404, 'The proposal could not be found.', 'PROPOSAL_NOT_FOUND')
  return proposal
}

async function expireProposalIfNeeded(proposal) {
  if (proposal.state !== 'pending' || proposal.expiresAt > new Date()) return proposal
  await WorkAllocationProposal.updateOne(
    { _id: proposal._id, shgId: proposal.shgId, leaderId: proposal.leaderId, state: 'pending' },
    { $set: { state: 'expired' } },
  )
  return WorkAllocationProposal.findById(proposal._id).lean()
}

function parseProposalBody(body) {
  requireObjectBody(body)
  onlyKeys(body, ['traceId', 'orderId', 'title', 'stage', 'assignments'])

  const traceId = requiredString(body.traceId, 'Trace ID', { max: 36 })
  if (!traceIdPattern.test(traceId)) throw new HttpError(400, 'Trace ID must be a UUID.', 'VALIDATION_ERROR')
  if (!mongoose.isObjectIdOrHexString(body.orderId)) throw new HttpError(400, 'Order ID is invalid.', 'VALIDATION_ERROR')
  const title = requiredString(body.title, 'Task title', { max: 200 })
  const stage = body.stage === undefined ? '' : requiredString(body.stage, 'Task stage', { max: 100 })
  if (!Array.isArray(body.assignments) || body.assignments.length === 0) {
    throw new HttpError(400, 'At least one member assignment is required.', 'VALIDATION_ERROR')
  }

  const assignments = body.assignments.map((assignment) => {
    requireObjectBody(assignment)
    onlyKeys(assignment, ['memberId', 'quantity'])
    if (!mongoose.isObjectIdOrHexString(assignment.memberId)) {
      throw new HttpError(400, 'A member ID is invalid.', 'INVALID_ASSIGNED_MEMBERS')
    }
    return {
      memberId: new mongoose.Types.ObjectId(assignment.memberId),
      quantity: boundedInteger(assignment.quantity, 'Assigned quantity', { min: 1, max: Number.MAX_SAFE_INTEGER }),
    }
  })

  const normalized = assignments.map((assignment) => assignment.memberId.toString())
  if (new Set(normalized).size !== normalized.length) {
    throw new HttpError(400, 'Duplicate member assignments are not allowed.', 'DUPLICATE_ASSIGNED_MEMBERS')
  }
  return { traceId, orderId: new mongoose.Types.ObjectId(body.orderId), title, stage, assignments }
}

function sameProposalData(existing, parsed) {
  if (existing.orderId.toString() !== parsed.orderId.toString() || existing.title !== parsed.title || existing.stage !== parsed.stage) return false
  if (existing.assignments.length !== parsed.assignments.length) return false
  const existingAssignments = new Map(existing.assignments.map((assignment) => [assignment.memberId.toString(), assignment.quantity]))
  return parsed.assignments.every((assignment) => (
    existingAssignments.get(assignment.memberId.toString()) === assignment.quantity
  ))
}

async function validateProposalData(req, parsed) {
  const shgId = tenantIdFromUser(req.user)
  const order = await Order.findOne(tenantFilter(req.user, { _id: parsed.orderId })).lean()
  if (!order) throw new HttpError(404, 'The order could not be found.', 'ORDER_NOT_FOUND')
  if (['completed', 'cancelled'].includes(order.status)) {
    throw new HttpError(409, 'Work cannot be allocated to a terminal order.', 'INVALID_WORK_ALLOCATION')
  }

  const memberIds = parsed.assignments.map((assignment) => assignment.memberId)
  const eligibleMembers = await User.find(
    tenantFilter(req.user, {
      _id: { $in: memberIds },
      role: 'member',
      accountStatus: 'active',
    }),
  ).select('_id').lean()
  if (eligibleMembers.length !== memberIds.length) {
    throw new HttpError(400, 'One or more assignments contain an unavailable member.', 'INVALID_ASSIGNED_MEMBERS')
  }

  const proposedTotal = parsed.assignments.reduce((total, assignment) => total + assignment.quantity, 0)
  if (!Number.isSafeInteger(proposedTotal) || proposedTotal > order.quantity) {
    throw new HttpError(409, 'The proposed quantities exceed the order quantity.', 'WORK_ALLOCATION_OVER_ORDER_QUANTITY')
  }

  const existingTasks = await WorkTask.find(
    tenantFilter(req.user, { orderId: parsed.orderId }),
  ).select('quantity').lean()
  const existingTotal = existingTasks.reduce((total, task) => total + (task.quantity ?? 1), 0)
  if (existingTotal + proposedTotal > order.quantity) {
    throw new HttpError(409, 'The proposal would over-allocate the order quantity.', 'WORK_ALLOCATION_OVER_ORDER_QUANTITY')
  }
  return { shgId, order }
}

export async function createWorkAllocationProposal(req, res, next) {
  try {
    const parsed = parseProposalBody(req.body)
    await validateProposalData(req, parsed)
    const ownerFilter = {
      shgId: tenantIdFromUser(req.user),
      leaderId: req.user._id,
      traceId: parsed.traceId,
    }

    let existing = await WorkAllocationProposal.findOne(ownerFilter).lean()
    if (existing) {
      if (!sameProposalData(existing, parsed)) {
        throw new HttpError(409, 'This trace ID is already associated with a different proposal.', 'PROPOSAL_TRACE_CONFLICT')
      }
      if (existing.state !== 'pending' || existing.expiresAt <= new Date()) {
        throw new HttpError(409, 'This proposal can no longer be submitted.', 'PROPOSAL_NOT_PENDING')
      }
      return res.status(200).json({ proposal: serializeProposal(existing) })
    }

    let proposal
    try {
      proposal = await WorkAllocationProposal.create({
        ...ownerFilter,
        orderId: parsed.orderId,
        title: parsed.title,
        stage: parsed.stage,
        assignments: parsed.assignments,
        state: 'pending',
        expiresAt: new Date(Date.now() + proposalTtlMs),
      })
    } catch (error) {
      if (error?.code !== 11000) throw error
      existing = await WorkAllocationProposal.findOne(ownerFilter).lean()
      if (!existing) throw error
      if (!sameProposalData(existing, parsed)) {
        throw new HttpError(409, 'This trace ID is already associated with a different proposal.', 'PROPOSAL_TRACE_CONFLICT')
      }
      return res.status(200).json({ proposal: serializeProposal(existing) })
    }
    return res.status(201).json({ proposal: serializeProposal(proposal) })
  } catch (error) {
    return next(error)
  }
}

export async function getWorkAllocationProposal(req, res, next) {
  try {
    let proposal = await findOwnedProposal(req.user, req.params.proposalId)
    proposal = await expireProposalIfNeeded(proposal)
    return res.json({ proposal: serializeProposal(proposal) })
  } catch (error) {
    return next(error)
  }
}

async function persistApprovedTasks(req, proposal) {
  const taskIds = []
  for (const assignment of proposal.assignments) {
    let task = await WorkTask.findOne(
      tenantFilter(req.user, {
        allocationProposalId: proposal._id,
        assignedTo: assignment.memberId,
      }),
    ).lean()

    if (!task) {
      try {
        task = await WorkTask.create({
          shgId: proposal.shgId,
          orderId: proposal.orderId,
          allocationProposalId: proposal._id,
          assignedTo: assignment.memberId,
          assignedBy: req.user._id,
          title: proposal.title,
          stage: proposal.stage,
          quantity: assignment.quantity,
          status: 'assigned',
          progress: 0,
          auditHistory: [{
            action: 'created',
            actorId: req.user._id,
            timestamp: new Date(),
            changes: [
              { field: 'quantity', before: null, after: assignment.quantity },
              { field: 'assignedTo', before: null, after: assignment.memberId.toString() },
            ],
          }],
        })
      } catch (error) {
        if (error?.code !== 11000) throw error
        task = await WorkTask.findOne(
          tenantFilter(req.user, { allocationProposalId: proposal._id, assignedTo: assignment.memberId }),
        ).lean()
        if (!task) throw error
      }
    }
    taskIds.push(task._id)
  }
  return taskIds
}

export async function approveWorkAllocationProposal(req, res, next) {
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
      const claimed = await WorkAllocationProposal.findOneAndUpdate(
        {
          _id: proposal._id,
          shgId: proposal.shgId,
          leaderId: req.user._id,
          state: 'pending',
          expiresAt: { $gt: now },
        },
        { $set: { state: 'approving', approvedAt: now, approvedBy: req.user._id } },
        { new: true },
      ).lean()
      proposal = claimed ?? await WorkAllocationProposal.findById(proposal._id).lean()
    }

    if (proposal.state === 'expired') throw new HttpError(410, 'This proposal has expired.', 'PROPOSAL_EXPIRED')
    if (proposal.state === 'consumed') throw new HttpError(409, 'This proposal has already been used.', 'PROPOSAL_ALREADY_CONSUMED')
    if (proposal.state === 'failed') throw new HttpError(409, 'This proposal cannot be approved.', 'PROPOSAL_FAILED')
    if (proposal.state !== 'approving' || proposal.approvedBy?.toString() !== req.user._id.toString()) {
      throw new HttpError(409, 'The proposal is not available for approval.', 'PROPOSAL_NOT_APPROVABLE')
    }

    const taskIds = await persistApprovedTasks(req, proposal)
    const consumed = await WorkAllocationProposal.findOneAndUpdate(
      {
        _id: proposal._id,
        shgId: proposal.shgId,
        leaderId: req.user._id,
        state: 'approving',
      },
      { $set: { state: 'consumed', consumedAt: new Date(), taskIds } },
      { new: true },
    ).lean()
    if (!consumed) throw new HttpError(409, 'The proposal changed during approval.', 'PROPOSAL_STATE_CHANGED')

    const tasks = await WorkTask.find(
      tenantFilter(req.user, { _id: { $in: taskIds } }),
    ).lean()
    return res
      .status(200)
      .json({
        proposal: serializeProposal(consumed),
        tasks: tasks.map((task) => ({
          id: task._id.toString(),
          orderId: task.orderId.toString(),
          allocationProposalId: task.allocationProposalId.toString(),
          assignedTo: task.assignedTo.toString(),
          title: task.title,
          stage: task.stage,
          quantity: task.quantity,
          status: task.status,
          progress: task.progress,
          dueAt: task.dueAt ?? null,
          createdAt: task.createdAt,
          updatedAt: task.updatedAt,
        })),
      })
  } catch (error) {
    return next(error)
  }
}
