import mongoose from 'mongoose'
import Order from '../models/Order.js'
import Payment from '../models/Payment.js'
import User from '../models/User.js'
import WorkTask from '../models/WorkTask.js'
import { tenantFilter, tenantIdFromUser } from '../utils/tenant.js'

const inProductionStatuses = ['in_production', 'quality_check']

function serializeOrder(order) {
  return {
    id: order._id.toString(),
    orderNumber: order.orderNumber,
    product: order.product,
    quantity: order.quantity,
    deadline: order.deadline ?? null,
    status: order.status,
    assignedMembers: (order.assignedMemberIds ?? []).map((member) => member.name),
  }
}

function serializeTask(task) {
  return {
    id: task._id.toString(),
    title: task.title,
    stage: task.stage,
    status: task.status,
    progress: task.progress,
    qualityReworkProposalId: task.qualityReworkProposalId?.toString() ?? null,
    updatedAt: task.updatedAt,
    member: task.assignedTo ? { id: task.assignedTo._id.toString(), name: task.assignedTo.name } : null,
  }
}

export async function getDashboardSummary(req, res, next) {
  try {
    const shgId = tenantIdFromUser(req.user)
    if (req.user.role === 'member') {
      const base = tenantFilter(req.user, { assignedTo: req.user._id })
      const paymentFilter = tenantFilter(req.user, { memberId: req.user._id })
      const [tasks, payments] = await Promise.all([
        WorkTask.find(base).sort({ updatedAt: -1 }).limit(20).lean(),
        Payment.find(paymentFilter).sort({ createdAt: -1 }).limit(20).lean(),
      ])
      return res.json({
        role: 'member',
        tasks: tasks.map(serializeTask),
        payments: payments.map((payment) => ({
          id: payment._id.toString(),
          amountMinor: payment.amountMinor,
          currency: payment.currency,
          status: payment.status,
          createdAt: payment.createdAt,
          paidAt: payment.paidAt ?? null,
        })),
      })
    }

    if (req.user.role !== 'leader') {
      return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'This dashboard is not available for this role.' } })
    }

    const tenant = { shgId }
    const [activeMembers, totalOrders, ordersInProduction, paymentRecordCount, recentOrders, orderStatuses, paymentTotals, memberActivity, production] = await Promise.all([
      User.countDocuments(tenantFilter(req.user, { role: 'member', accountStatus: 'active' })),
      Order.countDocuments(tenant),
      Order.countDocuments(tenantFilter(req.user, { status: { $in: inProductionStatuses } })),
      Payment.countDocuments(tenant),
      Order.find(tenant).sort({ createdAt: -1 }).limit(6)
        .populate({ path: 'assignedMemberIds', match: { shgId, role: 'member' }, select: 'name' })
        .lean(),
      Order.aggregate([
        { $match: { shgId: new mongoose.Types.ObjectId(shgId) } },
        { $group: { _id: '$status', count: { $sum: 1 } } },
        { $sort: { _id: 1 } },
      ]),
      Payment.aggregate([
        { $match: { shgId: new mongoose.Types.ObjectId(shgId), status: 'pending' } },
        { $group: { _id: '$currency', count: { $sum: 1 }, amountMinor: { $sum: '$amountMinor' } } },
        { $sort: { _id: 1 } },
      ]),
      WorkTask.find(tenant).sort({ updatedAt: -1 }).limit(4)
        .populate({ path: 'assignedTo', match: { shgId, role: 'member' }, select: 'name' })
        .lean(),
      WorkTask.aggregate([
        { $match: { shgId: new mongoose.Types.ObjectId(shgId) } },
        { $group: { _id: { $cond: [{ $eq: ['$stage', ''] }, 'Unspecified stage', '$stage'] }, averageProgress: { $avg: '$progress' }, tasks: { $sum: 1 } } },
        { $sort: { _id: 1 } },
      ]),
    ])

    return res.json({
      role: 'leader',
      metrics: {
        activeMembers,
        totalOrders,
        ordersInProduction,
        paymentRecordCount,
        pendingPayments: paymentTotals.map((payment) => ({
          currency: payment._id,
          count: payment.count,
          amountMinor: payment.amountMinor,
        })),
      },
      recentOrders: recentOrders.map(serializeOrder),
      orderStatuses: orderStatuses.map((status) => ({ status: status._id, count: status.count })),
      productionProgress: production.map((stage) => ({
        stage: stage._id,
        averageProgress: Math.round(stage.averageProgress),
        tasks: stage.tasks,
      })),
      memberActivity: memberActivity
        .filter((task) => task.assignedTo)
        .map(serializeTask),
    })
  } catch (error) {
    return next(error)
  }
}
