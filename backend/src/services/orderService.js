import Order from '../models/Order.js'
import { HttpError } from '../utils/httpError.js'

function auditValue(value) {
  if (value === null || value === undefined) return null
  if (value instanceof Date) return value.toISOString()
  return value
}

function makeAuditEntry(actorId, changes) {
  return {
    action: 'created',
    actorId,
    timestamp: new Date(),
    changes,
  }
}

export function serializeOrder(order, { includeAudit = false } = {}) {
  const serializedOrder = {
    id: order._id.toString(),
    orderNumber: order.orderNumber,
    product: order.product,
    quantity: order.quantity,
    deadline: order.deadline ?? null,
    status: order.status,
    assignedMemberIds: (order.assignedMemberIds ?? []).map((memberId) => memberId.toString()),
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
  }
  if (order.sourceProposalId) {
    serializedOrder.sourceProposalId = order.sourceProposalId.toString()
  }
  if (includeAudit) {
    serializedOrder.auditHistory = (order.auditHistory ?? []).map((entry) => ({
      action: entry.action,
      actorId: entry.actorId.toString(),
      timestamp: entry.timestamp,
      changes: entry.changes.map((change) => ({
        field: change.field,
        before: auditValue(change.before),
        after: auditValue(change.after),
      })),
    }))
  }
  return serializedOrder
}

export async function createOrderRecord({
  shgId,
  actorId,
  orderId,
  orderNumber,
  product,
  quantity,
  deadline,
  sourceProposalId,
}) {
  if (await Order.exists({ shgId, orderNumber })) {
    throw new HttpError(409, 'An order with this order number already exists in your SHG.', 'ORDER_NUMBER_CONFLICT')
  }

  const orderData = {
    ...(orderId ? { _id: orderId } : {}),
    shgId,
    orderNumber,
    product,
    quantity,
    status: 'received',
    auditHistory: [
      makeAuditEntry(actorId, [
        { field: 'orderNumber', before: null, after: orderNumber },
        { field: 'product', before: null, after: product },
        { field: 'quantity', before: null, after: quantity },
        { field: 'deadline', before: null, after: auditValue(deadline) },
        { field: 'status', before: null, after: 'received' },
      ]),
    ],
  }
  if (deadline !== undefined && deadline !== null) orderData.deadline = deadline
  if (sourceProposalId) orderData.sourceProposalId = sourceProposalId

  return Order.create(orderData)
}
