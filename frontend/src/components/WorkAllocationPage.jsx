import { useEffect, useMemo, useRef, useState } from 'react'
import { CheckCircle2, ClipboardList, LoaderCircle, RefreshCw, UsersRound } from 'lucide-react'
import { apiRequest } from '../auth/api.js'

const pageLimit = 100
const terminalOrderStatuses = new Set(['completed', 'cancelled'])

function displayDate(value) {
  if (!value) return 'No deadline'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? 'Date unavailable' : date.toLocaleDateString()
}

function statusLabel(status) {
  return status.replaceAll('_', ' ')
}

function taskMemberName(task) {
  if (typeof task.assignedTo === 'string') return task.assignedTo
  return task.assignedTo?.name ?? 'Assigned member'
}

async function fetchAllOrders() {
  const firstPage = await apiRequest(`/orders?page=1&limit=${pageLimit}`)
  const allOrders = [...firstPage.orders]
  for (let page = 2; page <= firstPage.pagination.totalPages; page += 1) {
    const response = await apiRequest(`/orders?page=${page}&limit=${pageLimit}`)
    allOrders.push(...response.orders)
  }
  return allOrders
}

function TaskCard({ task }) {
  return (
    <article className="work-task-card">
      <div className="work-task-icon"><ClipboardList size={17} aria-hidden="true" /></div>
      <div className="work-task-copy">
        <strong>{task.title}</strong>
        <span>{task.stage || 'Assigned work'} · {taskMemberName(task)}</span>
      </div>
      <div className="work-task-meta">
        <strong>{Number(task.quantity).toLocaleString()} units</strong>
        <span>{statusLabel(task.status)} · {task.progress}%</span>
      </div>
    </article>
  )
}

export default function WorkAllocationPage() {
  const [orders, setOrders] = useState([])
  const [tasks, setTasks] = useState([])
  const [selectedOrderId, setSelectedOrderId] = useState('')
  const [title, setTitle] = useState('')
  const [stage, setStage] = useState('')
  const [proposalResponse, setProposalResponse] = useState(null)
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [approving, setApproving] = useState(false)
  const [reconciling, setReconciling] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const traceIdRef = useRef(null)

  async function refreshWorkspace() {
    const [currentOrders, taskResponse] = await Promise.all([
      fetchAllOrders(),
      apiRequest('/work-tasks'),
    ])
    setOrders(currentOrders)
    setTasks(taskResponse.tasks)
  }

  useEffect(() => {
    let active = true
    Promise.all([fetchAllOrders(), apiRequest('/work-tasks')])
      .then(([currentOrders, taskResponse]) => {
        if (!active) return
        setOrders(currentOrders)
        setTasks(taskResponse.tasks)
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
  }, [])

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

  const eligibleOrders = useMemo(() => orders.filter((order) => {
    if (terminalOrderStatuses.has(order.status)) return false
    const assigned = (tasksByOrder.get(order.id) ?? []).reduce(
      (total, task) => total + (Number.isSafeInteger(task.quantity) && task.quantity > 0 ? task.quantity : 1),
      0,
    )
    return assigned < order.quantity
  }), [orders, tasksByOrder])

  const selectedOrder = eligibleOrders.find((order) => order.id === selectedOrderId) ?? null
  const selectedOrderTasks = selectedOrder ? (tasksByOrder.get(selectedOrder.id) ?? []) : []
  const allocatedQuantity = selectedOrderTasks.reduce(
    (total, task) => total + (Number.isSafeInteger(task.quantity) && task.quantity > 0 ? task.quantity : 1),
    0,
  )
  const remainingQuantity = selectedOrder ? Math.max(0, selectedOrder.quantity - allocatedQuantity) : 0
  const proposal = proposalResponse?.execution_status === 'awaiting_approval'
    ? proposalResponse
    : null
  const needsClarification = proposalResponse?.execution_status === 'clarification_required'

  function updateOrderId(value) {
    setSelectedOrderId(value)
    setProposalResponse(null)
    setError('')
    setSuccess('')
    traceIdRef.current = null
  }

  function updateProposalField(setter, value) {
    setter(value)
    setProposalResponse(null)
    setError('')
    setSuccess('')
    traceIdRef.current = null
  }

  async function prepareProposal(event) {
    event.preventDefault()
    if (!selectedOrder) {
      setError('Select an eligible order before preparing an allocation.')
      return
    }
    if (!traceIdRef.current) traceIdRef.current = crypto.randomUUID()
    setSubmitting(true)
    setError('')
    setSuccess('')
    setProposalResponse(null)
    try {
      const response = await apiRequest('/v1/agents/work_allocation/run', {
        method: 'POST',
        body: JSON.stringify({
          agent: 'work_allocation',
          trace_id: traceIdRef.current,
          payload: {
            order_id: selectedOrder.id,
            ...(title.trim() ? { title: title.trim() } : {}),
            ...(stage.trim() ? { stage: stage.trim() } : {}),
          },
        }),
      })
      setProposalResponse(response)
    } catch (requestError) {
      const errorResponse = requestError.payload?.error ?? requestError.payload
      if (errorResponse?.execution_status) {
        setProposalResponse(errorResponse)
      } else {
        setError(`${requestError.message} Retrying with these same details will reuse the same request ID.`)
      }
    } finally {
      setSubmitting(false)
    }
  }

  async function reconcileProposal(proposalId) {
    setReconciling(true)
    setError('')
    try {
      const { proposal: savedProposal } = await apiRequest(`/work-allocation-proposals/${encodeURIComponent(proposalId)}`)
      if (savedProposal.state === 'consumed') {
        const { tasks: latestTasks } = await apiRequest('/work-tasks')
        const savedIds = new Set(savedProposal.taskIds)
        const confirmedTasks = latestTasks.filter((task) => savedIds.has(task.id))
        if (confirmedTasks.length !== savedIds.size || savedIds.size === 0) {
          setError('The proposal is consumed, but the task list did not confirm every saved task. Refresh and reconcile again.')
          setTasks(latestTasks)
          return
        }
        setTasks(latestTasks)
        setProposalResponse(null)
        setSuccess(`Allocation confirmed. ${confirmedTasks.length} ${confirmedTasks.length === 1 ? 'task was' : 'tasks were'} saved.`)
        traceIdRef.current = null
        return
      }
      if (savedProposal.state === 'expired') {
        setProposalResponse({ ...proposalResponse, execution_status: 'proposal_expired' })
        setError('This proposal expired and cannot be approved. Prepare a new allocation proposal.')
        return
      }
      if (savedProposal.state === 'pending') {
        setError('The proposal is still awaiting approval. No tasks have been created.')
        return
      }
      setError('Approval is still being processed. Check status again before retrying.')
    } catch (requestError) {
      setError(`${requestError.message} The outcome is not confirmed; check status before trying approval again.`)
    } finally {
      setReconciling(false)
    }
  }

  async function approveProposal() {
    if (!proposal?.proposal_id) return
    const confirmed = window.confirm('Approve this allocation and create the listed work tasks?')
    if (!confirmed) return

    setApproving(true)
    setError('')
    setSuccess('')
    let approvalConfirmed = false
    try {
      const approvalResponse = await apiRequest(
        `/v1/agents/work_allocation/proposals/${encodeURIComponent(proposal.proposal_id)}/approve`,
        { method: 'POST', body: JSON.stringify({}) },
      )
      if (
        approvalResponse?.execution_status !== 'approved_and_persisted'
        || approvalResponse.operation_performed !== true
        || approvalResponse.tasks_created !== true
        || !Array.isArray(approvalResponse.tasks)
        || approvalResponse.tasks.length === 0
        || approvalResponse.tasks.some((task) => typeof task.id !== 'string')
      ) {
        setError('The backend response did not confirm every saved task. Check proposal status before retrying.')
        return
      }

      approvalConfirmed = true
      setSuccess(`Allocation confirmed. ${approvalResponse.tasks.length} ${approvalResponse.tasks.length === 1 ? 'task was' : 'tasks were'} saved.`)
      const { tasks: latestTasks } = await apiRequest('/work-tasks')
      const taskIds = new Set(approvalResponse.tasks.map((task) => task.id))
      const confirmedTasks = latestTasks.filter((task) => taskIds.has(task.id))
      if (confirmedTasks.length !== taskIds.size) {
        setTasks(latestTasks)
        setError('Approval was confirmed by the backend, but the refreshed task list did not contain every task. Refresh records to retry the read.')
        return
      }
      setTasks(latestTasks)
      setProposalResponse(null)
      traceIdRef.current = null
    } catch (requestError) {
      if (approvalConfirmed) {
        setError(`Approval was confirmed, but saved tasks could not be refreshed: ${requestError.message}`)
      } else {
        setError(`${requestError.message} The outcome may be uncertain; check proposal status before retrying.`)
        await reconcileProposal(proposal.proposal_id)
      }
    } finally {
      setApproving(false)
    }
  }

  async function handleRefresh() {
    setLoading(true)
    setError('')
    try {
      await refreshWorkspace()
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setLoading(false)
    }
  }

  if (loading) return <p className="panel-message" aria-live="polite">Loading orders and work tasks…</p>

  return (
    <div className="management-page">
      <div className="orders-page-heading">
        <div>
          <h2>Work allocation</h2>
          <p className="shg-location">Prepare and review task assignments for orders in your SHG.</p>
        </div>
        <button type="button" className="secondary-button" onClick={handleRefresh} disabled={loading}>
          <RefreshCw size={15} />Refresh records
        </button>
      </div>

      {error && <p className="form-error allocation-alert" role="alert">{error}</p>}
      {success && <p className="form-success order-notice" role="status">{success}</p>}

      <section className="panel allocation-proposal-panel" aria-labelledby="allocation-proposal-heading">
        <div className="panel-header">
          <div>
            <h2 className="panel-title" id="allocation-proposal-heading"><UsersRound size={16} />Prepare an allocation</h2>
            <p className="panel-subtitle">Only real orders and active SHG member records are used.</p>
          </div>
        </div>

        {error && !orders.length ? null : eligibleOrders.length === 0 ? (
          <div className="empty-panel-state allocation-empty">
            <p>{orders.length ? 'No eligible orders available.' : 'No orders are available yet.'}</p>
            <span>{orders.length
              ? 'Orders that are completed, cancelled, or fully allocated cannot be selected.'
              : 'Create a real order before preparing a work allocation.'}</span>
          </div>
        ) : (
          <form className="allocation-form" onSubmit={prepareProposal}>
            <label className="form-field">
              <span>Select order</span>
              <select required value={selectedOrderId} onChange={(event) => updateOrderId(event.target.value)}>
                <option value="">Choose an order</option>
                {eligibleOrders.map((order) => (
                  <option value={order.id} key={order.id}>
                    {order.orderNumber} · {order.product} · {order.quantity} units
                  </option>
                ))}
              </select>
            </label>

            {selectedOrder && (
              <div className="allocation-order-summary" aria-live="polite">
                <div><span>Product</span><strong>{selectedOrder.product}</strong></div>
                <div><span>Total quantity</span><strong>{selectedOrder.quantity.toLocaleString()}</strong></div>
                <div><span>Already allocated</span><strong>{allocatedQuantity.toLocaleString()}</strong></div>
                <div><span>Remaining</span><strong>{remainingQuantity.toLocaleString()}</strong></div>
                <div><span>Status</span><strong className="capitalize">{statusLabel(selectedOrder.status)}</strong></div>
                <div><span>Deadline</span><strong>{displayDate(selectedOrder.deadline)}</strong></div>
              </div>
            )}

            <div className="allocation-form-fields">
              <label className="form-field">
                <span>Task title <small>(optional)</small></span>
                <input
                  maxLength={200}
                  value={title}
                  onChange={(event) => updateProposalField(setTitle, event.target.value)}
                  placeholder="Defaults to Work allocation"
                />
              </label>
              <label className="form-field">
                <span>Stage <small>(optional)</small></span>
                <input
                  maxLength={100}
                  value={stage}
                  onChange={(event) => updateProposalField(setStage, event.target.value)}
                  placeholder="For example: Preparation"
                />
              </label>
            </div>
            <p className="allocation-explanation">
              The current agent distributes remaining order quantity evenly across active SHG members in name order. Member skills and availability are not stored in the available member API and are not assumed.
            </p>
            <button type="submit" className="primary-button" disabled={!selectedOrder || submitting}>
              {submitting ? <LoaderCircle size={15} className="allocation-spinner" /> : <ClipboardList size={15} />}
              {submitting ? 'Preparing proposal…' : 'Prepare proposal'}
            </button>
          </form>
        )}

        {needsClarification && (
          <div className="allocation-feedback allocation-clarification" role="status">
            <strong>More information is needed</strong>
            <p>{proposalResponse.message}</p>
            {proposalResponse.missing_information?.length > 0 && (
              <p>Missing: {proposalResponse.missing_information.join(', ')}.</p>
            )}
            {proposalResponse.clarification_questions?.map((question) => <p key={question}>{question}</p>)}
          </div>
        )}

        {proposalResponse?.execution_status === 'invalid_request' && (
          <div className="allocation-feedback allocation-feedback-error" role="alert">
            <strong>Allocation request could not be completed.</strong>
            <p>{proposalResponse.message}</p>
            {proposalResponse.validation_issues?.map((issue) => <p key={issue}>{issue}</p>)}
          </div>
        )}

        {proposal && (
          <div className="allocation-proposal-result">
            <div className="allocation-proposal-heading">
              <div>
                <strong>Review proposed assignments</strong>
                <p>No tasks are saved until you explicitly approve.</p>
              </div>
              <span className="status-pill status-received">Awaiting approval</span>
            </div>
            <div className="table-wrap">
              <table className="orders-table allocation-table">
                <thead><tr><th scope="col">Member</th><th scope="col">Task</th><th scope="col">Stage</th><th scope="col">Quantity</th></tr></thead>
                <tbody>
                  {proposal.assignments.map((assignment) => (
                    <tr key={assignment.memberId}>
                      <td>{assignment.memberName}</td>
                      <td>{assignment.title}</td>
                      <td>{assignment.stage || 'Not specified'}</td>
                      <td>{assignment.quantity.toLocaleString()} units</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="allocation-approval-actions">
              <p>Confirm that these quantities and assignments are correct before approving.</p>
              <button type="button" className="primary-button" onClick={approveProposal} disabled={approving || reconciling}>
                {approving ? <LoaderCircle size={15} className="allocation-spinner" /> : <CheckCircle2 size={15} />}
                {approving ? 'Confirming approval…' : 'Approve allocation and create tasks'}
              </button>
            </div>
          </div>
        )}
      </section>

      <section className="panel allocation-task-panel" aria-labelledby="allocation-task-heading">
        <div className="panel-header">
          <div>
            <h2 className="panel-title" id="allocation-task-heading"><ClipboardList size={16} />Saved work tasks</h2>
            <p className="panel-subtitle">Persisted assignments in your SHG.</p>
          </div>
          <span className="live-data-badge">{tasks.length} {tasks.length === 1 ? 'task' : 'tasks'}</span>
        </div>
        {tasks.length === 0 ? (
          <div className="empty-panel-state allocation-empty">
            <p>No work tasks have been saved.</p>
            <span>Approved work allocations will appear here.</span>
          </div>
        ) : (
          <div className="allocation-task-list">
            {tasks.map((task) => <TaskCard task={task} key={task.id} />)}
          </div>
        )}
      </section>
    </div>
  )
}
