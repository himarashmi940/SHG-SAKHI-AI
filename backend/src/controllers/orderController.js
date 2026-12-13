import mongoose from 'mongoose'
import Order from '../models/Order.js'
import User from '../models/User.js'
import { createOrderRecord, serializeOrder } from '../services/orderService.js'
import { HttpError } from '../utils/httpError.js'
import { parseOrderDeadline } from '../utils/orderValidation.js'
import { tenantFilter, tenantIdFromUser } from '../utils/tenant.js'
import { boundedInteger, onlyKeys, requireObjectBody, requiredString } from '../utils/validation.js'

const orderStatuses = new Set(Order.schema.path('status').enumValues)
const statusTransitions = new Map([
  ['received', new Set(['accepted', 'cancelled'])],
  ['accepted', new Set(['in_production', 'cancelled'])],
  ['in_production', new Set(['quality_check'])],
  ['quality_check', new Set(['in_production', 'ready'])],
  ['ready', new Set(['completed'])],
  ['completed', new Set()],
  ['cancelled', new Set()],
])
const allowedCreateFields = ['orderNumber', 'product', 'quantity', 'deadline']
const allowedUpdateFields = ['orderNumber', 'product', 'quantity', 'deadline']
const allowedListParameters = ['page', 'limit', 'status']
const defaultPage = 1
const defaultLimit = 20
const maxPage = 1_000_000
const maxLimit = 100

function parsePageParameter(value, field, defaultValue, maximum) {
  if (value === undefined) return defaultValue
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) {
    throw new HttpError(400, `${field} must be a positive integer.`, 'VALIDATION_ERROR')
  }
  return boundedInteger(Number(value), field, { min: 1, max: maximum })
}

function makeAuditEntry(action, actorId, changes) {
  return {
    action,
    actorId,
    timestamp: new Date(),
    changes,
  }
}

function auditValue(value) {
  if (value === null || value === undefined) return null
  if (value instanceof Date) return value.toISOString()
  if (Array.isArray(value)) return value.map((item) => item.toString())
  return value
}

async function findTenantOrder(req, orderId) {
  if (!mongoose.isObjectIdOrHexString(orderId)) {
    throw new HttpError(400, 'Order ID is invalid.', 'INVALID_ORDER_ID')
  }

  const order = await Order.findOne(
    tenantFilter(req.user, { _id: orderId }),
  ).lean()
  if (!order) throw new HttpError(404, 'The order could not be found.', 'ORDER_NOT_FOUND')
  return order
}

async function saveAuditedOrder(req, order, update, auditEntry) {
  const filter = tenantFilter(req.user, {
    _id: order._id,
    __v: order.__v ?? 0,
  })

  let updated
  try {
    updated = await Order.findOneAndUpdate(
      filter,
      {
        ...update,
        $push: { auditHistory: auditEntry },
        $inc: { __v: 1 },
      },
      { new: true, runValidators: true },
    ).lean()
  } catch (error) {
    if (error?.code === 11000) {
      throw new HttpError(409, 'An order with this order number already exists in your SHG.', 'ORDER_NUMBER_CONFLICT')
    }
    throw error
  }

  if (!updated) {
    throw new HttpError(409, 'The order changed while this request was being processed. Refresh and retry.', 'ORDER_CHANGED')
  }
  return updated
}

export async function createOrder(req, res, next) {
  try {
    requireObjectBody(req.body)
    onlyKeys(req.body, allowedCreateFields)

    const orderNumber = requiredString(req.body.orderNumber, 'Order number', { max: 80 })
    const product = requiredString(req.body.product, 'Product', { max: 200 })
    const quantity = boundedInteger(req.body.quantity, 'Quantity', {
      min: 1,
      max: Number.MAX_SAFE_INTEGER,
    })
    const deadline = parseOrderDeadline(req.body.deadline)
    const shgId = tenantIdFromUser(req.user)

    let order
    try {
      order = await createOrderRecord({
        shgId,
        actorId: req.user._id,
        orderNumber,
        product,
        quantity,
        deadline,
      })
    } catch (error) {
      if (error?.code === 11000) {
        throw new HttpError(409, 'An order with this order number already exists in your SHG.', 'ORDER_NUMBER_CONFLICT')
      }
      throw error
    }

    return res.status(201).json({ order: serializeOrder(order, { includeAudit: true }) })
  } catch (error) {
    return next(error)
  }
}

export async function listOrders(req, res, next) {
  try {
    onlyKeys(req.query, allowedListParameters)

    const page = parsePageParameter(req.query.page, 'Page', defaultPage, maxPage)
    const limit = parsePageParameter(req.query.limit, 'Limit', defaultLimit, maxLimit)
    const status = req.query.status
    if (status !== undefined && (typeof status !== 'string' || !orderStatuses.has(status))) {
      throw new HttpError(400, 'Status is not a supported order status.', 'VALIDATION_ERROR')
    }

    const filter = tenantFilter(req.user, status === undefined ? {} : { status })
    const skip = (page - 1) * limit
    const [orders, total] = await Promise.all([
      Order.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean(),
      Order.countDocuments(filter),
    ])

    return res.json({
      orders: orders.map(serializeOrder),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    })
  } catch (error) {
    return next(error)
  }
}

export async function getOrder(req, res, next) {
  try {
    const order = await findTenantOrder(req, req.params.orderId)
    return res.json({ order: serializeOrder(order, { includeAudit: true }) })
  } catch (error) {
    return next(error)
  }
}

export async function updateOrder(req, res, next) {
  try {
    requireObjectBody(req.body)
    onlyKeys(req.body, allowedUpdateFields)

    const order = await findTenantOrder(req, req.params.orderId)
    const updates = {}
    if (Object.hasOwn(req.body, 'orderNumber')) {
      updates.orderNumber = requiredString(req.body.orderNumber, 'Order number', { max: 80 })
    }
    if (Object.hasOwn(req.body, 'product')) {
      updates.product = requiredString(req.body.product, 'Product', { max: 200 })
    }
    if (Object.hasOwn(req.body, 'quantity')) {
      updates.quantity = boundedInteger(req.body.quantity, 'Quantity', {
        min: 1,
        max: Number.MAX_SAFE_INTEGER,
      })
    }
    if (Object.hasOwn(req.body, 'deadline')) {
      updates.deadline = parseOrderDeadline(req.body.deadline, { allowNull: true })
    }
    if (Object.keys(updates).length === 0) {
      throw new HttpError(400, 'At least one editable order field must be provided.', 'VALIDATION_ERROR')
    }

    const changes = Object.entries(updates)
      .filter(([field, value]) => auditValue(order[field]) !== auditValue(value))
      .map(([field, value]) => ({
        field,
        before: auditValue(order[field]),
        after: auditValue(value),
      }))
    if (changes.length === 0) {
      return res.json({ order: serializeOrder(order, { includeAudit: true }) })
    }

    if (
      Object.hasOwn(updates, 'orderNumber')
      && await Order.exists(tenantFilter(req.user, {
        _id: { $ne: order._id },
        orderNumber: updates.orderNumber,
      }))
    ) {
      throw new HttpError(409, 'An order with this order number already exists in your SHG.', 'ORDER_NUMBER_CONFLICT')
    }

    const updated = await saveAuditedOrder(
      req,
      order,
      { $set: updates },
      makeAuditEntry('updated', req.user._id, changes),
    )
    return res.json({ order: serializeOrder(updated, { includeAudit: true }) })
  } catch (error) {
    return next(error)
  }
}

export async function updateOrderStatus(req, res, next) {
  try {
    requireObjectBody(req.body)
    onlyKeys(req.body, ['status'])
    const nextStatus = requiredString(req.body.status, 'Status', { max: 40 })
    if (!orderStatuses.has(nextStatus)) {
      throw new HttpError(400, 'Status is not a supported order status.', 'VALIDATION_ERROR')
    }

    const order = await findTenantOrder(req, req.params.orderId)
    if (!statusTransitions.get(order.status)?.has(nextStatus)) {
      throw new HttpError(
        409,
        `Order status cannot transition from ${order.status} to ${nextStatus}.`,
        'INVALID_STATUS_TRANSITION',
      )
    }

    const action = nextStatus === 'accepted'
      ? 'accepted'
      : nextStatus === 'cancelled'
        ? 'cancelled'
        : 'status_transition'
    const updated = await saveAuditedOrder(
      req,
      order,
      { $set: { status: nextStatus } },
      makeAuditEntry(action, req.user._id, [
        { field: 'status', before: order.status, after: nextStatus },
      ]),
    )
    return res.json({ order: serializeOrder(updated, { includeAudit: true }) })
  } catch (error) {
    return next(error)
  }
}

export async function assignOrderMembers(req, res, next) {
  try {
    requireObjectBody(req.body)
    onlyKeys(req.body, ['assignedMemberIds'])
    if (!Array.isArray(req.body.assignedMemberIds)) {
      throw new HttpError(400, 'Assigned member IDs must be an array.', 'VALIDATION_ERROR')
    }

    const order = await findTenantOrder(req, req.params.orderId)
    const memberIds = req.body.assignedMemberIds
    if (!memberIds.every((memberId) => mongoose.isObjectIdOrHexString(memberId))) {
      throw new HttpError(400, 'One or more assigned member IDs are invalid or unavailable.', 'INVALID_ASSIGNED_MEMBERS')
    }

    const normalizedMemberIds = memberIds.map((memberId) => new mongoose.Types.ObjectId(memberId))
    const normalizedIds = normalizedMemberIds.map((memberId) => memberId.toString())
    if (new Set(normalizedIds).size !== normalizedIds.length) {
      throw new HttpError(400, 'Duplicate assigned member IDs are not allowed.', 'DUPLICATE_ASSIGNED_MEMBERS')
    }

    const eligibleMembers = await User.find(
      tenantFilter(req.user, {
        _id: { $in: normalizedMemberIds },
        role: 'member',
        accountStatus: 'active',
      }),
    ).select('_id').lean()
    if (eligibleMembers.length !== normalizedMemberIds.length) {
      throw new HttpError(
        400,
        'One or more assigned member IDs are invalid or unavailable.',
        'INVALID_ASSIGNED_MEMBERS',
      )
    }

    const currentIds = (order.assignedMemberIds ?? []).map((memberId) => memberId.toString())
    if (
      currentIds.length === normalizedIds.length
      && currentIds.every((memberId, index) => memberId === normalizedIds[index])
    ) {
      return res.json({ order: serializeOrder(order, { includeAudit: true }) })
    }

    const updated = await saveAuditedOrder(
      req,
      order,
      { $set: { assignedMemberIds: normalizedMemberIds } },
      makeAuditEntry('members_assigned', req.user._id, [
        { field: 'assignedMemberIds', before: currentIds, after: normalizedIds },
      ]),
    )
    return res.json({ order: serializeOrder(updated, { includeAudit: true }) })
  } catch (error) {
    return next(error)
  }
}
