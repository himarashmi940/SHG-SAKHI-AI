import mongoose from 'mongoose'
import { isDeepStrictEqual } from 'node:util'
import MemberSettlementProposal from '../models/MemberSettlementProposal.js'
import QualityInspection from '../models/QualityInspection.js'
import SettlementTaskClaim from '../models/SettlementTaskClaim.js'
import User from '../models/User.js'
import WorkTask from '../models/WorkTask.js'
import { HttpError } from '../utils/httpError.js'
import { tenantFilter, tenantIdFromUser } from '../utils/tenant.js'
import { boundedInteger, onlyKeys, optionalString, requireObjectBody, requiredString } from '../utils/validation.js'

const traceIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const paymentMethods = new Set(['cash', 'upi', 'bank_transfer', 'cheque', 'other'])
const maxAmountMinor = 1_000_000_000_000
const proposalTtlMs = 7 * 24 * 60 * 60 * 1000
const openStates = ['pending', 'approved', 'partially_settled', 'settled']

function parseTraceId(value) {
  const traceId = requiredString(value, 'Trace ID', { max: 36 })
  if (!traceIdPattern.test(traceId)) throw new HttpError(400, 'Trace ID must be a UUID.', 'VALIDATION_ERROR')
  return traceId
}

function parseIdList(value, field, { required = false } = {}) {
  if (!Array.isArray(value) || (required && value.length === 0) || value.length > 200) {
    throw new HttpError(400, `${field} must be a list${required ? ' with at least one item' : ''}.`, 'VALIDATION_ERROR')
  }
  const ids = value.map((id) => {
    if (!mongoose.isObjectIdOrHexString(id)) {
      throw new HttpError(400, `${field} contains an invalid ID.`, 'VALIDATION_ERROR')
    }
    return new mongoose.Types.ObjectId(id)
  })
  if (new Set(ids.map(String)).size !== ids.length) {
    throw new HttpError(400, `${field} must not contain duplicate IDs.`, 'VALIDATION_ERROR')
  }
  return ids
}

function parseObjectId(value, field) {
  if (!mongoose.isObjectIdOrHexString(value)) {
    throw new HttpError(400, `${field} is invalid.`, 'VALIDATION_ERROR')
  }
  return new mongoose.Types.ObjectId(value)
}

function parseDate(value, field) {
  if (typeof value !== 'string' || value.length > 40) {
    throw new HttpError(400, `${field} must be a valid date.`, 'VALIDATION_ERROR')
  }
  const date = new Date(value)
  if (Number.isNaN(date.getTime()) || date.getTime() > Date.now() + 60_000) {
    throw new HttpError(400, `${field} must be a valid date that is not in the future.`, 'VALIDATION_ERROR')
  }
  return date
}

function idString(value) {
  return value?._id ? value._id.toString() : value?.toString()
}

function serializeProposal(proposal) {
  return {
    id: proposal._id.toString(),
    traceId: proposal.traceId,
    member: {
      id: idString(proposal.memberId),
      name: proposal.memberId?.name ?? null,
    },
    proposedAmountMinor: proposal.proposedAmountMinor,
    approvedAmountMinor: proposal.approvedAmountMinor ?? null,
    settledAmountMinor: proposal.settledAmountMinor,
    remainingApprovedMinor: proposal.approvedAmountMinor === null
      ? null
      : proposal.approvedAmountMinor - proposal.settledAmountMinor,
    currency: proposal.currency,
    basisDescription: proposal.basisDescription,
    reworkTreatment: proposal.reworkTreatment ?? null,
    workEvidence: proposal.workEvidence.map((item) => ({
      taskId: item.taskId.toString(),
      orderId: item.orderId.toString(),
      title: item.title,
      quantity: item.quantity,
      isRework: item.isRework,
    })),
    qualityEvidence: proposal.qualityEvidence.map((item) => ({
      inspectionId: item.inspectionId.toString(),
      taskId: item.taskId.toString(),
      inspectionReference: item.inspectionReference,
      acceptedQuantity: item.acceptedQuantity,
      rejectedQuantity: item.rejectedQuantity,
    })),
    state: proposal.state,
    expiresAt: proposal.expiresAt,
    createdAt: proposal.createdAt,
    approvedAt: proposal.approvedAt ?? null,
    approvedBy: proposal.approvedBy?.toString() ?? null,
    rejectedAt: proposal.rejectedAt ?? null,
    rejectedBy: proposal.rejectedBy?.toString() ?? null,
    rejectionReason: proposal.rejectionReason ?? null,
    payments: proposal.payments.map((payment) => ({
      traceId: payment.traceId,
      amountMinor: payment.amountMinor,
      paidAt: payment.paidAt,
      paymentMethod: payment.paymentMethod,
      transactionReference: payment.transactionReference ?? null,
      evidenceDescription: payment.evidenceDescription,
      actorId: payment.actorId.toString(),
      recordedAt: payment.recordedAt,
    })),
    auditHistory: proposal.auditHistory.map((entry) => ({
      action: entry.action,
      actorId: entry.actorId.toString(),
      timestamp: entry.timestamp,
      traceId: entry.traceId,
      reason: entry.reason ?? null,
    })),
  }
}

function parseProposalBody(body) {
  requireObjectBody(body)
  onlyKeys(body, [
    'traceId',
    'memberId',
    'proposedAmountMinor',
    'currency',
    'basisDescription',
    'completedTaskIds',
    'reworkTaskIds',
    'reworkTreatment',
  ])
  const currency = requiredString(body.currency, 'Currency', { max: 3 }).toUpperCase()
  if (currency !== 'INR') throw new HttpError(400, 'Only INR member settlements are supported.', 'CURRENCY_NOT_SUPPORTED')
  const completedTaskIds = parseIdList(body.completedTaskIds ?? [], 'Completed task IDs')
  const reworkTaskIds = parseIdList(body.reworkTaskIds ?? [], 'Rework task IDs')
  const allTaskIds = [...completedTaskIds, ...reworkTaskIds]
  if (allTaskIds.length === 0) {
    throw new HttpError(400, 'Select at least one completed task or corrective rework task.', 'VALIDATION_ERROR')
  }
  if (new Set(allTaskIds.map(String)).size !== allTaskIds.length) {
    throw new HttpError(400, 'A task cannot be listed as both regular work and rework.', 'DUPLICATE_TASK_REFERENCE')
  }
  return {
    traceId: parseTraceId(body.traceId),
    memberId: parseObjectId(body.memberId, 'Member ID'),
    proposedAmountMinor: boundedInteger(body.proposedAmountMinor, 'Proposed amount in paise', { min: 1, max: maxAmountMinor }),
    currency,
    basisDescription: requiredString(body.basisDescription, 'Supporting basis', { max: 1000 }),
    completedTaskIds,
    reworkTaskIds,
    allTaskIds,
    reworkTreatment: optionalString(body.reworkTreatment, 'Rework treatment', 500) || null,
  }
}

function sameProposal(proposal, parsed) {
  return idString(proposal.memberId) === parsed.memberId.toString()
    && proposal.proposedAmountMinor === parsed.proposedAmountMinor
    && proposal.currency === parsed.currency
    && proposal.basisDescription === parsed.basisDescription
    && proposal.reworkTreatment === parsed.reworkTreatment
    && isDeepStrictEqual(
      proposal.workEvidence.filter((item) => !item.isRework).map((item) => item.taskId.toString()).sort(),
      parsed.completedTaskIds.map(String).sort(),
    )
    && isDeepStrictEqual(
      proposal.workEvidence.filter((item) => item.isRework).map((item) => item.taskId.toString()).sort(),
      parsed.reworkTaskIds.map(String).sort(),
    )
}

async function findOwnedProposal(user, proposalId) {
  if (!mongoose.isObjectIdOrHexString(proposalId)) {
    throw new HttpError(400, 'Settlement proposal ID is invalid.', 'INVALID_SETTLEMENT_ID')
  }
  const proposal = await MemberSettlementProposal.findOne(
    tenantFilter(user, { _id: proposalId, leaderId: user._id }),
  ).populate({ path: 'memberId', select: 'name' }).lean()
  if (!proposal) throw new HttpError(404, 'The settlement proposal could not be found.', 'SETTLEMENT_NOT_FOUND')
  return proposal
}

async function releaseTaskClaims(proposalId) {
  await SettlementTaskClaim.updateMany({ proposalId, active: true }, { $set: { active: false } })
}

async function expireProposalIfNeeded(proposal) {
  if (proposal.state !== 'pending' || proposal.expiresAt > new Date()) return proposal
  const now = new Date()
  await MemberSettlementProposal.updateOne(
    { _id: proposal._id, shgId: proposal.shgId, leaderId: proposal.leaderId, state: 'pending' },
    {
      $set: { state: 'expired' },
      $push: {
        auditHistory: {
          action: 'expired',
          actorId: proposal.leaderId,
          timestamp: now,
          traceId: proposal.traceId,
        },
      },
    },
  )
  await releaseTaskClaims(proposal._id)
  return MemberSettlementProposal.findById(proposal._id).populate({ path: 'memberId', select: 'name' }).lean()
}

async function clearInactiveClaims(user, taskIds) {
  const claims = await SettlementTaskClaim.find(
    tenantFilter(user, { taskId: { $in: taskIds }, active: true }),
  ).lean()
  for (const claim of claims) {
    const proposal = await MemberSettlementProposal.findOne(
      tenantFilter(user, { _id: claim.proposalId }),
    ).select('state expiresAt shgId leaderId traceId').lean()
    if (proposal?.state === 'pending' && proposal.expiresAt <= new Date()) {
      await expireProposalIfNeeded({ ...proposal, _id: claim.proposalId })
      continue
    }
    if (!proposal || ['rejected', 'expired'].includes(proposal.state)) {
      await SettlementTaskClaim.updateOne(
        { _id: claim._id, active: true },
        { $set: { active: false } },
      )
      continue
    }
    throw new HttpError(409, 'One or more work tasks are already reserved by another settlement.', 'TASK_ALREADY_RESERVED')
  }
}

async function validateSettlementEvidence(user, parsed) {
  const member = await User.findOne(tenantFilter(user, {
    _id: parsed.memberId,
    role: 'member',
    accountStatus: 'active',
  })).select('_id').lean()
  if (!member) throw new HttpError(404, 'The active SHG member could not be found.', 'MEMBER_NOT_FOUND')

  const tasks = await WorkTask.find(tenantFilter(user, {
    _id: { $in: parsed.allTaskIds },
    assignedTo: parsed.memberId,
  })).lean()
  if (tasks.length !== parsed.allTaskIds.length) {
    throw new HttpError(404, 'One or more selected work tasks could not be found for this member.', 'TASK_NOT_FOUND')
  }
  if (tasks.some((task) => task.status !== 'completed' || task.progress !== 100 || !task.orderId)) {
    throw new HttpError(422, 'Only completed work tasks linked to an order can support a settlement proposal.', 'INCOMPLETE_WORK_EVIDENCE')
  }
  const regularIds = new Set(parsed.completedTaskIds.map(String))
  const reworkIds = new Set(parsed.reworkTaskIds.map(String))
  if (tasks.some((task) => (
    regularIds.has(task._id.toString()) === Boolean(task.qualityReworkProposalId)
    || reworkIds.has(task._id.toString()) !== Boolean(task.qualityReworkProposalId)
  ))) {
    throw new HttpError(422, 'Regular work and corrective rework tasks must be identified separately.', 'WORK_TYPE_MISMATCH')
  }
  if (parsed.reworkTaskIds.length && !parsed.reworkTreatment) {
    throw new HttpError(422, 'Describe the agreed treatment for corrective work. The system will not decide whether rework is payable.', 'REWORK_TREATMENT_REQUIRED')
  }
  if (!parsed.reworkTaskIds.length && parsed.reworkTreatment) {
    throw new HttpError(400, 'Rework treatment is only accepted when rework tasks are selected.', 'UNEXPECTED_REWORK_TREATMENT')
  }

  const inspectionIds = [...new Set(tasks.map((task) => task._id.toString()))]
  const inspections = await QualityInspection.find(tenantFilter(user, {
    workTaskId: { $in: inspectionIds },
    state: 'approved',
    acceptedQuantity: { $gt: 0 },
  })).lean()
  const evidenceByTask = new Map()
  for (const inspection of inspections) {
    const taskId = inspection.workTaskId?.toString()
    if (!taskId || !inspection.acceptedQuantity) continue
    const task = tasks.find((item) => item._id.toString() === taskId)
    if (!task || !task.orderId.equals(inspection.orderId)) continue
    const evidence = evidenceByTask.get(taskId) ?? []
    evidence.push(inspection)
    evidenceByTask.set(taskId, evidence)
  }
  const missingEvidence = tasks.filter((task) => !evidenceByTask.has(task._id.toString()))
  if (missingEvidence.length) {
    throw new HttpError(
      422,
      'Every selected task needs an approved quality inspection linked to that task with accepted quantity. No payable amount was calculated.',
      'QUALITY_EVIDENCE_REQUIRED',
    )
  }

  const workEvidence = tasks.map((task) => ({
    taskId: task._id,
    orderId: task.orderId,
    title: task.title,
    quantity: task.quantity,
    isRework: reworkIds.has(task._id.toString()),
  }))
  const qualityEvidence = tasks.flatMap((task) => (evidenceByTask.get(task._id.toString()) ?? []).map((inspection) => ({
    inspectionId: inspection._id,
    taskId: task._id,
    inspectionReference: inspection.inspectionReference,
    acceptedQuantity: inspection.acceptedQuantity,
    rejectedQuantity: inspection.rejectedQuantity,
  })))
  return { workEvidence, qualityEvidence }
}

export async function createMemberSettlementProposal(req, res, next) {
  try {
    const parsed = parseProposalBody(req.body)
    const ownerFilter = {
      shgId: tenantIdFromUser(req.user),
      leaderId: req.user._id,
      traceId: parsed.traceId,
    }
    let existing = await MemberSettlementProposal.findOne(ownerFilter).populate({ path: 'memberId', select: 'name' }).lean()
    if (existing) {
      if (!sameProposal(existing, parsed)) {
        throw new HttpError(409, 'This trace ID is already associated with different settlement data.', 'SETTLEMENT_TRACE_CONFLICT')
      }
      return res.status(200).json({ proposal: serializeProposal(existing) })
    }

    await clearInactiveClaims(req.user, parsed.allTaskIds)
    const { workEvidence, qualityEvidence } = await validateSettlementEvidence(req.user, parsed)
    let proposal
    try {
      proposal = await MemberSettlementProposal.create({
        ...ownerFilter,
        memberId: parsed.memberId,
        proposedAmountMinor: parsed.proposedAmountMinor,
        approvedAmountMinor: null,
        settledAmountMinor: 0,
        currency: parsed.currency,
        basisDescription: parsed.basisDescription,
        reworkTreatment: parsed.reworkTreatment,
        workEvidence,
        qualityEvidence,
        state: 'pending',
        expiresAt: new Date(Date.now() + proposalTtlMs),
        auditHistory: [{
          action: 'created',
          actorId: req.user._id,
          timestamp: new Date(),
          traceId: parsed.traceId,
        }],
      })
      await SettlementTaskClaim.insertMany(parsed.allTaskIds.map((taskId) => ({
        shgId: ownerFilter.shgId,
        memberId: parsed.memberId,
        taskId,
        proposalId: proposal._id,
        active: true,
      })), { ordered: true })
    } catch (error) {
      if (proposal?._id) {
        await SettlementTaskClaim.deleteMany({ proposalId: proposal._id })
        await MemberSettlementProposal.deleteOne({ _id: proposal._id, shgId: ownerFilter.shgId })
      }
      if (error?.code === 11000) {
        existing = await MemberSettlementProposal.findOne(ownerFilter).populate({ path: 'memberId', select: 'name' }).lean()
        if (existing) {
          if (!sameProposal(existing, parsed)) {
            throw new HttpError(409, 'This trace ID is already associated with different settlement data.', 'SETTLEMENT_TRACE_CONFLICT')
          }
          return res.status(200).json({ proposal: serializeProposal(existing) })
        }
        throw new HttpError(409, 'One or more work tasks are already reserved by another settlement.', 'TASK_ALREADY_RESERVED')
      }
      throw error
    }
    proposal = await MemberSettlementProposal.findById(proposal._id)
      .populate({ path: 'memberId', select: 'name' })
      .lean()
    return res.status(201).json({ proposal: serializeProposal(proposal) })
  } catch (error) {
    return next(error)
  }
}

export async function listMemberSettlementProposals(req, res, next) {
  try {
    const proposals = await MemberSettlementProposal.find(tenantFilter(req.user, { leaderId: req.user._id }))
      .sort({ createdAt: -1, _id: -1 })
      .limit(300)
      .populate({ path: 'memberId', select: 'name' })
      .lean()
    const current = await Promise.all(proposals.map(expireProposalIfNeeded))
    return res.json({ proposals: current.map(serializeProposal) })
  } catch (error) {
    return next(error)
  }
}

export async function getMemberSettlementProposal(req, res, next) {
  try {
    const proposal = await findOwnedProposal(req.user, req.params.proposalId)
    const current = await expireProposalIfNeeded(proposal)
    return res.json({ proposal: serializeProposal(current) })
  } catch (error) {
    return next(error)
  }
}

async function decideProposal(req, res, next, decision) {
  try {
    const allowedKeys = decision === 'reject' ? ['reason'] : []
    requireObjectBody(req.body)
    onlyKeys(req.body, allowedKeys)
    const reason = decision === 'reject' && req.body.reason !== undefined
      ? requiredString(req.body.reason, 'Rejection reason', { max: 500 })
      : null
    let proposal = await findOwnedProposal(req.user, req.params.proposalId)
    if (proposal.state === 'pending' && proposal.expiresAt <= new Date()) {
      proposal = await expireProposalIfNeeded(proposal)
      throw new HttpError(410, 'This settlement proposal has expired.', 'SETTLEMENT_PROPOSAL_EXPIRED')
    }
    const targetState = decision === 'approve' ? 'approved' : 'rejected'
    if (proposal.state === targetState) {
      const actorId = decision === 'approve' ? proposal.approvedBy : proposal.rejectedBy
      if (actorId?.toString() === req.user._id.toString()) {
        return res.json({ proposal: serializeProposal(proposal) })
      }
    }
    if (proposal.state === 'expired') {
      throw new HttpError(410, 'This settlement proposal has expired.', 'SETTLEMENT_PROPOSAL_EXPIRED')
    }
    if (proposal.state !== 'pending') {
      throw new HttpError(409, 'This settlement proposal has already been decided.', 'SETTLEMENT_ALREADY_DECIDED')
    }

    const now = new Date()
    const update = decision === 'approve'
      ? {
        $set: { state: 'approved', approvedAmountMinor: proposal.proposedAmountMinor, approvedAt: now, approvedBy: req.user._id },
        $push: {
          auditHistory: {
            action: 'approved',
            actorId: req.user._id,
            timestamp: now,
            traceId: proposal.traceId,
          },
        },
      }
      : {
        $set: {
          state: 'rejected',
          rejectedAt: now,
          rejectedBy: req.user._id,
          rejectionReason: reason,
        },
        $push: {
          auditHistory: {
            action: 'rejected',
            actorId: req.user._id,
            timestamp: now,
            traceId: proposal.traceId,
            reason,
          },
        },
      }
    const updated = await MemberSettlementProposal.findOneAndUpdate(
      {
        _id: proposal._id,
        shgId: proposal.shgId,
        leaderId: req.user._id,
        state: 'pending',
        expiresAt: { $gt: now },
      },
      update,
      { new: true },
    ).populate({ path: 'memberId', select: 'name' }).lean()

    if (updated) {
      if (decision === 'reject') await releaseTaskClaims(updated._id)
      return res.json({ proposal: serializeProposal(updated) })
    }
    proposal = await findOwnedProposal(req.user, req.params.proposalId)
    if (proposal.state === targetState) {
      const actorId = decision === 'approve' ? proposal.approvedBy : proposal.rejectedBy
      if (actorId?.toString() === req.user._id.toString()) {
        return res.json({ proposal: serializeProposal(proposal) })
      }
    }
    if (proposal.state === 'pending' && proposal.expiresAt <= new Date()) {
      await expireProposalIfNeeded(proposal)
      throw new HttpError(410, 'This settlement proposal has expired.', 'SETTLEMENT_PROPOSAL_EXPIRED')
    }
    throw new HttpError(409, 'The settlement proposal changed while the decision was being saved.', 'SETTLEMENT_STATE_CHANGED')
  } catch (error) {
    return next(error)
  }
}

export async function approveMemberSettlementProposal(req, res, next) {
  return decideProposal(req, res, next, 'approve')
}

export async function rejectMemberSettlementProposal(req, res, next) {
  return decideProposal(req, res, next, 'reject')
}

function parsePaymentBody(body) {
  requireObjectBody(body)
  onlyKeys(body, [
    'traceId',
    'amountMinor',
    'paidAt',
    'paymentMethod',
    'transactionReference',
    'evidenceDescription',
  ])
  if (!paymentMethods.has(body.paymentMethod)) {
    throw new HttpError(400, 'Select a supported payment method.', 'VALIDATION_ERROR')
  }
  const transactionReference = optionalString(body.transactionReference, 'Transaction reference', 160) || null
  const evidenceDescription = requiredString(body.evidenceDescription, 'Payment evidence', { max: 500 })
  if (body.paymentMethod !== 'cash' && !transactionReference) {
    throw new HttpError(400, 'A transaction reference is required for non-cash settlement payments.', 'PAYMENT_EVIDENCE_REQUIRED')
  }
  return {
    traceId: parseTraceId(body.traceId),
    amountMinor: boundedInteger(body.amountMinor, 'Settlement amount in paise', { min: 1, max: maxAmountMinor }),
    paidAt: parseDate(body.paidAt, 'Payment date'),
    paymentMethod: body.paymentMethod,
    transactionReference,
    evidenceDescription,
  }
}

function samePayment(existing, parsed) {
  return existing.amountMinor === parsed.amountMinor
    && existing.paidAt.getTime() === parsed.paidAt.getTime()
    && existing.paymentMethod === parsed.paymentMethod
    && (existing.transactionReference ?? null) === parsed.transactionReference
    && existing.evidenceDescription === parsed.evidenceDescription
}

export async function recordMemberSettlementPayment(req, res, next) {
  try {
    const parsed = parsePaymentBody(req.body)
    let proposal = await findOwnedProposal(req.user, req.params.proposalId)
    const existing = proposal.payments.find((payment) => payment.traceId === parsed.traceId)
    if (existing) {
      if (!samePayment(existing, parsed)) {
        throw new HttpError(409, 'This trace ID is already associated with different settlement payment details.', 'SETTLEMENT_PAYMENT_TRACE_CONFLICT')
      }
      return res.status(200).json({ proposal: serializeProposal(proposal) })
    }
    proposal = await expireProposalIfNeeded(proposal)
    if (!['approved', 'partially_settled'].includes(proposal.state)) {
      throw new HttpError(409, 'A settlement payment can only be recorded after leader approval.', 'SETTLEMENT_NOT_APPROVED')
    }

    const now = new Date()
    const payment = {
      traceId: parsed.traceId,
      amountMinor: parsed.amountMinor,
      paidAt: parsed.paidAt,
      paymentMethod: parsed.paymentMethod,
      transactionReference: parsed.transactionReference,
      evidenceDescription: parsed.evidenceDescription,
      actorId: req.user._id,
      recordedAt: now,
    }
    const auditEntry = {
      action: 'payment_recorded',
      actorId: req.user._id,
      timestamp: now,
      traceId: parsed.traceId,
    }
    const updated = await MemberSettlementProposal.findOneAndUpdate(
      {
        _id: proposal._id,
        shgId: proposal.shgId,
        leaderId: req.user._id,
        state: { $in: ['approved', 'partially_settled'] },
        'payments.traceId': { $ne: parsed.traceId },
        $expr: {
          $lte: [
            { $add: ['$settledAmountMinor', parsed.amountMinor] },
            '$approvedAmountMinor',
          ],
        },
      },
      [{
        $set: {
          settledAmountMinor: { $add: ['$settledAmountMinor', parsed.amountMinor] },
          payments: { $concatArrays: [{ $ifNull: ['$payments', []] }, { $literal: [payment] }] },
          auditHistory: { $concatArrays: [{ $ifNull: ['$auditHistory', []] }, { $literal: [auditEntry] }] },
          state: {
            $cond: [
              { $eq: [{ $add: ['$settledAmountMinor', parsed.amountMinor] }, '$approvedAmountMinor'] },
              'settled',
              'partially_settled',
            ],
          },
        },
      }],
      { new: true },
    ).populate({ path: 'memberId', select: 'name' }).lean()

    if (!updated) {
      const current = await findOwnedProposal(req.user, req.params.proposalId)
      const racedPayment = current.payments.find((item) => item.traceId === parsed.traceId)
      if (racedPayment) {
        if (!samePayment(racedPayment, parsed)) {
          throw new HttpError(409, 'This trace ID is already associated with different settlement payment details.', 'SETTLEMENT_PAYMENT_TRACE_CONFLICT')
        }
        return res.status(200).json({ proposal: serializeProposal(current) })
      }
      const remaining = (current.approvedAmountMinor ?? 0) - current.settledAmountMinor
      throw new HttpError(
        409,
        parsed.amountMinor > remaining
          ? `The settlement exceeds the approved remaining amount of ${remaining} paise.`
          : 'This settlement proposal changed and the payment was not recorded.',
        parsed.amountMinor > remaining ? 'SETTLEMENT_OVERPAYMENT' : 'SETTLEMENT_STATE_CHANGED',
      )
    }
    return res.status(201).json({ proposal: serializeProposal(updated) })
  } catch (error) {
    return next(error)
  }
}

export async function getOwnMemberSettlements(req, res, next) {
  try {
    const proposals = await MemberSettlementProposal.find(tenantFilter(req.user, { memberId: req.user._id }))
      .sort({ createdAt: -1, _id: -1 })
      .limit(300)
      .lean()
    const current = await Promise.all(proposals.map(expireProposalIfNeeded))
    const summary = current.reduce((totals, proposal) => {
      if (proposal.state === 'pending') totals.awaitingApprovalMinor += proposal.proposedAmountMinor
      if (['approved', 'partially_settled', 'settled'].includes(proposal.state)) {
        totals.approvedAmountMinor += proposal.approvedAmountMinor ?? 0
        totals.settledAmountMinor += proposal.settledAmountMinor
        totals.pendingAmountMinor += (proposal.approvedAmountMinor ?? 0) - proposal.settledAmountMinor
      }
      return totals
    }, {
      awaitingApprovalMinor: 0,
      approvedAmountMinor: 0,
      pendingAmountMinor: 0,
      settledAmountMinor: 0,
    })
    return res.json({
      currency: 'INR',
      summary,
      proposals: current.map(serializeProposal),
    })
  } catch (error) {
    return next(error)
  }
}
