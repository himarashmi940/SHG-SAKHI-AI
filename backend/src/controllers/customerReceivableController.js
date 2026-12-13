import mongoose from 'mongoose'
import CustomerReceivable from '../models/CustomerReceivable.js'
import Order from '../models/Order.js'
import { HttpError } from '../utils/httpError.js'
import { tenantFilter, tenantIdFromUser } from '../utils/tenant.js'
import { boundedInteger, onlyKeys, optionalString, requireObjectBody, requiredString } from '../utils/validation.js'

const traceIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const eligibleOrderStatuses = new Set(['accepted', 'in_production', 'quality_check', 'ready', 'completed'])
const paymentMethods = new Set(['cash', 'upi', 'bank_transfer', 'cheque', 'other'])
const maxAmountMinor = 1_000_000_000_000

function parseTraceId(value) {
  const traceId = requiredString(value, 'Trace ID', { max: 36 })
  if (!traceIdPattern.test(traceId)) throw new HttpError(400, 'Trace ID must be a UUID.', 'VALIDATION_ERROR')
  return traceId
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

function serializeReceivable(receivable) {
  return {
    id: receivable._id.toString(),
    traceId: receivable.traceId,
    orderId: receivable.orderId.toString(),
    orderNumber: receivable.orderNumber,
    product: receivable.product,
    invoiceReference: receivable.invoiceReference,
    currency: receivable.currency,
    amountDueMinor: receivable.amountDueMinor,
    amountReceivedMinor: receivable.amountReceivedMinor,
    outstandingMinor: receivable.amountDueMinor - receivable.amountReceivedMinor,
    state: receivable.state,
    receipts: receivable.receipts.map((receipt) => ({
      traceId: receipt.traceId,
      amountMinor: receipt.amountMinor,
      paidAt: receipt.paidAt,
      paymentMethod: receipt.paymentMethod,
      transactionReference: receipt.transactionReference ?? null,
      evidenceNote: receipt.evidenceNote ?? null,
      recordedBy: receipt.recordedBy.toString(),
      recordedAt: receipt.recordedAt,
    })),
    createdAt: receivable.createdAt,
    createdBy: receivable.createdBy.toString(),
    voidedAt: receivable.voidedAt ?? null,
    voidReason: receivable.voidReason ?? null,
    auditHistory: receivable.auditHistory.map((entry) => ({
      action: entry.action,
      actorId: entry.actorId.toString(),
      timestamp: entry.timestamp,
      traceId: entry.traceId,
      reason: entry.reason ?? null,
    })),
  }
}

function parseReceivableBody(body) {
  requireObjectBody(body)
  onlyKeys(body, ['traceId', 'orderId', 'invoiceReference', 'amountDueMinor', 'currency'])
  const currency = requiredString(body.currency, 'Currency', { max: 3 }).toUpperCase()
  if (currency !== 'INR') throw new HttpError(400, 'Only INR customer invoices are supported.', 'CURRENCY_NOT_SUPPORTED')
  return {
    traceId: parseTraceId(body.traceId),
    orderId: parseObjectId(body.orderId, 'Order ID'),
    invoiceReference: requiredString(body.invoiceReference, 'Invoice reference', { max: 120 }),
    amountDueMinor: boundedInteger(body.amountDueMinor, 'Invoice amount in paise', { min: 1, max: maxAmountMinor }),
    currency,
  }
}

function sameReceivable(existing, parsed) {
  return existing.orderId.toString() === parsed.orderId.toString()
    && existing.invoiceReference === parsed.invoiceReference
    && existing.amountDueMinor === parsed.amountDueMinor
    && existing.currency === parsed.currency
}

async function findOwnedReceivable(user, receivableId) {
  if (!mongoose.isObjectIdOrHexString(receivableId)) {
    throw new HttpError(400, 'Receivable ID is invalid.', 'INVALID_RECEIVABLE_ID')
  }
  const receivable = await CustomerReceivable.findOne(
    tenantFilter(user, { _id: receivableId, leaderId: user._id }),
  ).lean()
  if (!receivable) throw new HttpError(404, 'The customer receivable could not be found.', 'RECEIVABLE_NOT_FOUND')
  return receivable
}

export async function listCustomerReceivables(req, res, next) {
  try {
    const receivables = await CustomerReceivable.find(tenantFilter(req.user, { leaderId: req.user._id }))
      .sort({ createdAt: -1, _id: -1 })
      .limit(200)
      .lean()
    return res.json({ receivables: receivables.map(serializeReceivable) })
  } catch (error) {
    return next(error)
  }
}

export async function createCustomerReceivable(req, res, next) {
  try {
    const parsed = parseReceivableBody(req.body)
    const ownerFilter = {
      shgId: tenantIdFromUser(req.user),
      leaderId: req.user._id,
      traceId: parsed.traceId,
    }
    let existing = await CustomerReceivable.findOne(ownerFilter).lean()
    if (existing) {
      if (!sameReceivable(existing, parsed)) {
        throw new HttpError(409, 'This trace ID is already associated with different invoice data.', 'RECEIVABLE_TRACE_CONFLICT')
      }
      return res.status(200).json({ receivable: serializeReceivable(existing) })
    }

    const order = await Order.findOne(tenantFilter(req.user, { _id: parsed.orderId })).lean()
    if (!order) throw new HttpError(404, 'The order could not be found.', 'ORDER_NOT_FOUND')
    if (!eligibleOrderStatuses.has(order.status)) {
      throw new HttpError(409, 'A customer receivable can only be recorded for an accepted, non-cancelled order.', 'ORDER_NOT_ACCEPTED')
    }

    let receivable
    try {
      receivable = await CustomerReceivable.create({
        ...ownerFilter,
        orderId: order._id,
        orderNumber: order.orderNumber,
        product: order.product,
        invoiceReference: parsed.invoiceReference,
        currency: parsed.currency,
        amountDueMinor: parsed.amountDueMinor,
        amountReceivedMinor: 0,
        state: 'pending',
        createdBy: req.user._id,
        auditHistory: [{
          action: 'created',
          actorId: req.user._id,
          timestamp: new Date(),
          traceId: parsed.traceId,
        }],
      })
    } catch (error) {
      if (error?.code !== 11000) throw error
      existing = await CustomerReceivable.findOne(ownerFilter).lean()
      if (existing) {
        if (!sameReceivable(existing, parsed)) {
          throw new HttpError(409, 'This trace ID is already associated with different invoice data.', 'RECEIVABLE_TRACE_CONFLICT')
        }
        return res.status(200).json({ receivable: serializeReceivable(existing) })
      }
      throw new HttpError(409, 'This invoice reference is already recorded in your SHG.', 'INVOICE_REFERENCE_EXISTS')
    }
    return res.status(201).json({ receivable: serializeReceivable(receivable) })
  } catch (error) {
    return next(error)
  }
}

export async function getCustomerReceivable(req, res, next) {
  try {
    const receivable = await findOwnedReceivable(req.user, req.params.receivableId)
    return res.json({ receivable: serializeReceivable(receivable) })
  } catch (error) {
    return next(error)
  }
}

function parseReceiptBody(body) {
  requireObjectBody(body)
  onlyKeys(body, [
    'traceId',
    'amountMinor',
    'currency',
    'paidAt',
    'paymentMethod',
    'transactionReference',
    'evidenceNote',
  ])
  const currency = requiredString(body.currency, 'Currency', { max: 3 }).toUpperCase()
  if (currency !== 'INR') throw new HttpError(400, 'Only INR customer receipts are supported.', 'CURRENCY_NOT_SUPPORTED')
  if (!paymentMethods.has(body.paymentMethod)) {
    throw new HttpError(400, 'Select a supported payment method.', 'VALIDATION_ERROR')
  }
  return {
    traceId: parseTraceId(body.traceId),
    amountMinor: boundedInteger(body.amountMinor, 'Received amount in paise', { min: 1, max: maxAmountMinor }),
    currency,
    paidAt: parseDate(body.paidAt, 'Payment date'),
    paymentMethod: body.paymentMethod,
    transactionReference: optionalString(body.transactionReference, 'Transaction reference', 160) || null,
    evidenceNote: optionalString(body.evidenceNote, 'Payment note', 500) || null,
  }
}

function sameReceipt(existing, parsed) {
  return existing.amountMinor === parsed.amountMinor
    && existing.paidAt.getTime() === parsed.paidAt.getTime()
    && existing.paymentMethod === parsed.paymentMethod
    && (existing.transactionReference ?? null) === parsed.transactionReference
    && (existing.evidenceNote ?? null) === parsed.evidenceNote
}

export async function recordCustomerReceipt(req, res, next) {
  try {
    const parsed = parseReceiptBody(req.body)
    const receivable = await findOwnedReceivable(req.user, req.params.receivableId)
    const existingReceipt = receivable.receipts.find((receipt) => receipt.traceId === parsed.traceId)
    if (existingReceipt) {
      if (!sameReceipt(existingReceipt, parsed)) {
        throw new HttpError(409, 'This trace ID is already associated with different receipt details.', 'RECEIPT_TRACE_CONFLICT')
      }
      return res.status(200).json({ receivable: serializeReceivable(receivable) })
    }
    if (receivable.state === 'voided' || receivable.state === 'paid') {
      throw new HttpError(409, 'This invoice has no remaining receivable balance.', 'RECEIVABLE_NOT_OPEN')
    }
    if (parsed.currency !== receivable.currency) {
      throw new HttpError(400, 'The receipt currency must match the invoice currency.', 'CURRENCY_MISMATCH')
    }

    const now = new Date()
    const receipt = {
      traceId: parsed.traceId,
      amountMinor: parsed.amountMinor,
      paidAt: parsed.paidAt,
      paymentMethod: parsed.paymentMethod,
      transactionReference: parsed.transactionReference,
      evidenceNote: parsed.evidenceNote,
      recordedBy: req.user._id,
      recordedAt: now,
    }
    const auditEntry = {
      action: 'receipt_recorded',
      actorId: req.user._id,
      timestamp: now,
      traceId: parsed.traceId,
    }
    const updated = await CustomerReceivable.findOneAndUpdate(
      {
        _id: receivable._id,
        shgId: receivable.shgId,
        leaderId: req.user._id,
        state: { $in: ['pending', 'partially_paid'] },
        'receipts.traceId': { $ne: parsed.traceId },
        $expr: {
          $lte: [
            { $add: ['$amountReceivedMinor', parsed.amountMinor] },
            '$amountDueMinor',
          ],
        },
      },
      [{
        $set: {
          amountReceivedMinor: { $add: ['$amountReceivedMinor', parsed.amountMinor] },
          receipts: { $concatArrays: [{ $ifNull: ['$receipts', []] }, { $literal: [receipt] }] },
          auditHistory: { $concatArrays: [{ $ifNull: ['$auditHistory', []] }, { $literal: [auditEntry] }] },
          state: {
            $cond: [
              { $eq: [{ $add: ['$amountReceivedMinor', parsed.amountMinor] }, '$amountDueMinor'] },
              'paid',
              'partially_paid',
            ],
          },
        },
      }],
      { new: true },
    ).lean()

    if (!updated) {
      const current = await findOwnedReceivable(req.user, req.params.receivableId)
      const racedReceipt = current.receipts.find((entry) => entry.traceId === parsed.traceId)
      if (racedReceipt) {
        if (!sameReceipt(racedReceipt, parsed)) {
          throw new HttpError(409, 'This trace ID is already associated with different receipt details.', 'RECEIPT_TRACE_CONFLICT')
        }
        return res.status(200).json({ receivable: serializeReceivable(current) })
      }
      const outstanding = current.amountDueMinor - current.amountReceivedMinor
      throw new HttpError(
        409,
        outstanding < parsed.amountMinor
          ? `The receipt exceeds the remaining balance of ${outstanding} paise.`
          : 'This invoice changed and the receipt was not recorded.',
        outstanding < parsed.amountMinor ? 'OVERPAYMENT_NOT_ALLOWED' : 'RECEIVABLE_STATE_CHANGED',
      )
    }
    return res.status(201).json({ receivable: serializeReceivable(updated) })
  } catch (error) {
    return next(error)
  }
}

export async function voidCustomerReceivable(req, res, next) {
  try {
    requireObjectBody(req.body)
    onlyKeys(req.body, ['traceId', 'reason'])
    const traceId = parseTraceId(req.body.traceId)
    const reason = requiredString(req.body.reason, 'Void reason', { max: 500 })
    const receivable = await findOwnedReceivable(req.user, req.params.receivableId)
    if (receivable.state === 'voided') {
      if (receivable.voidReason === reason && receivable.auditHistory.at(-1)?.traceId === traceId) {
        return res.json({ receivable: serializeReceivable(receivable) })
      }
      throw new HttpError(409, 'This invoice has already been voided.', 'RECEIVABLE_ALREADY_VOIDED')
    }
    if (receivable.amountReceivedMinor !== 0 || receivable.receipts.length > 0) {
      throw new HttpError(409, 'An invoice with recorded receipts cannot be voided.', 'RECEIVABLE_HAS_RECEIPTS')
    }
    const now = new Date()
    const updated = await CustomerReceivable.findOneAndUpdate(
      {
        _id: receivable._id,
        shgId: receivable.shgId,
        leaderId: req.user._id,
        state: 'pending',
        amountReceivedMinor: 0,
      },
      {
        $set: { state: 'voided', voidedAt: now, voidedBy: req.user._id, voidReason: reason },
        $push: {
          auditHistory: {
            action: 'voided',
            actorId: req.user._id,
            timestamp: now,
            traceId,
            reason,
          },
        },
      },
      { new: true },
    ).lean()
    if (!updated) throw new HttpError(409, 'This invoice changed and could not be voided.', 'RECEIVABLE_STATE_CHANGED')
    return res.json({ receivable: serializeReceivable(updated) })
  } catch (error) {
    return next(error)
  }
}
