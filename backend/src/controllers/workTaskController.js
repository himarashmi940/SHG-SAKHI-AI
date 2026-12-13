import WorkTask from '../models/WorkTask.js'
import { HttpError } from '../utils/httpError.js'
import { tenantFilter } from '../utils/tenant.js'
import { boundedInteger, onlyKeys, requireObjectBody } from '../utils/validation.js'

export async function updateOwnTaskProgress(req, res, next) {
  try {
    requireObjectBody(req.body)
    onlyKeys(req.body, ['progress'])
    const progress = boundedInteger(req.body.progress, 'Progress', { min: 0, max: 100 })
    const ownTaskFilter = tenantFilter(req.user, {
      _id: req.params.taskId,
      assignedTo: req.user._id,
    })
    const currentTask = await WorkTask.findOne(ownTaskFilter).select('status progress')
    if (!currentTask) throw new HttpError(404, 'The assigned task could not be found.', 'TASK_NOT_FOUND')
    if (!['assigned', 'in_progress'].includes(currentTask.status)) {
      throw new HttpError(409, 'This task is no longer editable.', 'TASK_NOT_EDITABLE')
    }
    if (progress < currentTask.progress) {
      throw new HttpError(409, 'Task progress cannot be reduced.', 'PROGRESS_CANNOT_DECREASE')
    }

    const task = await WorkTask.findOneAndUpdate(
      {
        ...ownTaskFilter,
        _id: req.params.taskId,
        status: { $in: ['assigned', 'in_progress'] },
        progress: { $lte: progress },
      },
      {
        $set: {
          progress,
          status: progress === 100 ? 'completed' : progress > 0 ? 'in_progress' : 'assigned',
        },
        $push: {
          auditHistory: {
            action: 'progress_updated',
            actorId: req.user._id,
            timestamp: new Date(),
            changes: [
              { field: 'progress', before: currentTask.progress, after: progress },
              { field: 'status', before: currentTask.status, after: progress === 100 ? 'completed' : progress > 0 ? 'in_progress' : 'assigned' },
            ],
          },
        },
      },
      { new: true, runValidators: true },
    ).lean()

    if (!task) throw new HttpError(409, 'This task changed and could not be updated. Refresh and try again.', 'TASK_CHANGED')
    return res.json({
      task: {
        id: task._id.toString(),
        title: task.title,
        stage: task.stage,
        status: task.status,
        progress: task.progress,
        updatedAt: task.updatedAt,
      },
    })
  } catch (error) {
    return next(error)
  }
}

export async function listWorkTasks(req, res, next) {
  try {
    const filter = tenantFilter(req.user, {})
    if (req.user.role === 'member') filter.assignedTo = req.user._id
    if (!['leader', 'member'].includes(req.user.role)) {
      throw new HttpError(403, 'Work tasks are not available for this role.', 'FORBIDDEN')
    }

    const tasks = await WorkTask.find(filter)
      .sort({ updatedAt: -1 })
      .populate({ path: 'assignedTo', match: { shgId: filter.shgId, role: 'member' }, select: 'name' })
      .lean()

    return res.json({
      tasks: tasks
        .filter((task) => req.user.role === 'leader' || task.assignedTo)
        .map((task) => ({
          id: task._id.toString(),
          orderId: task.orderId?.toString() ?? null,
          allocationProposalId: task.allocationProposalId?.toString() ?? null,
          qualityReworkProposalId: task.qualityReworkProposalId?.toString() ?? null,
          title: task.title,
          stage: task.stage,
          quantity: task.quantity,
          status: task.status,
          progress: task.progress,
          assignedTo: task.assignedTo
            ? { id: task.assignedTo._id.toString(), name: task.assignedTo.name }
            : null,
          dueAt: task.dueAt ?? null,
          createdAt: task.createdAt,
          updatedAt: task.updatedAt,
        })),
    })
  } catch (error) {
    return next(error)
  }
}
