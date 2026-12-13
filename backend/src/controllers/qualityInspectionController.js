import mongoose from 'mongoose'
import Order from '../models/Order.js'
import QualityInspection from '../models/QualityInspection.js'
import QualityReworkProposal from '../models/QualityReworkProposal.js'
import User from '../models/User.js'
import WorkTask from '../models/WorkTask.js'
import { HttpError } from '../utils/httpError.js'
import { tenantFilter, tenantIdFromUser } from '../utils/tenant.js'
import { boundedInteger, onlyKeys, requireObjectBody, requiredString } from '../utils/validation.js'

const proposalTtlMs = 15 * 60 * 1000
const traceIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const defectCategories = new Set([
  'stitching_defect',
  'measurement_mismatch',
  'material_defect',
  'colour_mismatch',
  'finishing_defect',
  'damaged_product',
  'packaging_defect',
  'other',
])
const inspectableOrderStatuses = new Set(['in_production', 'quality_check'])

function objectId(value, field, { optional = false } = {}) {
  if (optional && (value === undefined || value === null || value === '')) return null
  if (!mongoose.isObjectIdOrHexString(value)) {
    throw new HttpError(400, `${field} is invalid.`, 'VALIDATION_ERROR')
  }
  return new mongoose.Types.ObjectId(value)
}

function parseTraceId(value) {
  const traceId = requiredString(value, 'Trace ID', { max: 36 })
  if (!traceIdPattern.test(traceId)) throw new HttpError(400, 'Trace ID must be a UUID.', 'VALIDATION_ERROR')
  return traceId
}

function parseInspectionBody(body) {
  requireObjectBody(body)
  onlyKeys(body, [
    'traceId',
    'orderId',
    'workTaskId',
    'previousInspectionId',
    'inspectionReference',
    'inspectedQuantity',
    'acceptedQuantity',
    'rejectedQuantity',
    'defects',
    'notes',
  ])
  const traceId = parseTraceId(body.traceId)
  const orderId = objectId(body.orderId, 'Order ID')
  const workTaskId = objectId(body.workTaskId, 'Work task ID', { optional: true })
  const previousInspectionId = objectId(body.previousInspectionId, 'Previous inspection ID', { optional: true })
  const inspectionReference = requiredString(body.inspectionReference, 'Inspection reference', { max: 120 })
  const inspectedQuantity = boundedInteger(body.inspectedQuantity, 'Inspected quantity', {
    min: 1,
    max: Number.MAX_SAFE_INTEGER,
  })
  const acceptedQuantity = boundedInteger(body.acceptedQuantity, 'Accepted quantity', {
    min: 0,
    max: Number.MAX_SAFE_INTEGER,
  })
  const rejectedQuantity = boundedInteger(body.rejectedQuantity, 'Rejected quantity', {
    min: 0,
    max: Number.MAX_SAFE_INTEGER,
  })
  if (acceptedQuantity + rejectedQuantity !== inspectedQuantity) {
    throw new HttpError(
      400,
      'Accepted and rejected quantities must add up to the inspected quantity.',
      'INSPECTION_QUANTITY_MISMATCH',
    )
  }
  if (!Array.isArray(body.defects)) throw new HttpError(400, 'Defects must be a list.', 'VALIDATION_ERROR')
  const defects = body.defects.map((defect) => {
    requireObjectBody(defect)
    onlyKeys(defect, ['category', 'quantity'])
    const category = requiredString(defect.category, 'Defect category', { max: 40 })
    if (!defectCategories.has(category)) {
      throw new HttpError(400, 'A defect category is not supported.', 'VALIDATION_ERROR')
    }
    return {
      category,
      quantity: boundedInteger(defect.quantity, 'Defect quantity', {
        min: 1,
        max: Number.MAX_SAFE_INTEGER,
      }),
    }
  })
  if (new Set(defects.map((defect) => defect.category)).size !== defects.length) {
    throw new HttpError(400, 'Defect categories must not be repeated.', 'DUPLICATE_DEFECT_CATEGORY')
  }
  if (defects.some((defect) => defect.quantity > rejectedQuantity)) {
    throw new HttpError(400, 'A defect quantity cannot exceed the rejected quantity.', 'DEFECT_QUANTITY_EXCEEDED')
  }
  if (rejectedQuantity > 0 && defects.length === 0) {
    throw new HttpError(400, 'Record at least one defect category for rejected products.', 'DEFECT_DETAILS_REQUIRED')
  }
  if (rejectedQuantity === 0 && defects.length > 0) {
    throw new HttpError(400, 'Defects cannot be recorded when no products were rejected.', 'UNEXPECTED_DEFECTS')
  }
  const notes = body.notes === undefined ? '' : requiredString(body.notes, 'Inspection notes', { min: 0, max: 2000 })
  return {
    traceId,
    orderId,
    workTaskId,
    previousInspectionId,
    inspectionReference,
    inspectedQuantity,
    acceptedQuantity,
    rejectedQuantity,
    defects,
    notes,
  }
}

function sameInspectionData(existing, parsed) {
  return (
    existing.orderId.toString() === parsed.orderId.toString()
    && (existing.workTaskId?.toString() ?? null) === (parsed.workTaskId?.toString() ?? null)
    && (existing.previousInspectionId?.toString() ?? null) === (parsed.previousInspectionId?.toString() ?? null)
    && existing.inspectionReference === parsed.inspectionReference
    && existing.inspectedQuantity === parsed.inspectedQuantity
    && existing.acceptedQuantity === parsed.acceptedQuantity
    && existing.rejectedQuantity === parsed.rejectedQuantity
    && existing.notes === parsed.notes
    && existing.defects.length === parsed.defects.length
    && existing.defects.every((defect, index) => (
      defect.category === parsed.defects[index].category
      && defect.quantity === parsed.defects[index].quantity
    ))
  )
}

function serializeReworkProposal(proposal) {
  return {
    id: proposal._id.toString(),
    traceId: proposal.traceId,
    inspectionId: proposal.inspectionId.toString(),
    orderId: proposal.orderId.toString(),
    title: proposal.title,
    stage: proposal.stage,
    assignments: proposal.assignments.map((assignment) => ({
      memberId: assignment.memberId.toString(),
      quantity: assignment.quantity,
    })),
    state: proposal.state,
    expiresAt: proposal.expiresAt,
    createdAt: proposal.createdAt,
    approvedAt: proposal.approvedAt ?? null,
    approvedBy: proposal.approvedBy?.toString() ?? null,
    rejectedAt: proposal.rejectedAt ?? null,
    rejectedBy: proposal.rejectedBy?.toString() ?? null,
    rejectionReason: proposal.rejectionReason ?? null,
    taskIds: (proposal.taskIds ?? []).map((taskId) => taskId.toString()),
    auditHistory: (proposal.auditHistory ?? []).map((entry) => ({
      action: entry.action,
      actorId: entry.actorId.toString(),
      timestamp: entry.timestamp,
      reason: entry.reason ?? null,
    })),
  }
}

async function inspectionStatus(inspection) {
  if (inspection.state === 'pending') return 'pending_approval'
  if (inspection.state === 'rejected') return 'rejected'
  if (inspection.state === 'expired') return 'expired'
  if (inspection.rejectedQuantity === 0) return 'passed'

  const rework = await QualityReworkProposal.findOne(
    tenantFilter({ shgId: inspection.shgId }, {
      inspectionId: inspection._id,
      state: 'consumed',
    }),
  ).lean()
  if (!rework?.taskIds?.length) return 'rework_required'
  const tasks = await WorkTask.find(
    tenantFilter({ shgId: inspection.shgId }, { _id: { $in: rework.taskIds } }),
  ).select('_id status progress').lean()
  if (tasks.length === rework.taskIds.length && tasks.every((task) => task.status === 'completed' && task.progress === 100)) {
    return 'reinspection_required'
  }
  return 'rework_required'
}

async function serializeInspection(inspection, { includeRework = true } = {}) {
  const result = {
    id: inspection._id.toString(),
    traceId: inspection.traceId,
    orderId: inspection.orderId.toString(),
    workTaskId: inspection.workTaskId?.toString() ?? null,
    previousInspectionId: inspection.previousInspectionId?.toString() ?? null,
    inspectionReference: inspection.inspectionReference,
    inspectedQuantity: inspection.inspectedQuantity,
    acceptedQuantity: inspection.acceptedQuantity,
    rejectedQuantity: inspection.rejectedQuantity,
    defects: inspection.defects.map((defect) => ({
      category: defect.category,
      quantity: defect.quantity,
    })),
    notes: inspection.notes,
    inspectorId: inspection.inspectorId.toString(),
    inspectionDate: inspection.inspectionDate,
    status: await inspectionStatus(inspection),
    state: inspection.state,
    expiresAt: inspection.expiresAt,
    createdAt: inspection.createdAt,
    approvedAt: inspection.approvedAt ?? null,
    approvedBy: inspection.approvedBy?.toString() ?? null,
    rejectedAt: inspection.rejectedAt ?? null,
    rejectedBy: inspection.rejectedBy?.toString() ?? null,
    rejectionReason: inspection.rejectionReason ?? null,
    auditHistory: inspection.auditHistory.map((entry) => ({
      action: entry.action,
      actorId: entry.actorId.toString(),
      timestamp: entry.timestamp,
      reason: entry.reason ?? null,
    })),
  }
  if (includeRework) {
    const proposals = await QualityReworkProposal.find(
      tenantFilter({ shgId: inspection.shgId }, { inspectionId: inspection._id }),
    ).sort({ createdAt: -1 }).lean()
    const currentProposals = await Promise.all(proposals.map(expireReworkIfNeeded))
    result.reworkProposals = currentProposals.map(serializeReworkProposal)
  }
  return result
}

async function findOwnedInspection(user, inspectionId) {
  if (!mongoose.isObjectIdOrHexString(inspectionId)) {
    throw new HttpError(400, 'Inspection ID is invalid.', 'INVALID_INSPECTION_ID')
  }
  const inspection = await QualityInspection.findOne(
    tenantFilter(user, { _id: inspectionId, leaderId: user._id }),
  ).lean()
  if (!inspection) throw new HttpError(404, 'The quality inspection could not be found.', 'INSPECTION_NOT_FOUND')
  return inspection
}

async function expireInspectionIfNeeded(inspection) {
  if (inspection.state !== 'pending' || inspection.expiresAt > new Date()) return inspection
  await QualityInspection.updateOne(
    { _id: inspection._id, shgId: inspection.shgId, leaderId: inspection.leaderId, state: 'pending' },
    {
      $set: { state: 'expired', status: 'expired' },
      $push: { auditHistory: { action: 'expired', actorId: inspection.leaderId, timestamp: new Date() } },
    },
  )
  return QualityInspection.findById(inspection._id).lean()
}

async function validateInspectionReferences(req, parsed) {
  const order = await Order.findOne(tenantFilter(req.user, { _id: parsed.orderId })).lean()
  if (!order) throw new HttpError(404, 'The order could not be found.', 'ORDER_NOT_FOUND')
  if (!inspectableOrderStatuses.has(order.status)) {
    throw new HttpError(409, 'Only orders in production or quality check can be inspected.', 'ORDER_NOT_INSPECTABLE')
  }

  let task = null
  if (parsed.workTaskId) {
    task = await WorkTask.findOne(
      tenantFilter(req.user, { _id: parsed.workTaskId, orderId: order._id }),
    ).lean()
    if (!task) throw new HttpError(404, 'The work task could not be found for this order.', 'TASK_NOT_FOUND')
    if (parsed.inspectedQuantity > task.quantity) {
      throw new HttpError(409, 'Inspected quantity exceeds the selected work task quantity.', 'INSPECTION_QUANTITY_EXCEEDED')
    }
  }

  if (parsed.previousInspectionId) {
    const previous = await QualityInspection.findOne(
      tenantFilter(req.user, {
        _id: parsed.previousInspectionId,
        orderId: order._id,
        state: 'approved',
      }),
    ).lean()
    if (!previous || previous.rejectedQuantity === 0) {
      throw new HttpError(409, 'Reinspection must reference an approved inspection with rejected products.', 'INVALID_REINSPECTION')
    }
    if (parsed.inspectedQuantity !== previous.rejectedQuantity) {
      throw new HttpError(
        409,
        'Reinspection quantity must cover the rejected quantity from the previous inspection.',
        'REINSPECTION_QUANTITY_MISMATCH',
      )
    }
    const existingReinspection = await QualityInspection.exists(
      tenantFilter(req.user, {
        previousInspectionId: previous._id,
        state: { $in: ['pending', 'approved'] },
      }),
    )
    if (existingReinspection) {
      throw new HttpError(409, 'This inspection already has a reinspection record.', 'REINSPECTION_ALREADY_EXISTS')
    }
    const rework = await QualityReworkProposal.findOne(
      tenantFilter(req.user, { inspectionId: previous._id, state: 'consumed' }),
    ).lean()
    if (!rework?.taskIds?.length) {
      throw new HttpError(409, 'Corrective work must be approved before reinspection.', 'REWORK_NOT_APPROVED')
    }
    const completedTasks = await WorkTask.countDocuments(
      tenantFilter(req.user, {
        _id: { $in: rework.taskIds },
        status: 'completed',
        progress: 100,
      }),
    )
    if (completedTasks !== rework.taskIds.length) {
      throw new HttpError(409, 'All corrective work tasks must be completed before reinspection.', 'REWORK_NOT_COMPLETED')
    }
    return { order, task, previous }
  }

  const approvedRoots = await QualityInspection.find(
    tenantFilter(req.user, {
      orderId: order._id,
      previousInspectionId: null,
      state: 'approved',
    }),
  ).select('inspectedQuantity workTaskId').lean()
  const inspectedForOrder = approvedRoots.reduce((total, record) => total + record.inspectedQuantity, 0)
  if (!Number.isSafeInteger(inspectedForOrder + parsed.inspectedQuantity) || inspectedForOrder + parsed.inspectedQuantity > order.quantity) {
    throw new HttpError(409, 'Inspected quantity exceeds the order quantity still awaiting inspection.', 'INSPECTION_QUANTITY_EXCEEDED')
  }
  if (task) {
    const inspectedForTask = approvedRoots
      .filter((record) => record.workTaskId?.toString() === task._id.toString())
      .reduce((total, record) => total + record.inspectedQuantity, 0)
    if (inspectedForTask + parsed.inspectedQuantity > task.quantity) {
      throw new HttpError(409, 'Inspected quantity exceeds the work task quantity still awaiting inspection.', 'TASK_INSPECTION_QUANTITY_EXCEEDED')
    }
  }
  return { order, task, previous: null }
}

export async function createQualityInspection(req, res, next) {
  try {
    const parsed = parseInspectionBody(req.body)
    const ownerFilter = {
      shgId: tenantIdFromUser(req.user),
      leaderId: req.user._id,
      traceId: parsed.traceId,
    }
    let existing = await QualityInspection.findOne(ownerFilter).lean()
    if (existing) {
      if (!sameInspectionData(existing, parsed)) {
        throw new HttpError(409, 'This trace ID is already associated with different inspection data.', 'TRACE_ID_CONFLICT')
      }
      return res.status(200).json({ inspection: await serializeInspection(existing) })
    }

    await validateInspectionReferences(req, parsed)
    if (await QualityInspection.exists(tenantFilter(req.user, {
      orderId: parsed.orderId,
      inspectionReference: parsed.inspectionReference,
    }))) {
      throw new HttpError(409, 'This inspection reference has already been used for the order.', 'DUPLICATE_INSPECTION_REFERENCE')
    }
    const proposalData = {
      ...ownerFilter,
      orderId: parsed.orderId,
      workTaskId: parsed.workTaskId,
      previousInspectionId: parsed.previousInspectionId,
      inspectionReference: parsed.inspectionReference,
      inspectedQuantity: parsed.inspectedQuantity,
      acceptedQuantity: parsed.acceptedQuantity,
      rejectedQuantity: parsed.rejectedQuantity,
      defects: parsed.defects,
      notes: parsed.notes,
      inspectorId: req.user._id,
      inspectionDate: new Date(),
      state: 'pending',
      status: 'pending_approval',
      expiresAt: new Date(Date.now() + proposalTtlMs),
      auditHistory: [{ action: 'created', actorId: req.user._id, timestamp: new Date() }],
    }
    let inspection
    try {
      inspection = await QualityInspection.create(proposalData)
    } catch (error) {
      if (error?.code !== 11000) throw error
      existing = await QualityInspection.findOne(ownerFilter).lean()
      if (existing) {
        if (!sameInspectionData(existing, parsed)) {
          throw new HttpError(409, 'This trace ID is already associated with different inspection data.', 'TRACE_ID_CONFLICT')
        }
        return res.status(200).json({ inspection: await serializeInspection(existing) })
      }
      if (error?.keyPattern?.inspectionReference) {
        throw new HttpError(409, 'This inspection reference has already been used for the order.', 'DUPLICATE_INSPECTION_REFERENCE')
      }
      throw new HttpError(409, 'Another inspection proposal for this order is already pending.', 'INSPECTION_ALREADY_PENDING')
    }
    return res.status(201).json({ inspection: await serializeInspection(inspection.toObject()) })
  } catch (error) {
    return next(error)
  }
}

export async function listQualityInspections(req, res, next) {
  try {
    onlyKeys(req.query, ['orderId'])
    const orderId = objectId(req.query.orderId, 'Order ID')
    const order = await Order.findOne(tenantFilter(req.user, { _id: orderId })).select('_id').lean()
    if (!order) throw new HttpError(404, 'The order could not be found.', 'ORDER_NOT_FOUND')
    const inspections = await QualityInspection.find(
      tenantFilter(req.user, { orderId }),
    ).sort({ inspectionDate: -1, _id: -1 }).limit(200).lean()
    const currentInspections = await Promise.all(inspections.map(expireInspectionIfNeeded))
    const results = await Promise.all(currentInspections.map((inspection) => serializeInspection(inspection)))
    return res.json({ inspections: results })
  } catch (error) {
    return next(error)
  }
}

export async function getQualityInspection(req, res, next) {
  try {
    let inspection = await findOwnedInspection(req.user, req.params.inspectionId)
    inspection = await expireInspectionIfNeeded(inspection)
    return res.json({ inspection: await serializeInspection(inspection) })
  } catch (error) {
    return next(error)
  }
}

async function decideInspection(req, res, next, decision) {
  try {
    requireObjectBody(req.body)
    onlyKeys(req.body, decision === 'rejected' ? ['reason'] : [])
    const inspection = await findOwnedInspection(req.user, req.params.inspectionId)
    const now = new Date()
    if (inspection.state === 'pending' && inspection.expiresAt <= now) {
      await expireInspectionIfNeeded(inspection)
      throw new HttpError(410, 'This inspection proposal has expired.', 'PROPOSAL_EXPIRED')
    }
    if (inspection.state === decision) {
      const actorId = decision === 'approved' ? inspection.approvedBy : inspection.rejectedBy
      if (actorId?.toString() === req.user._id.toString()) {
        return res.json({ inspection: await serializeInspection(inspection) })
      }
    }
    if (inspection.state !== 'pending') {
      throw new HttpError(409, 'This inspection proposal has already been decided.', 'PROPOSAL_ALREADY_DECIDED')
    }
    const reason = decision === 'rejected' && req.body.reason !== undefined
      ? requiredString(req.body.reason, 'Rejection reason', { max: 500 })
      : null
    const update = decision === 'approved'
      ? {
        $set: {
          state: 'approved',
          status: inspection.rejectedQuantity > 0 ? 'rework_required' : 'passed',
          approvedAt: now,
          approvedBy: req.user._id,
        },
        $push: { auditHistory: { action: 'approved', actorId: req.user._id, timestamp: now } },
      }
      : {
        $set: {
          state: 'rejected',
          status: 'rejected',
          rejectedAt: now,
          rejectedBy: req.user._id,
          rejectionReason: reason,
        },
        $push: { auditHistory: { action: 'rejected', actorId: req.user._id, timestamp: now, reason } },
      }
    const decided = await QualityInspection.findOneAndUpdate(
      {
        _id: inspection._id,
        shgId: inspection.shgId,
        leaderId: req.user._id,
        state: 'pending',
        expiresAt: { $gt: now },
      },
      update,
      { new: true, runValidators: true },
    ).lean()
    if (decided) return res.json({ inspection: await serializeInspection(decided) })

    const latest = await findOwnedInspection(req.user, req.params.inspectionId)
    const actorId = decision === 'approved' ? latest.approvedBy : latest.rejectedBy
    if (latest.state === decision && actorId?.toString() === req.user._id.toString()) {
      return res.json({ inspection: await serializeInspection(latest) })
    }
    throw new HttpError(409, 'This inspection proposal changed before the decision was saved.', 'INSPECTION_STATE_CHANGED')
  } catch (error) {
    return next(error)
  }
}

export async function approveQualityInspection(req, res, next) {
  return decideInspection(req, res, next, 'approved')
}

export async function rejectQualityInspection(req, res, next) {
  return decideInspection(req, res, next, 'rejected')
}

function parseReworkBody(body) {
  requireObjectBody(body)
  onlyKeys(body, ['traceId', 'title', 'stage', 'assignments'])
  const traceId = parseTraceId(body.traceId)
  const title = requiredString(body.title, 'Corrective task title', { max: 200 })
  const stage = body.stage === undefined ? 'rework' : requiredString(body.stage, 'Corrective task stage', { max: 100 })
  if (!Array.isArray(body.assignments) || body.assignments.length === 0) {
    throw new HttpError(400, 'At least one corrective work assignment is required.', 'VALIDATION_ERROR')
  }
  const assignments = body.assignments.map((assignment) => {
    requireObjectBody(assignment)
    onlyKeys(assignment, ['memberId', 'quantity'])
    return {
      memberId: objectId(assignment.memberId, 'Member ID'),
      quantity: boundedInteger(assignment.quantity, 'Corrective quantity', {
        min: 1,
        max: Number.MAX_SAFE_INTEGER,
      }),
    }
  })
  if (new Set(assignments.map((assignment) => assignment.memberId.toString())).size !== assignments.length) {
    throw new HttpError(400, 'A member can only appear once in the corrective work assignments.', 'DUPLICATE_ASSIGNMENTS')
  }
  return { traceId, title, stage, assignments }
}

function sameReworkData(existing, parsed, inspection) {
  if (
    existing.inspectionId.toString() !== inspection._id.toString()
    || existing.orderId.toString() !== inspection.orderId.toString()
    || existing.title !== parsed.title
    || existing.stage !== parsed.stage
    || existing.assignments.length !== parsed.assignments.length
  ) return false
  const current = new Map(existing.assignments.map((assignment) => [assignment.memberId.toString(), assignment.quantity]))
  return parsed.assignments.every((assignment) => current.get(assignment.memberId.toString()) === assignment.quantity)
}

async function validateRework(req, inspection, parsed) {
  if (inspection.state !== 'approved' || inspection.rejectedQuantity < 1) {
    throw new HttpError(409, 'Corrective work requires an approved inspection with rejected products.', 'REWORK_NOT_AVAILABLE')
  }
  const activeProposal = await QualityReworkProposal.findOne(
    tenantFilter(req.user, {
      inspectionId: inspection._id,
      state: { $in: ['pending', 'approving', 'consumed'] },
    }),
  ).lean()
  if (activeProposal) throw new HttpError(409, 'A corrective work proposal already exists for this inspection.', 'REWORK_ALREADY_PROPOSED')

  const order = await Order.findOne(tenantFilter(req.user, { _id: inspection.orderId })).select('status').lean()
  if (!order || !inspectableOrderStatuses.has(order.status)) {
    throw new HttpError(409, 'The order is not in a production status that permits corrective work.', 'ORDER_NOT_INSPECTABLE')
  }
  const totalQuantity = parsed.assignments.reduce((total, assignment) => total + assignment.quantity, 0)
  if (!Number.isSafeInteger(totalQuantity) || totalQuantity !== inspection.rejectedQuantity) {
    throw new HttpError(
      409,
      'Corrective assignments must cover the rejected quantity exactly and cannot exceed it.',
      'REWORK_QUANTITY_MISMATCH',
    )
  }
  const memberIds = parsed.assignments.map((assignment) => assignment.memberId)
  const eligible = await User.find(
    tenantFilter(req.user, {
      _id: { $in: memberIds },
      role: 'member',
      accountStatus: 'active',
    }),
  ).select('_id').lean()
  if (eligible.length !== memberIds.length) {
    throw new HttpError(400, 'One or more corrective assignments contain an unavailable SHG member.', 'INVALID_ASSIGNED_MEMBERS')
  }
}

export async function createQualityReworkProposal(req, res, next) {
  try {
    const inspection = await findOwnedInspection(req.user, req.params.inspectionId)
    const parsed = parseReworkBody(req.body)
    const ownerFilter = {
      shgId: tenantIdFromUser(req.user),
      leaderId: req.user._id,
      traceId: parsed.traceId,
    }
    let existing = await QualityReworkProposal.findOne(ownerFilter).lean()
    if (existing) {
      if (!sameReworkData(existing, parsed, inspection)) {
        throw new HttpError(409, 'This trace ID is associated with different corrective work.', 'TRACE_ID_CONFLICT')
      }
      return res.status(200).json({ proposal: serializeReworkProposal(existing) })
    }
    await validateRework(req, inspection, parsed)
    let proposal
    try {
      proposal = await QualityReworkProposal.create({
        ...ownerFilter,
        inspectionId: inspection._id,
        orderId: inspection.orderId,
        title: parsed.title,
        stage: parsed.stage,
        assignments: parsed.assignments,
        state: 'pending',
        expiresAt: new Date(Date.now() + proposalTtlMs),
        auditHistory: [{ action: 'created', actorId: req.user._id, timestamp: new Date() }],
      })
    } catch (error) {
      if (error?.code !== 11000) throw error
      existing = await QualityReworkProposal.findOne(ownerFilter).lean()
      if (existing && sameReworkData(existing, parsed, inspection)) {
        return res.status(200).json({ proposal: serializeReworkProposal(existing) })
      }
      throw new HttpError(409, 'A corrective work proposal already exists for this inspection.', 'REWORK_ALREADY_PROPOSED')
    }
    return res.status(201).json({ proposal: serializeReworkProposal(proposal.toObject()) })
  } catch (error) {
    return next(error)
  }
}

async function findOwnedReworkProposal(user, proposalId) {
  if (!mongoose.isObjectIdOrHexString(proposalId)) {
    throw new HttpError(400, 'Corrective work proposal ID is invalid.', 'INVALID_PROPOSAL_ID')
  }
  const proposal = await QualityReworkProposal.findOne(
    tenantFilter(user, { _id: proposalId, leaderId: user._id }),
  ).lean()
  if (!proposal) throw new HttpError(404, 'The corrective work proposal could not be found.', 'PROPOSAL_NOT_FOUND')
  return proposal
}

async function expireReworkIfNeeded(proposal) {
  if (proposal.state !== 'pending' || proposal.expiresAt > new Date()) return proposal
  await QualityReworkProposal.updateOne(
    { _id: proposal._id, shgId: proposal.shgId, leaderId: proposal.leaderId, state: 'pending' },
    {
      $set: { state: 'expired' },
      $push: { auditHistory: { action: 'expired', actorId: proposal.leaderId, timestamp: new Date() } },
    },
  )
  return QualityReworkProposal.findById(proposal._id).lean()
}

export async function getQualityReworkProposal(req, res, next) {
  try {
    let proposal = await findOwnedReworkProposal(req.user, req.params.proposalId)
    proposal = await expireReworkIfNeeded(proposal)
    return res.json({ proposal: serializeReworkProposal(proposal) })
  } catch (error) {
    return next(error)
  }
}

async function createReworkTasks(req, proposal) {
  const taskIds = []
  for (const assignment of proposal.assignments) {
    let task = await WorkTask.findOne(
      tenantFilter(req.user, {
        qualityReworkProposalId: proposal._id,
        assignedTo: assignment.memberId,
      }),
    ).lean()
    if (!task) {
      try {
        task = await WorkTask.create({
          shgId: proposal.shgId,
          orderId: proposal.orderId,
          qualityReworkProposalId: proposal._id,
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
          tenantFilter(req.user, {
            qualityReworkProposalId: proposal._id,
            assignedTo: assignment.memberId,
          }),
        ).lean()
        if (!task) throw error
      }
    }
    taskIds.push(task._id)
  }
  return taskIds
}

function serializeReworkTask(task) {
  return {
    id: task._id.toString(),
    orderId: task.orderId?.toString() ?? null,
    qualityReworkProposalId: task.qualityReworkProposalId?.toString() ?? null,
    title: task.title,
    stage: task.stage,
    quantity: task.quantity,
    status: task.status,
    progress: task.progress,
    assignedTo: task.assignedTo.toString(),
    dueAt: task.dueAt ?? null,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  }
}

export async function approveQualityReworkProposal(req, res, next) {
  try {
    requireObjectBody(req.body)
    onlyKeys(req.body, [])
    let proposal = await findOwnedReworkProposal(req.user, req.params.proposalId)
    if (proposal.state === 'pending' && proposal.expiresAt <= new Date()) {
      await expireReworkIfNeeded(proposal)
      throw new HttpError(410, 'This corrective work proposal has expired.', 'PROPOSAL_EXPIRED')
    }
    if (proposal.state === 'pending') {
      const now = new Date()
      proposal = await QualityReworkProposal.findOneAndUpdate(
        {
          _id: proposal._id,
          shgId: proposal.shgId,
          leaderId: req.user._id,
          state: 'pending',
          expiresAt: { $gt: now },
        },
        {
          $set: { state: 'approving', approvedAt: now, approvedBy: req.user._id },
          $push: { auditHistory: { action: 'approved', actorId: req.user._id, timestamp: now } },
        },
        { new: true },
      ).lean() ?? await findOwnedReworkProposal(req.user, req.params.proposalId)
    }
    if (proposal.state === 'expired') throw new HttpError(410, 'This corrective work proposal has expired.', 'PROPOSAL_EXPIRED')
    if (proposal.state === 'rejected') throw new HttpError(409, 'This corrective work proposal was rejected.', 'PROPOSAL_ALREADY_DECIDED')
    if (proposal.state === 'consumed') {
      const tasks = await WorkTask.find(tenantFilter(req.user, { _id: { $in: proposal.taskIds } })).lean()
      return res.json({
        proposal: serializeReworkProposal(proposal),
        tasks: tasks.map(serializeReworkTask),
      })
    }
    if (proposal.state !== 'approving' || proposal.approvedBy?.toString() !== req.user._id.toString()) {
      throw new HttpError(409, 'The corrective work proposal is not available for approval.', 'PROPOSAL_NOT_APPROVABLE')
    }

    const taskIds = await createReworkTasks(req, proposal)
    const consumed = await QualityReworkProposal.findOneAndUpdate(
      { _id: proposal._id, shgId: proposal.shgId, leaderId: req.user._id, state: 'approving' },
      { $set: { state: 'consumed', consumedAt: new Date(), taskIds } },
      { new: true },
    ).lean()
    if (!consumed) throw new HttpError(409, 'The corrective work proposal changed during approval.', 'PROPOSAL_STATE_CHANGED')
    const tasks = await WorkTask.find(tenantFilter(req.user, { _id: { $in: taskIds } })).lean()
    return res.json({
      proposal: serializeReworkProposal(consumed),
      tasks: tasks.map(serializeReworkTask),
    })
  } catch (error) {
    return next(error)
  }
}

export async function rejectQualityReworkProposal(req, res, next) {
  try {
    requireObjectBody(req.body)
    onlyKeys(req.body, ['reason'])
    const proposal = await findOwnedReworkProposal(req.user, req.params.proposalId)
    if (proposal.state === 'rejected' && proposal.rejectedBy?.toString() === req.user._id.toString()) {
      return res.json({ proposal: serializeReworkProposal(proposal) })
    }
    if (proposal.state === 'pending' && proposal.expiresAt <= new Date()) {
      await expireReworkIfNeeded(proposal)
      throw new HttpError(410, 'This corrective work proposal has expired.', 'PROPOSAL_EXPIRED')
    }
    if (proposal.state !== 'pending') {
      throw new HttpError(409, 'This corrective work proposal cannot be rejected in its current state.', 'PROPOSAL_ALREADY_DECIDED')
    }
    const reason = req.body.reason === undefined
      ? null
      : requiredString(req.body.reason, 'Rejection reason', { max: 500 })
    const now = new Date()
    const rejected = await QualityReworkProposal.findOneAndUpdate(
      {
        _id: proposal._id,
        shgId: proposal.shgId,
        leaderId: req.user._id,
        state: 'pending',
        expiresAt: { $gt: now },
      },
      {
        $set: { state: 'rejected', rejectedAt: now, rejectedBy: req.user._id, rejectionReason: reason },
        $push: { auditHistory: { action: 'rejected', actorId: req.user._id, timestamp: now, reason } },
      },
      { new: true },
    ).lean()
    if (!rejected) throw new HttpError(409, 'This corrective work proposal changed before the decision was saved.', 'PROPOSAL_STATE_CHANGED')
    return res.json({ proposal: serializeReworkProposal(rejected) })
  } catch (error) {
    return next(error)
  }
}
