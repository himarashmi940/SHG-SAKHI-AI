import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, ArrowRight, Pencil, UserRoundPlus } from 'lucide-react'
import { Link, useLocation, useParams } from 'react-router-dom'
import { apiRequest } from '../auth/api.js'

const transitions = {
  received: [
    { status: 'accepted', label: 'Accept order' },
    { status: 'cancelled', label: 'Cancel order' },
  ],
  accepted: [
    { status: 'in_production', label: 'Start production' },
    { status: 'cancelled', label: 'Cancel order' },
  ],
  in_production: [{ status: 'quality_check', label: 'Send to quality check' }],
  quality_check: [
    { status: 'in_production', label: 'Return to production' },
    { status: 'ready', label: 'Mark ready' },
  ],
  ready: [{ status: 'completed', label: 'Complete order' }],
  completed: [],
  cancelled: [],
}

function displayDate(value, includeTime = false) {
  if (!value) return 'Not set'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'Not available'
  return includeTime ? date.toLocaleString() : date.toLocaleDateString()
}

function auditValue(value) {
  if (value === null || value === undefined) return '—'
  if (Array.isArray(value)) return value.length ? value.join(', ') : 'None'
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

function MemberNames({ ids, members }) {
  if (!ids?.length) return <span>Not assigned</span>
  const memberById = new Map(members.map((member) => [member.id, member.name]))
  return <span>{ids.map((id) => memberById.get(id) ?? 'Unavailable member').join(', ')}</span>
}

export default function OrderDetailPage() {
  const { orderId } = useParams()
  const location = useLocation()
  const [order, setOrder] = useState(null)
  const [members, setMembers] = useState([])
  const [selectedMemberIds, setSelectedMemberIds] = useState([])
  const [orderRequest, setOrderRequest] = useState({ orderId: null, loading: true, error: '' })
  const [membersLoading, setMembersLoading] = useState(true)
  const [membersError, setMembersError] = useState('')
  const [actionError, setActionError] = useState('')
  const [savingStatus, setSavingStatus] = useState(false)
  const [savingAssignment, setSavingAssignment] = useState(false)
  const [notice, setNotice] = useState(location.state?.notice ?? '')

  useEffect(() => {
    let active = true
    apiRequest(`/orders/${encodeURIComponent(orderId)}`)
      .then(({ order: currentOrder }) => {
        if (active) {
          setOrder(currentOrder)
          setSelectedMemberIds(currentOrder.assignedMemberIds ?? [])
          setOrderRequest({ orderId, loading: false, error: '' })
        }
      })
      .catch((requestError) => {
        if (active) setOrderRequest({ orderId, loading: false, error: requestError.message })
      })
    return () => {
      active = false
    }
  }, [orderId])

  useEffect(() => {
    let active = true
    apiRequest('/shgs/me/members')
      .then(({ members: currentMembers }) => {
        if (active) setMembers(currentMembers)
      })
      .catch((requestError) => {
        if (active) setMembersError(requestError.message)
      })
      .finally(() => {
        if (active) setMembersLoading(false)
      })
    return () => {
      active = false
    }
  }, [])

  const availableTransitions = useMemo(() => transitions[order?.status] ?? [], [order?.status])

  function showMutationResult(currentOrder, message) {
    setOrder(currentOrder)
    setSelectedMemberIds(currentOrder.assignedMemberIds ?? [])
    setActionError('')
    setNotice(message)
  }

  async function updateStatus(nextStatus, label) {
    if (nextStatus === 'cancelled' && !window.confirm('Cancel this order? This action cannot be undone.')) return
    setSavingStatus(true)
    setActionError('')
    setNotice('')
    try {
      const { order: updatedOrder } = await apiRequest(`/orders/${encodeURIComponent(orderId)}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      })
      showMutationResult(updatedOrder, `${label} completed.`)
    } catch (requestError) {
      setActionError(requestError.message)
    } finally {
      setSavingStatus(false)
    }
  }

  function toggleMember(memberId) {
    setSelectedMemberIds((current) => current.includes(memberId)
      ? current.filter((id) => id !== memberId)
      : [...current, memberId])
  }

  async function saveAssignment(event) {
    event.preventDefault()
    setSavingAssignment(true)
    setActionError('')
    setNotice('')
    try {
      const { order: updatedOrder } = await apiRequest(`/orders/${encodeURIComponent(orderId)}/assign`, {
        method: 'PATCH',
        body: JSON.stringify({ assignedMemberIds: selectedMemberIds }),
      })
      showMutationResult(updatedOrder, 'Member assignments updated.')
    } catch (requestError) {
      setActionError(requestError.message)
    } finally {
      setSavingAssignment(false)
    }
  }

  if (orderRequest.orderId !== orderId || orderRequest.loading) {
    return <p className="panel-message" aria-live="polite">Loading order details…</p>
  }
  if (orderRequest.error) {
    return (
      <div className="orders-error" role="alert">
        <p>{orderRequest.error}</p>
        <Link to="/dashboard/orders" className="secondary-button"><ArrowLeft size={14} />Back to orders</Link>
      </div>
    )
  }
  if (!order || order.id !== orderId) return null

  const auditHistory = order.auditHistory ?? []
  const unavailableAssignedCount = order.assignedMemberIds.filter((id) => !members.some((member) => member.id === id)).length

  return (
    <div className="management-page">
      <div className="orders-page-heading">
        <div>
          <Link to="/dashboard/orders" className="orders-back-link"><ArrowLeft size={15} />Back to orders</Link>
          <h2>Order {order.orderNumber}</h2>
          <p className="shg-location">Order details and leader-managed workflow.</p>
        </div>
        <Link to={`/dashboard/orders/${order.id}/edit`} className="secondary-button"><Pencil size={15} />Edit order</Link>
      </div>

      {notice && <p className="form-success order-notice" role="status">{notice}</p>}
      {actionError && <p className="form-error order-action-error" role="alert">{actionError}</p>}

      <section className="panel order-details-panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">Order information</h2>
            <p className="panel-subtitle">Created {displayDate(order.createdAt, true)}</p>
          </div>
          <span className={`status-pill status-${order.status}`}>{order.status.replaceAll('_', ' ')}</span>
        </div>
        <dl className="order-detail-grid">
          <div><dt>Order number</dt><dd>{order.orderNumber}</dd></div>
          <div><dt>Product</dt><dd>{order.product}</dd></div>
          <div><dt>Quantity</dt><dd>{order.quantity.toLocaleString()}</dd></div>
          <div><dt>Deadline</dt><dd>{displayDate(order.deadline)}</dd></div>
          <div><dt>Current status</dt><dd className="order-status-value">{order.status.replaceAll('_', ' ')}</dd></div>
          <div><dt>Assigned members</dt><dd><MemberNames ids={order.assignedMemberIds} members={members} /></dd></div>
        </dl>
      </section>

      <section className="panel order-workflow-panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">Status lifecycle</h2>
            <p className="panel-subtitle">Only the next permitted transitions are available.</p>
          </div>
        </div>
        {availableTransitions.length ? (
          <div className="order-transition-actions">
            {availableTransitions.map(({ status, label }) => (
              <button
                type="button"
                key={status}
                className={status === 'cancelled' ? 'danger-button' : 'primary-button'}
                onClick={() => updateStatus(status, label)}
                disabled={savingStatus || savingAssignment}
              >
                {label}<ArrowRight size={15} />
              </button>
            ))}
          </div>
        ) : (
          <p className="panel-message order-terminal-note">
            {order.status === 'cancelled' || order.status === 'completed'
              ? 'This order is in a terminal state and cannot transition further.'
              : 'No lifecycle actions are available.'}
          </p>
        )}
      </section>

      <section className="panel order-assignment-panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title"><UserRoundPlus size={16} aria-hidden="true" />Member assignment</h2>
            <p className="panel-subtitle">Only active members returned for your SHG can be assigned.</p>
          </div>
        </div>
        {membersLoading ? (
          <p className="panel-message">Loading active SHG members…</p>
        ) : membersError ? (
          <p className="panel-message inline-error" role="alert">{membersError}</p>
        ) : (
          <form onSubmit={saveAssignment} className="assignment-form">
            {members.length === 0 ? (
              <>
                <p className="panel-message">There are no active members available to assign.</p>
                {order.assignedMemberIds.length > 0 && (
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => setSelectedMemberIds([])}
                    disabled={savingAssignment || savingStatus}
                  >
                    Remove unavailable assignments
                  </button>
                )}
              </>
            ) : (
              <div className="assignment-member-list">
                {members.map((member) => (
                  <label className="assignment-member" key={member.id}>
                    <input
                      type="checkbox"
                      checked={selectedMemberIds.includes(member.id)}
                      onChange={() => toggleMember(member.id)}
                      disabled={savingAssignment || savingStatus}
                    />
                    <span><strong>{member.name}</strong><small>{member.email}</small></span>
                  </label>
                ))}
              </div>
            )}
            {unavailableAssignedCount > 0 && (
              <p className="order-form-note">
                {unavailableAssignedCount} existing assignment(s) are no longer in the active member list. Saving will remove them.
              </p>
            )}
            <button
              type="submit"
              className="secondary-button"
              disabled={savingAssignment || savingStatus || (members.length === 0 && !order.assignedMemberIds.length)}
            >
              {savingAssignment ? 'Saving assignments…' : 'Save assignments'}
            </button>
          </form>
        )}
      </section>

      <section className="panel order-audit-panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">Audit history</h2>
            <p className="panel-subtitle">Recorded by the backend for this order.</p>
          </div>
        </div>
        {auditHistory.length === 0 ? (
          <p className="panel-message">Audit history is not available for this order.</p>
        ) : (
          <ol className="audit-list">
            {[...auditHistory].reverse().map((entry, index) => (
              <li className="audit-entry" key={`${entry.timestamp}-${index}`}>
                <div className="audit-entry-heading">
                  <strong>{entry.action.replaceAll('_', ' ')}</strong>
                  <time dateTime={entry.timestamp}>{displayDate(entry.timestamp, true)}</time>
                </div>
                <p>Actor ID: {entry.actorId}</p>
                {entry.changes?.length > 0 && (
                  <ul>
                    {entry.changes.map((change, changeIndex) => (
                      <li key={`${change.field}-${changeIndex}`}>
                        <strong>{change.field.replaceAll(/([A-Z])/g, ' $1').toLowerCase()}</strong>
                        : {auditValue(change.before)} <span aria-hidden="true">→</span> {auditValue(change.after)}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  )
}
