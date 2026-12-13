import mongoose from 'mongoose'
import CustomerReceivable from '../models/CustomerReceivable.js'
import MemberSettlementProposal from '../models/MemberSettlementProposal.js'
import Order from '../models/Order.js'
import QualityInspection from '../models/QualityInspection.js'
import QualityReworkProposal from '../models/QualityReworkProposal.js'
import User from '../models/User.js'
import WorkTask from '../models/WorkTask.js'
import { HttpError } from '../utils/httpError.js'
import { tenantFilter, tenantIdFromUser } from '../utils/tenant.js'

const orderStatuses = new Set(['received', 'accepted', 'in_production', 'quality_check', 'ready', 'completed', 'cancelled'])
const invoiceStatuses = new Set(['pending', 'partially_paid', 'paid', 'voided'])
const settlementStates = new Set(['pending', 'approved', 'partially_settled', 'settled', 'rejected', 'expired'])

function parseDate(value, label, inclusiveEnd = false) {
  if (value === undefined) return null
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new HttpError(400, `${label} must use YYYY-MM-DD format.`, 'VALIDATION_ERROR')
  }
  const date = new Date(`${value}T00:00:00.000Z`)
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new HttpError(400, `${label} is not a valid date.`, 'VALIDATION_ERROR')
  }
  if (inclusiveEnd) date.setUTCDate(date.getUTCDate() + 1)
  return date
}

function parseObjectId(value, label) {
  if (value === undefined) return null
  if (!mongoose.isObjectIdOrHexString(value)) {
    throw new HttpError(400, `${label} is invalid.`, 'VALIDATION_ERROR')
  }
  return new mongoose.Types.ObjectId(value)
}

function serializeOrder(order) {
  return {
    id: order._id.toString(),
    orderNumber: order.orderNumber,
    product: order.product,
    quantity: order.quantity,
    deadline: order.deadline ?? null,
    status: order.status,
    createdAt: order.createdAt,
  }
}

function moneyTotals(receivables) {
  const totals = { invoiceCount: 0, invoicedMinor: 0, receivedMinor: 0, outstandingMinor: 0 }
  const byStatus = new Map()
  for (const receivable of receivables) {
    byStatus.set(receivable.state, (byStatus.get(receivable.state) ?? 0) + 1)
    if (receivable.state === 'voided') continue
    totals.invoiceCount += 1
    totals.invoicedMinor += receivable.amountDueMinor
    totals.receivedMinor += receivable.amountReceivedMinor
    totals.outstandingMinor += receivable.amountDueMinor - receivable.amountReceivedMinor
  }
  return {
    ...totals,
    byStatus: [...byStatus].map(([status, count]) => ({ status, count })),
  }
}

function settlementTotals(proposals) {
  const totals = {
    proposedMinor: 0,
    approvedMinor: 0,
    paidMinor: 0,
    pendingApprovalMinor: 0,
    approvedOutstandingMinor: 0,
  }
  const members = new Map()
  for (const proposal of proposals) {
    const memberId = proposal.memberId?._id?.toString() ?? proposal.memberId?.toString()
    const memberName = proposal.memberId?.name ?? 'Member unavailable'
    const member = members.get(memberId) ?? {
      memberId,
      memberName,
      proposalCount: 0,
      proposedMinor: 0,
      approvedMinor: 0,
      paidMinor: 0,
      pendingApprovalMinor: 0,
      approvedOutstandingMinor: 0,
    }
    member.proposalCount += 1
    member.proposedMinor += proposal.proposedAmountMinor
    totals.proposedMinor += proposal.proposedAmountMinor
    if (proposal.state === 'pending') {
      member.pendingApprovalMinor += proposal.proposedAmountMinor
      totals.pendingApprovalMinor += proposal.proposedAmountMinor
    }
    if (proposal.approvedAmountMinor !== null && proposal.approvedAmountMinor !== undefined) {
      member.approvedMinor += proposal.approvedAmountMinor
      member.approvedOutstandingMinor += proposal.approvedAmountMinor - proposal.settledAmountMinor
      totals.approvedMinor += proposal.approvedAmountMinor
      totals.approvedOutstandingMinor += proposal.approvedAmountMinor - proposal.settledAmountMinor
    }
    member.paidMinor += proposal.settledAmountMinor
    totals.paidMinor += proposal.settledAmountMinor
    members.set(memberId, member)
  }
  return { ...totals, byMember: [...members.values()] }
}

export async function getReports(req, res, next) {
  try {
    if (req.user.role !== 'leader') {
      throw new HttpError(403, 'Reports are available to SHG leaders only.', 'FORBIDDEN')
    }
    const startDate = parseDate(req.query.startDate, 'Start date')
    const endDate = parseDate(req.query.endDate, 'End date', true)
    if (startDate && endDate && startDate >= endDate) {
      throw new HttpError(400, 'Start date must be on or before end date.', 'INVALID_DATE_RANGE')
    }
    const orderId = parseObjectId(req.query.orderId, 'Order ID')
    const memberId = parseObjectId(req.query.memberId, 'Member ID')
    const orderStatus = req.query.orderStatus
    const paymentStatus = req.query.paymentStatus
    if (orderStatus !== undefined && !orderStatuses.has(orderStatus)) {
      throw new HttpError(400, 'Order status is not supported.', 'VALIDATION_ERROR')
    }
    if (paymentStatus !== undefined && !invoiceStatuses.has(paymentStatus)) {
      throw new HttpError(400, 'Payment status is not supported.', 'VALIDATION_ERROR')
    }
    const settlementStatus = req.query.settlementStatus
    if (settlementStatus !== undefined && !settlementStates.has(settlementStatus)) {
      throw new HttpError(400, 'Settlement status is not supported.', 'VALIDATION_ERROR')
    }
    if (memberId) {
      const memberExists = await User.exists(tenantFilter(req.user, {
        _id: memberId,
        role: 'member',
        accountStatus: 'active',
      }))
      if (!memberExists) throw new HttpError(404, 'The active SHG member could not be found.', 'MEMBER_NOT_FOUND')
    }

    const shgId = tenantIdFromUser(req.user)
    const createdAt = {}
    if (startDate) createdAt.$gte = startDate
    if (endDate) createdAt.$lt = endDate
    const dateFilter = Object.keys(createdAt).length ? { createdAt } : {}
    const hasOrderScope = Boolean(orderId || orderStatus)
    const orderFilter = {
      ...tenantFilter(req.user, { ...dateFilter }),
      ...(orderId ? { _id: orderId } : {}),
      ...(orderStatus ? { status: orderStatus } : {}),
    }
    let orders = await Order.find(orderFilter).sort({ createdAt: -1 }).lean()
    const statusFilteredOrderIds = orderStatus ? orders.map((order) => order._id) : null
    let relatedOrderFilter = statusFilteredOrderIds
      ? { orderId: { $in: statusFilteredOrderIds } }
      : orderId
        ? { orderId }
        : {}
    const tasks = await WorkTask.find(tenantFilter(req.user, {
      ...dateFilter,
      ...relatedOrderFilter,
      ...(memberId ? { assignedTo: memberId } : {}),
    }))
      .sort({ updatedAt: -1 })
      .populate({ path: 'assignedTo', match: { shgId, role: 'member' }, select: 'name' })
      .lean()
    let memberOrderIds = null
    if (memberId) {
      const taskOrderIds = new Set(tasks.map((task) => task.orderId?.toString()).filter(Boolean))
      const selectedMemberOrderIds = new Set([
        ...taskOrderIds,
        ...orders
          .filter((order) => order.assignedMemberIds.some((assignedId) => assignedId.toString() === memberId.toString()))
          .map((order) => order._id.toString()),
      ])
      memberOrderIds = [...selectedMemberOrderIds].map((id) => new mongoose.Types.ObjectId(id))
      orders = orders.filter((order) => selectedMemberOrderIds.has(order._id.toString()))
      if (hasOrderScope) relatedOrderFilter = { orderId: { $in: orders.map((order) => order._id) } }
    }
    const evidenceOrderFilter = hasOrderScope
      ? { 'workEvidence.orderId': { $in: orders.map((order) => order._id) } }
      : {}
    const customerOrderFilter = memberOrderIds
      ? { orderId: { $in: memberOrderIds } }
      : relatedOrderFilter
    const [inspections, reworkProposals, receivables, settlementProposals] = await Promise.all([
      QualityInspection.find(tenantFilter(req.user, {
        ...dateFilter,
        state: 'approved',
        ...relatedOrderFilter,
        ...(memberId ? { workTaskId: { $in: tasks.map((task) => task._id) } } : {}),
      })).sort({ inspectionDate: -1 }).lean(),
      QualityReworkProposal.find(tenantFilter(req.user, {
        ...dateFilter,
        ...relatedOrderFilter,
        ...(memberId ? { 'assignments.memberId': memberId } : {}),
      })).select('state inspectionId orderId createdAt').lean(),
      CustomerReceivable.find(tenantFilter(req.user, {
        ...dateFilter,
        ...customerOrderFilter,
        ...(paymentStatus ? { state: paymentStatus } : {}),
      })).sort({ createdAt: -1 }).lean(),
      MemberSettlementProposal.find(tenantFilter(req.user, {
        ...dateFilter,
        ...(memberId ? { memberId } : {}),
        ...evidenceOrderFilter,
        ...(settlementStatus ? { state: settlementStatus } : {}),
      }))
        .sort({ createdAt: -1 })
        .populate({ path: 'memberId', select: 'name' })
        .lean(),
    ])

    const statusCounts = new Map()
    for (const order of orders) statusCounts.set(order.status, (statusCounts.get(order.status) ?? 0) + 1)
    const taskMembers = new Map()
    const taskStatuses = new Map()
    const taskOrders = new Map()
    for (const task of tasks) {
      const memberIdValue = task.assignedTo?._id?.toString() ?? null
      const memberName = task.assignedTo?.name ?? 'Member unavailable'
      const memberKey = memberIdValue ?? 'unassigned'
      const member = taskMembers.get(memberKey) ?? {
        memberId: memberIdValue,
        memberName,
        taskCount: 0,
        completedTasks: 0,
        allocatedQuantity: 0,
        completedQuantity: 0,
        averageProgress: 0,
        progressTotal: 0,
      }
      member.taskCount += 1
      member.completedTasks += task.status === 'completed' ? 1 : 0
      member.allocatedQuantity += task.quantity
      member.completedQuantity += task.status === 'completed' ? task.quantity : 0
      member.progressTotal += task.progress
      taskMembers.set(memberKey, member)
      taskStatuses.set(task.status, (taskStatuses.get(task.status) ?? 0) + 1)
      const taskOrderId = task.orderId?.toString() ?? 'unlinked'
      const groupedOrder = taskOrders.get(taskOrderId) ?? { orderId: taskOrderId === 'unlinked' ? null : taskOrderId, taskCount: 0, allocatedQuantity: 0, completedQuantity: 0 }
      groupedOrder.taskCount += 1
      groupedOrder.allocatedQuantity += task.quantity
      groupedOrder.completedQuantity += task.status === 'completed' ? task.quantity : 0
      taskOrders.set(taskOrderId, groupedOrder)
    }
    const memberProgress = [...taskMembers.values()].map(({ progressTotal, ...member }) => ({
      ...member,
      averageProgress: member.taskCount ? Math.round(progressTotal / member.taskCount) : 0,
    }))
    const defectQuantities = new Map()
    for (const inspection of inspections) {
      for (const defect of inspection.defects) {
        defectQuantities.set(defect.category, (defectQuantities.get(defect.category) ?? 0) + defect.quantity)
      }
    }
    const approvedInspectionSummary = inspections.reduce((summary, inspection) => {
      summary.inspectedQuantity += inspection.inspectedQuantity
      summary.acceptedQuantity += inspection.acceptedQuantity
      summary.rejectedQuantity += inspection.rejectedQuantity
      return summary
    }, { inspectedQuantity: 0, acceptedQuantity: 0, rejectedQuantity: 0 })
    const paymentSummary = moneyTotals(receivables)
    const settlementSummary = settlementTotals(settlementProposals)
    const orderById = new Map(orders.map((order) => [order._id.toString(), order]))

    return res.json({
      filters: {
        startDate: req.query.startDate ?? null,
        endDate: req.query.endDate ?? null,
        orderId: orderId?.toString() ?? null,
        memberId: memberId?.toString() ?? null,
        orderStatus: orderStatus ?? null,
        paymentStatus: paymentStatus ?? null,
      },
      orders: {
        total: orders.length,
        completed: orders.filter((order) => order.status === 'completed').length,
        pending: orders.filter((order) => !['completed', 'cancelled'].includes(order.status)).length,
        byStatus: [...statusCounts].map(([status, count]) => ({ status, count })),
        items: orders.map(serializeOrder),
      },
      production: {
        activeOrders: orders.filter((order) => ['in_production', 'quality_check'].includes(order.status)).length,
        tasksByStatus: [...taskStatuses].map(([status, count]) => ({ status, count })),
        memberProgress,
        tasks: tasks.map((task) => ({
          id: task._id.toString(),
          title: task.title,
          stage: task.stage,
          status: task.status,
          progress: task.progress,
          quantity: task.quantity,
          dueAt: task.dueAt ?? null,
          orderId: task.orderId?.toString() ?? null,
          orderNumber: orderById.get(task.orderId?.toString())?.orderNumber ?? null,
          memberId: task.assignedTo?._id?.toString() ?? null,
          memberName: task.assignedTo?.name ?? null,
        })),
      },
      workAllocation: {
        byMember: memberProgress,
        byOrder: [...taskOrders.values()],
      },
      quality: {
        totalInspections: inspections.length,
        ...approvedInspectionSummary,
        defectsByCategory: [...defectQuantities].map(([category, quantity]) => ({ category, quantity })),
        inspections: inspections.map((inspection) => ({
          id: inspection._id.toString(),
          orderId: inspection.orderId.toString(),
          inspectionReference: inspection.inspectionReference,
          status: inspection.status,
          inspectedQuantity: inspection.inspectedQuantity,
          acceptedQuantity: inspection.acceptedQuantity,
          rejectedQuantity: inspection.rejectedQuantity,
          inspectionDate: inspection.inspectionDate,
          defects: inspection.defects.map(({ category, quantity }) => ({ category, quantity })),
        })),
        reworkByStatus: [...reworkProposals.reduce((counts, proposal) => {
          counts.set(proposal.state, (counts.get(proposal.state) ?? 0) + 1)
          return counts
        }, new Map())].map(([status, count]) => ({ status, count })),
      },
      financial: {
        customer: paymentSummary,
        settlements: settlementSummary,
      },
    })
  } catch (error) {
    return next(error)
  }
}
