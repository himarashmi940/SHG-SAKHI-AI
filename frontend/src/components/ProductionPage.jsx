import { useCallback, useEffect, useMemo, useState } from 'react'
import { ClipboardCheck, Factory, RefreshCw } from 'lucide-react'
import { useOutletContext } from 'react-router-dom'
import { apiRequest } from '../auth/api.js'
import MetricCard from './MetricCard.jsx'

const pageLimit = 100
const activeProductionStatuses = new Set(['accepted', 'in_production', 'quality_check', 'ready'])
const statusActions = {
  accepted: [{ status: 'in_production', label: 'Start production' }],
  in_production: [{ status: 'quality_check', label: 'Send to quality check' }],
  quality_check: [
    { status: 'ready', label: 'Mark ready' },
    { status: 'in_production', label: 'Return to production' },
  ],
  ready: [],
}

function displayDate(value) {
  if (!value) return 'Not set'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? 'Date unavailable' : date.toLocaleDateString()
}

function deadlineTime(value) {
  if (!value) return Number.POSITIVE_INFINITY
  const timestamp = new Date(value).getTime()
  return Number.isNaN(timestamp) ? Number.POSITIVE_INFINITY : timestamp
}

function statusLabel(status) {
  return status.replaceAll('_', ' ')
}

function taskMemberName(task) {
  if (typeof task.assignedTo === 'string') return task.assignedTo
  return task.assignedTo?.name ?? 'Member unavailable'
}

async function fetchAllOrders() {
  const firstPage = await apiRequest(`/orders?page=1&limit=${pageLimit}`)
  const orders = [...firstPage.orders]
  for (let page = 2; page <= firstPage.pagination.totalPages; page += 1) {
    const response = await apiRequest(`/orders?page=${page}&limit=${pageLimit}`)
    orders.push(...response.orders)
  }
  return orders
}

function TaskStatus({ task }) {
  const progress = Number.isFinite(task.progress) ? `${task.progress}%` : 'Progress not recorded'
  return (
    <span className={`status-pill status-${task.status}`}>
      {statusLabel(task.status)} · {progress}
    </span>
  )
}

function ProductionOrder({ order, tasks, onStatusChange, changingOrderId }) {
  const actions = statusActions[order.status] ?? []
  const completedTasks = tasks.filter((task) => task.status === 'completed').length
  const taskSummary = tasks.length
    ? `${completedTasks} of ${tasks.length} tasks marked complete`
    : 'No work tasks allocated'

  async function changeStatus(status, label) {
    const incompleteTasks = tasks.length - completedTasks
    const taskReview = status === 'ready'
      ? `\n\n${tasks.length} task(s) are linked to this order; ${completedTasks} are marked complete and ${incompleteTasks} are not. Review all task progress before continuing.`
      : ''
    if (!window.confirm(`${label} for order ${order.orderNumber}?${taskReview}\n\nThis changes the order status for your SHG.`)) return
    await onStatusChange(order, status)
  }

  return (
    <article className="panel production-order-card">
      <header className="production-order-header">
        <div>
          <p className="eyebrow">ORDER {order.orderNumber}</p>
          <h3>{order.product}</h3>
          <p className="production-order-subtitle">
            {order.quantity.toLocaleString()} units · Deadline {displayDate(order.deadline)}
          </p>
        </div>
        <span className={`status-pill status-${order.status}`}>{statusLabel(order.status)}</span>
      </header>

      <div className="production-task-summary">
        <ClipboardCheck size={15} aria-hidden="true" />
        <span>{taskSummary}</span>
        <span className="production-task-count">{tasks.length} {tasks.length === 1 ? 'task' : 'tasks'}</span>
      </div>

      {tasks.length === 0 ? (
        <p className="production-no-tasks">No task records are linked to this order yet.</p>
      ) : (
        <div className="table-wrap">
          <table className="orders-table production-task-table">
            <thead>
              <tr>
                <th scope="col">Assigned member</th>
                <th scope="col">Task</th>
                <th scope="col">Stage</th>
                <th scope="col">Allocated quantity</th>
                <th scope="col">Progress</th>
              </tr>
            </thead>
            <tbody>
              {tasks.map((task) => (
                <tr key={task.id}>
                  <td>{taskMemberName(task)}</td>
                  <td>{task.title}</td>
                  <td>{task.stage || 'Not specified'}</td>
                  <td>{Number.isSafeInteger(task.quantity) && task.quantity > 0
                    ? task.quantity.toLocaleString()
                    : 'Not recorded'}</td>
                  <td><TaskStatus task={task} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {actions.length > 0 && (
        <div className="production-order-actions">
          <span>Current status: <strong>{statusLabel(order.status)}</strong></span>
          <div>
            {actions.map(({ status, label }) => (
              <button
                type="button"
                key={status}
                className={status === 'in_production' && order.status === 'quality_check' ? 'secondary-button' : 'primary-button'}
                onClick={() => changeStatus(status, label)}
                disabled={Boolean(changingOrderId)}
              >
                {changingOrderId === order.id ? 'Updating…' : label}
              </button>
            ))}
          </div>
        </div>
      )}
    </article>
  )
}

export default function ProductionPage() {
  const { searchTerm = '' } = useOutletContext()
  const [orders, setOrders] = useState([])
  const [tasks, setTasks] = useState([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [actionError, setActionError] = useState('')
  const [success, setSuccess] = useState('')
  const [changingOrderId, setChangingOrderId] = useState('')
  const [refreshKey, setRefreshKey] = useState(0)

  const refreshRecords = useCallback(async () => {
    const [currentOrders, taskResponse] = await Promise.all([
      fetchAllOrders(),
      apiRequest('/work-tasks'),
    ])
    setOrders(currentOrders)
    setTasks(taskResponse.tasks)
  }, [])

  useEffect(() => {
    let active = true
    Promise.all([fetchAllOrders(), apiRequest('/work-tasks')])
      .then(([currentOrders, taskResponse]) => {
        if (!active) return
        setOrders(currentOrders)
        setTasks(taskResponse.tasks)
        setError('')
      })
      .catch((requestError) => {
        if (active) setError(requestError.message)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [refreshKey])

  const tasksByOrder = useMemo(() => {
    const grouped = new Map()
    tasks.forEach((task) => {
      if (!task.orderId) return
      const current = grouped.get(task.orderId) ?? []
      current.push(task)
      grouped.set(task.orderId, current)
    })
    return grouped
  }, [tasks])

  const activeOrders = useMemo(
    () => orders.filter((order) => activeProductionStatuses.has(order.status)),
    [orders],
  )
  const visibleOrders = useMemo(() => {
    const query = searchTerm.trim().toLocaleLowerCase()
    const filtered = query
      ? activeOrders.filter((order) => (
        [order.orderNumber, order.product, order.status]
          .some((value) => value.toLocaleLowerCase().includes(query))
      ))
      : activeOrders
    return [...filtered].sort((left, right) => deadlineTime(left.deadline) - deadlineTime(right.deadline))
  }, [activeOrders, searchTerm])

  const inProductionCount = activeOrders.filter((order) => order.status === 'in_production').length
  const taskCount = tasks.length
  const completedTaskCount = tasks.filter((task) => task.status === 'completed').length
  const taskProgressCount = tasks.filter((task) => task.status !== 'completed').length

  async function updateOrderStatus(order, status) {
    setChangingOrderId(order.id)
    setActionError('')
    setSuccess('')
    try {
      const { order: updatedOrder } = await apiRequest(`/orders/${encodeURIComponent(order.id)}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      })
      if (updatedOrder.id !== order.id || updatedOrder.status !== status) {
        setActionError('The backend did not confirm the requested order status. Refresh the records to verify the current state.')
        return
      }

      setOrders((current) => current.map((item) => item.id === updatedOrder.id ? updatedOrder : item))
      setSuccess(`Order ${updatedOrder.orderNumber} moved to ${statusLabel(status)}.`)
      try {
        await refreshRecords()
      } catch (refreshError) {
        setActionError(`Status change was confirmed, but production records could not be refreshed: ${refreshError.message}`)
      }
    } catch (requestError) {
      setActionError(requestError.message)
    } finally {
      setChangingOrderId('')
    }
  }

  async function refresh() {
    setRefreshing(true)
    setError('')
    setActionError('')
    setSuccess('')
    try {
      await refreshRecords()
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setRefreshing(false)
    }
  }

  function retryInitialLoad() {
    setLoading(true)
    setError('')
    setRefreshKey((current) => current + 1)
  }

  const metrics = [
    {
      label: 'Active production orders',
      value: activeOrders.length,
      note: 'Accepted, in production, quality check, or ready',
      icon: 'ClipboardList',
      tone: 'terracotta',
    },
    {
      label: 'Currently in production',
      value: inProductionCount,
      note: `${activeOrders.length - inProductionCount} other active order(s)`,
      icon: 'Factory',
      tone: 'blue',
    },
    {
      label: 'Work tasks',
      value: taskCount,
      note: `${taskProgressCount} task(s) not marked complete`,
      icon: 'UsersRound',
      tone: 'terracotta',
    },
    {
      label: 'Completed tasks',
      value: completedTaskCount,
      note: 'Based on saved task status',
      icon: 'ClipboardList',
      tone: 'blue',
    },
  ]

  if (loading) return <p className="panel-message" aria-live="polite">Loading production orders and work tasks…</p>
  if (error) {
    return (
      <div className="orders-error" role="alert">
        <p>{error}</p>
        <button type="button" className="secondary-button" onClick={retryInitialLoad}>
          <RefreshCw size={14} />Retry
        </button>
      </div>
    )
  }

  return (
    <div className="management-page production-page">
      <div className="orders-page-heading">
        <div>
          <h2>Production</h2>
          <p className="shg-location">Track real production orders and their assigned work tasks.</p>
        </div>
        <button type="button" className="secondary-button" onClick={refresh} disabled={refreshing}>
          <RefreshCw size={15} className={refreshing ? 'allocation-spinner' : undefined} />
          {refreshing ? 'Refreshing…' : 'Refresh records'}
        </button>
      </div>

      <section className="metrics-grid production-metrics" aria-label="Production summary">
        {metrics.map((metric) => <MetricCard key={metric.label} {...metric} />)}
      </section>

      {actionError && <p className="form-error allocation-alert" role="alert">{actionError}</p>}
      {success && <p className="form-success order-notice" role="status">{success}</p>}

      <section className="production-orders-section" aria-labelledby="production-orders-heading">
        <div className="production-section-heading">
          <div>
            <h2 id="production-orders-heading">Active production orders</h2>
            <p>Task progress is shown per assignment; order status changes only through an explicit leader action.</p>
          </div>
          <span className="live-data-badge"><Factory size={14} />{activeOrders.length} active</span>
        </div>

        {activeOrders.length === 0 ? (
          <div className="panel production-empty">
            <h3>No active production orders</h3>
            <p>Orders will appear here when they are accepted and move into the production workflow.</p>
          </div>
        ) : visibleOrders.length === 0 ? (
          <div className="panel production-empty">
            <h3>No matching orders</h3>
            <p>There are no active production orders matching “{searchTerm.trim()}”.</p>
          </div>
        ) : (
          <div className="production-order-list">
            {visibleOrders.map((order) => (
              <ProductionOrder
                key={order.id}
                order={order}
                tasks={tasksByOrder.get(order.id) ?? []}
                onStatusChange={updateOrderStatus}
                changingOrderId={changingOrderId}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
