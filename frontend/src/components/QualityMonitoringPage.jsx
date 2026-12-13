import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, CheckCircle2, ClipboardCheck, Plus, RefreshCw, ShieldCheck } from 'lucide-react'
import { useOutletContext } from 'react-router-dom'
import { apiRequest } from '../auth/api.js'

const pageLimit = 100
const eligibleOrderStatuses = new Set(['in_production', 'quality_check'])
const defectCategories = [
  ['stitching_defect', 'Stitching defect'],
  ['measurement_mismatch', 'Measurement mismatch'],
  ['material_defect', 'Fabric/material defect'],
  ['colour_mismatch', 'Colour mismatch'],
  ['finishing_defect', 'Finishing defect'],
  ['damaged_product', 'Damaged product'],
  ['packaging_defect', 'Packaging defect'],
  ['other', 'Other'],
]

function blankInspection(previousInspection = null) {
  return {
    inspectionReference: '',
    workTaskId: '',
    previousInspectionId: previousInspection?.id ?? '',
    inspectedQuantity: previousInspection ? String(previousInspection.rejectedQuantity) : '',
    acceptedQuantity: '',
    rejectedQuantity: '',
    defects: [],
    notes: '',
  }
}

function statusLabel(status) {
  return String(status ?? '').replaceAll('_', ' ')
}

function displayDate(value) {
  if (!value) return 'Not recorded'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? 'Date unavailable' : date.toLocaleString()
}

function defectLabel(category) {
  return defectCategories.find(([value]) => value === category)?.[1] ?? category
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

function StatusBadge({ status }) {
  return <span className={`status-pill status-${status}`}>{statusLabel(status)}</span>
}

function TaskTable({ tasks }) {
  if (!tasks.length) {
    return <p className="quality-muted">No work tasks are linked to this order.</p>
  }
  return (
    <div className="table-wrap">
      <table className="orders-table quality-task-table">
        <thead>
          <tr>
            <th scope="col">Member</th>
            <th scope="col">Task</th>
            <th scope="col">Allocated</th>
            <th scope="col">Progress</th>
          </tr>
        </thead>
        <tbody>
          {tasks.map((task) => (
            <tr key={task.id}>
              <td>{task.assignedTo?.name ?? 'Member unavailable'}</td>
              <td>{task.title}<small>{task.stage || 'Production work'}</small></td>
              <td>{Number.isSafeInteger(task.quantity) ? `${task.quantity.toLocaleString()} units` : 'Not recorded'}</td>
              <td>{statusLabel(task.status)} · {task.progress}%</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function InspectionSummary({ inspection }) {
  return (
    <section className="panel quality-summary-panel" aria-label="Inspection proposal summary">
      <div className="quality-summary-heading">
        <div>
          <p className="eyebrow">INSPECTION {inspection.inspectionReference}</p>
          <h3>Review inspection results</h3>
        </div>
        <StatusBadge status={inspection.status} />
      </div>
      <div className="quality-quantity-grid">
        <div><span>Inspected</span><strong>{inspection.inspectedQuantity}</strong></div>
        <div><span>Accepted</span><strong>{inspection.acceptedQuantity}</strong></div>
        <div><span>Rejected</span><strong>{inspection.rejectedQuantity}</strong></div>
      </div>
      {inspection.defects.length > 0 && (
        <div className="quality-defect-summary">
          <h4>Recorded defects</h4>
          <ul>{inspection.defects.map((defect) => (
            <li key={defect.category}>{defectLabel(defect.category)} · {defect.quantity} {defect.quantity === 1 ? 'unit' : 'units'}</li>
          ))}</ul>
        </div>
      )}
      {inspection.notes && <p className="quality-inspection-notes">{inspection.notes}</p>}
      <p className="quality-muted">Recorded {displayDate(inspection.inspectionDate)} · Trace {inspection.traceId}</p>
    </section>
  )
}

export default function QualityMonitoringPage() {
  const { searchTerm = '' } = useOutletContext()
  const [orders, setOrders] = useState([])
  const [tasks, setTasks] = useState([])
  const [members, setMembers] = useState([])
  const [selectedOrderId, setSelectedOrderId] = useState('')
  const [inspections, setInspections] = useState([])
  const [draft, setDraft] = useState(blankInspection())
  const [inspectionResponse, setInspectionResponse] = useState(null)
  const [reworkTarget, setReworkTarget] = useState(null)
  const [reworkTitle, setReworkTitle] = useState('')
  const [reworkStage, setReworkStage] = useState('quality rework')
  const [reworkAssignments, setReworkAssignments] = useState([])
  const [reworkProposal, setReworkProposal] = useState(null)
  const [rejectionReason, setRejectionReason] = useState('')
  const [loading, setLoading] = useState(true)
  const [loadedHistoryOrderId, setLoadedHistoryOrderId] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [deciding, setDeciding] = useState(false)
  const [reworkSubmitting, setReworkSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [historyError, setHistoryError] = useState('')
  const [success, setSuccess] = useState('')
  const [refreshKey, setRefreshKey] = useState(0)
  const inspectionTraceId = useRef(null)
  const reworkTraceId = useRef(null)

  const eligibleOrders = useMemo(
    () => orders.filter((order) => eligibleOrderStatuses.has(order.status)),
    [orders],
  )
  const visibleOrders = useMemo(() => {
    const query = searchTerm.trim().toLocaleLowerCase()
    if (!query) return eligibleOrders
    return eligibleOrders.filter((order) => (
      [order.orderNumber, order.product, order.status]
        .some((value) => value.toLocaleLowerCase().includes(query))
    ))
  }, [eligibleOrders, searchTerm])
  const selectedOrder = orders.find((order) => order.id === selectedOrderId) ?? null
  const historyLoading = Boolean(selectedOrderId && loadedHistoryOrderId !== selectedOrderId)
  const orderTasks = tasks.filter((task) => task.orderId === selectedOrderId)
  const currentInspection = inspectionResponse?.inspection ?? null
  const canDecideInspection = currentInspection?.state === 'pending'
  const pendingRework = reworkProposal?.proposal ?? null
  const eligibleReworkInspections = inspections.filter((inspection) => (
    inspection.status === 'rework_required'
    && !inspection.reworkProposals.some((proposal) => ['pending', 'approving', 'consumed'].includes(proposal.state))
  ))
  const reinspectionSources = inspections.filter((inspection) => inspection.status === 'reinspection_required')

  const refreshRecords = useCallback(async () => {
    const [currentOrders, taskResponse, memberResponse] = await Promise.all([
      fetchAllOrders(),
      apiRequest('/work-tasks'),
      apiRequest('/shgs/me/members'),
    ])
    setOrders(currentOrders)
    setTasks(taskResponse.tasks)
    setMembers(memberResponse.members)
  }, [])

  useEffect(() => {
    let active = true
    Promise.all([
      fetchAllOrders(),
      apiRequest('/work-tasks'),
      apiRequest('/shgs/me/members'),
    ])
      .then(([orderResponse, taskResponse, memberResponse]) => {
        if (!active) return
        setOrders(orderResponse)
        setTasks(taskResponse.tasks)
        setMembers(memberResponse.members)
        const firstEligible = orderResponse.find((order) => eligibleOrderStatuses.has(order.status))
        if (firstEligible) {
          setLoadedHistoryOrderId('')
          setSelectedOrderId(firstEligible.id)
        }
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

  useEffect(() => {
    if (!selectedOrderId) {
      return undefined
    }
    let active = true
    apiRequest(`/quality-inspections?orderId=${encodeURIComponent(selectedOrderId)}`)
      .then(({ inspections: records }) => {
        if (active) {
          setInspections(records)
          setLoadedHistoryOrderId(selectedOrderId)
        }
      })
      .catch((requestError) => {
        if (active) {
          setHistoryError(requestError.message)
          setLoadedHistoryOrderId(selectedOrderId)
        }
      })
    return () => {
      active = false
    }
  }, [selectedOrderId, refreshKey])

  function resetInspectionDraft(nextDraft = blankInspection()) {
    setDraft(nextDraft)
    setInspectionResponse(null)
    inspectionTraceId.current = null
    setError('')
    setSuccess('')
  }

  function updateDraft(field, value) {
    setDraft((current) => ({ ...current, [field]: value }))
    setInspectionResponse(null)
    inspectionTraceId.current = null
    setError('')
    setSuccess('')
  }

  function changeOrder(event) {
    setSelectedOrderId(event.target.value)
    setLoadedHistoryOrderId('')
    setInspections([])
    setHistoryError('')
    resetInspectionDraft()
    setReworkTarget(null)
    setReworkProposal(null)
    setReworkAssignments([])
    reworkTraceId.current = null
  }

  function updateDefect(index, field, value) {
    setDraft((current) => ({
      ...current,
      defects: current.defects.map((defect, defectIndex) => (
        defectIndex === index ? { ...defect, [field]: value } : defect
      )),
    }))
    setInspectionResponse(null)
    inspectionTraceId.current = null
  }

  function addDefect() {
    setDraft((current) => ({ ...current, defects: [...current.defects, { category: '', quantity: '' }] }))
    setInspectionResponse(null)
    inspectionTraceId.current = null
  }

  function removeDefect(index) {
    setDraft((current) => ({ ...current, defects: current.defects.filter((_, itemIndex) => itemIndex !== index) }))
    setInspectionResponse(null)
    inspectionTraceId.current = null
  }

  function validateDraft() {
    const inspected = Number(draft.inspectedQuantity)
    const accepted = Number(draft.acceptedQuantity)
    const rejected = Number(draft.rejectedQuantity)
    if (!draft.inspectionReference.trim()) return 'Enter an inspection reference.'
    if (!Number.isSafeInteger(inspected) || inspected < 1) return 'Inspected quantity must be a positive whole number.'
    if (!Number.isSafeInteger(accepted) || accepted < 0 || !Number.isSafeInteger(rejected) || rejected < 0) {
      return 'Accepted and rejected quantities must be non-negative whole numbers.'
    }
    if (accepted + rejected !== inspected) return 'Accepted and rejected quantities must equal the inspected quantity.'
    if (rejected > 0 && draft.defects.length === 0) return 'Add at least one defect category for rejected units.'
    if (rejected === 0 && draft.defects.length > 0) return 'Remove defect rows when no units were rejected.'
    const categories = draft.defects.map((defect) => defect.category)
    if (new Set(categories).size !== categories.length) return 'Select each defect category only once.'
    if (draft.defects.some((defect) => (
      !defect.category
      || !Number.isSafeInteger(Number(defect.quantity))
      || Number(defect.quantity) < 1
      || Number(defect.quantity) > rejected
    ))) return 'Each defect quantity must be a positive whole number no greater than rejected quantity.'
    if (draft.previousInspectionId) {
      const source = inspections.find((inspection) => inspection.id === draft.previousInspectionId)
      if (!source || inspected !== source.rejectedQuantity) return 'Reinspection quantity must match the previous rejected quantity.'
    }
    return ''
  }

  async function prepareInspection(event) {
    event.preventDefault()
    if (!selectedOrder) {
      setError('Select a production order before preparing an inspection.')
      return
    }
    const validationMessage = validateDraft()
    if (validationMessage) {
      setError(validationMessage)
      return
    }
    if (!inspectionTraceId.current) inspectionTraceId.current = crypto.randomUUID()
    setSubmitting(true)
    setError('')
    setSuccess('')
    try {
      const response = await apiRequest('/v1/agents/quality_monitoring/run', {
        method: 'POST',
        body: JSON.stringify({
          agent: 'quality_monitoring',
          trace_id: inspectionTraceId.current,
          payload: {
            order_id: selectedOrder.id,
            ...(draft.workTaskId ? { work_task_id: draft.workTaskId } : {}),
            ...(draft.previousInspectionId ? { previous_inspection_id: draft.previousInspectionId } : {}),
            inspection_reference: draft.inspectionReference.trim(),
            inspected_quantity: Number(draft.inspectedQuantity),
            accepted_quantity: Number(draft.acceptedQuantity),
            rejected_quantity: Number(draft.rejectedQuantity),
            defects: draft.defects.map((defect) => ({
              category: defect.category,
              quantity: Number(defect.quantity),
            })),
            notes: draft.notes.trim() || null,
          },
        }),
      })
      setInspectionResponse(response)
      if (response.execution_status === 'clarification_required') {
        setError(response.clarification_questions.join(' '))
      }
    } catch (requestError) {
      const response = requestError.payload?.error ?? requestError.payload
      if (response?.execution_status) {
        setInspectionResponse(response)
      } else {
        setError(`${requestError.message} If the result is uncertain, retry these same details with the same request ID.`)
      }
    } finally {
      setSubmitting(false)
    }
  }

  async function decideInspection(action) {
    if (!currentInspection?.id || !canDecideInspection) return
    const label = action === 'approve' ? 'Approve and record these inspection results' : 'Reject this inspection proposal'
    if (!window.confirm(`${label} for order ${selectedOrder?.orderNumber}?`)) return
    setDeciding(true)
    setError('')
    setSuccess('')
    try {
      const response = await apiRequest(
        `/v1/agents/quality_monitoring/proposals/${encodeURIComponent(currentInspection.id)}/${action}`,
        { method: 'POST', body: JSON.stringify(action === 'reject' && rejectionReason.trim() ? { reason: rejectionReason.trim() } : {}) },
      )
      const expectedState = action === 'approve' ? 'approved' : 'rejected'
      if (
        response.execution_status !== expectedState
        || response.inspection?.state !== expectedState
      ) {
        setError('The backend did not confirm this inspection decision. Refresh the history to check its current state.')
        return
      }
      setInspectionResponse(response)
      setSuccess(action === 'approve' ? 'Inspection results were approved and recorded.' : 'Inspection proposal was rejected.')
      await refreshInspectionHistory()
    } catch (requestError) {
      setError(`${requestError.message} Check the inspection history before retrying this decision.`)
    } finally {
      setDeciding(false)
    }
  }

  async function refreshInspectionHistory() {
    if (!selectedOrderId) return
    setLoadedHistoryOrderId('')
    setHistoryError('')
    try {
      const [{ inspections: records }, taskResponse] = await Promise.all([
        apiRequest(`/quality-inspections?orderId=${encodeURIComponent(selectedOrderId)}`),
        apiRequest('/work-tasks'),
      ])
      setInspections(records)
      setTasks(taskResponse.tasks)
      setLoadedHistoryOrderId(selectedOrderId)
    } catch (requestError) {
      setHistoryError(requestError.message)
      setLoadedHistoryOrderId(selectedOrderId)
      throw requestError
    }
  }

  function beginReinspection(source) {
    setReworkTarget(null)
    setReworkProposal(null)
    resetInspectionDraft(blankInspection(source))
    setSuccess(`Reinspection is ready for ${source.rejectedQuantity} units from ${source.inspectionReference}.`)
  }

  function beginRework(inspection) {
    setReworkTarget(inspection)
    setReworkTitle(`Correct defects from ${inspection.inspectionReference}`)
    setReworkStage('quality rework')
    setReworkAssignments(members.length ? [{ memberId: members[0].id, quantity: String(inspection.rejectedQuantity) }] : [])
    setReworkProposal(null)
    reworkTraceId.current = null
    setError('')
    setSuccess('')
  }

  function updateAssignment(index, field, value) {
    setReworkAssignments((current) => current.map((assignment, assignmentIndex) => (
      assignmentIndex === index ? { ...assignment, [field]: value } : assignment
    )))
    reworkProposal && setReworkProposal(null)
    reworkTraceId.current = null
  }

  async function prepareRework(event) {
    event.preventDefault()
    if (!reworkTarget) return
    const assignmentTotal = reworkAssignments.reduce((total, assignment) => total + Number(assignment.quantity), 0)
    const validAssignments = reworkAssignments.length > 0 && reworkAssignments.every((assignment) => (
      assignment.memberId && Number.isSafeInteger(Number(assignment.quantity)) && Number(assignment.quantity) > 0
    ))
    if (!reworkTitle.trim() || !validAssignments || assignmentTotal !== reworkTarget.rejectedQuantity) {
      setError(`Assign active SHG members so their quantities add up to exactly ${reworkTarget.rejectedQuantity}.`)
      return
    }
    if (!reworkTraceId.current) reworkTraceId.current = crypto.randomUUID()
    setReworkSubmitting(true)
    setError('')
    setSuccess('')
    try {
      const response = await apiRequest(`/quality-inspections/${encodeURIComponent(reworkTarget.id)}/rework-proposals`, {
        method: 'POST',
        body: JSON.stringify({
          traceId: reworkTraceId.current,
          title: reworkTitle.trim(),
          stage: reworkStage.trim() || 'quality rework',
          assignments: reworkAssignments.map((assignment) => ({
            memberId: assignment.memberId,
            quantity: Number(assignment.quantity),
          })),
        }),
      })
      setReworkProposal(response)
      if (response.proposal?.state === 'pending') {
        setSuccess('Corrective work proposal prepared. No tasks have been created yet.')
      }
      await refreshInspectionHistory()
    } catch (requestError) {
      setError(`${requestError.message} Retrying with these assignments will reuse the same request ID.`)
    } finally {
      setReworkSubmitting(false)
    }
  }

  async function decideRework(action) {
    if (!pendingRework?.id) return
    const actionText = action === 'approve' ? 'Approve corrective work and create the tasks' : 'Reject this corrective work proposal'
    if (!window.confirm(`${actionText}?`)) return
    setReworkSubmitting(true)
    setError('')
    setSuccess('')
    try {
      const response = await apiRequest(
        `/quality-inspections/rework-proposals/${encodeURIComponent(pendingRework.id)}/${action}`,
        { method: 'POST', body: JSON.stringify(action === 'reject' && rejectionReason.trim() ? { reason: rejectionReason.trim() } : {}) },
      )
      if (action === 'approve') {
        const taskIds = new Set(response.proposal?.taskIds ?? [])
        if (
          response.proposal?.state !== 'consumed'
          || taskIds.size !== response.tasks?.length
          || response.tasks.some((task) => !taskIds.has(task.id))
        ) {
          setError('The backend did not confirm every corrective work task. Check the proposal and task records before retrying.')
          return
        }
        setSuccess(`Corrective work approved. ${response.tasks.length} task${response.tasks.length === 1 ? '' : 's'} saved.`)
      } else if (response.proposal?.state !== 'rejected') {
        setError('The backend did not confirm rejection of this corrective work proposal.')
        return
      } else {
        setSuccess('Corrective work proposal rejected.')
      }
      setReworkProposal(response)
      await refreshInspectionHistory()
    } catch (requestError) {
      setError(`${requestError.message} Check proposal status before retrying.`)
    } finally {
      setReworkSubmitting(false)
    }
  }

  async function refreshPage() {
    setRefreshing(true)
    setError('')
    setHistoryError('')
    try {
      await refreshRecords()
      await refreshInspectionHistory()
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setRefreshing(false)
    }
  }

  function retryInitialLoad() {
    setLoading(true)
    setError('')
    setHistoryError('')
    setLoadedHistoryOrderId('')
    setRefreshKey((current) => current + 1)
  }

  if (loading) return <p className="panel-message" aria-live="polite">Loading production orders, tasks and SHG members…</p>
  if (error && orders.length === 0) {
    return (
      <div className="orders-error" role="alert">
        <p>{error}</p>
        <button type="button" className="secondary-button" onClick={retryInitialLoad}><RefreshCw size={14} />Retry</button>
      </div>
    )
  }

  return (
    <div className="management-page quality-page">
      <div className="orders-page-heading">
        <div>
          <h2>Quality monitoring</h2>
          <p className="shg-location">Record evidence-based inspections and review corrective work for your SHG orders.</p>
        </div>
        <button type="button" className="secondary-button" onClick={refreshPage} disabled={refreshing}>
          <RefreshCw size={15} className={refreshing ? 'allocation-spinner' : undefined} />
          {refreshing ? 'Refreshing…' : 'Refresh records'}
        </button>
      </div>

      {error && <p className="form-error allocation-alert" role="alert">{error}</p>}
      {success && <p className="form-success order-notice" role="status">{success}</p>}

      <section className="panel quality-order-panel" aria-labelledby="quality-order-heading">
        <div className="panel-header">
          <div>
            <h2 className="panel-title" id="quality-order-heading"><ClipboardCheck size={16} />Production order</h2>
            <p className="panel-subtitle">Only real orders in production or quality check are listed.</p>
          </div>
        </div>
        {eligibleOrders.length === 0 ? (
          <div className="quality-empty"><h3>No orders ready for inspection</h3><p>Orders appear here after entering production or quality check.</p></div>
        ) : visibleOrders.length === 0 ? (
          <div className="quality-empty"><h3>No matching orders</h3><p>There are no production orders matching “{searchTerm.trim()}”.</p></div>
        ) : (
          <div className="quality-order-select">
            <label className="form-field">
              <span>Select order</span>
              <select value={selectedOrderId} onChange={changeOrder}>
                {visibleOrders.map((order) => (
                  <option key={order.id} value={order.id}>{order.orderNumber} · {order.product}</option>
                ))}
              </select>
            </label>
            {selectedOrder && (
              <div className="quality-order-facts">
                <div><span>Quantity</span><strong>{selectedOrder.quantity}</strong></div>
                <div><span>Order status</span><StatusBadge status={selectedOrder.status} /></div>
                <div><span>Deadline</span><strong>{displayDate(selectedOrder.deadline)}</strong></div>
              </div>
            )}
          </div>
        )}
      </section>

      {selectedOrder && (
        <>
          <section className="panel quality-task-panel" aria-labelledby="quality-tasks-heading">
            <div className="panel-header">
              <div>
                <h2 className="panel-title" id="quality-tasks-heading">Production and allocated work</h2>
                <p className="panel-subtitle">{selectedOrder.product} · {orderTasks.length} saved task{orderTasks.length === 1 ? '' : 's'}</p>
              </div>
            </div>
            <TaskTable tasks={orderTasks} />
          </section>

          <section className="panel quality-inspection-panel" aria-labelledby="quality-inspection-heading">
            <div className="panel-header">
              <div>
                <h2 className="panel-title" id="quality-inspection-heading"><ShieldCheck size={16} />Prepare an inspection</h2>
                <p className="panel-subtitle">Enter only quantities and defects observed by the inspector.</p>
              </div>
              {draft.previousInspectionId && <StatusBadge status="reinspection_required" />}
            </div>
            <form className="quality-form" onSubmit={prepareInspection}>
              <div className="quality-form-grid">
                <label className="form-field">
                  <span>Inspection reference</span>
                  <input value={draft.inspectionReference} onChange={(event) => updateDraft('inspectionReference', event.target.value)} maxLength="120" required />
                </label>
                <label className="form-field">
                  <span>Work task (optional)</span>
                  <select value={draft.workTaskId} onChange={(event) => updateDraft('workTaskId', event.target.value)}>
                    <option value="">Order-level inspection</option>
                    {orderTasks.map((task) => <option key={task.id} value={task.id}>{task.title} · {task.quantity} units</option>)}
                  </select>
                </label>
                <label className="form-field">
                  <span>Inspected quantity</span>
                  <input
                    type="number"
                    min="1"
                    step="1"
                    value={draft.inspectedQuantity}
                    onChange={(event) => updateDraft('inspectedQuantity', event.target.value)}
                    readOnly={Boolean(draft.previousInspectionId)}
                    required
                  />
                  {draft.previousInspectionId && <small>Reinspection covers the source inspection&apos;s rejected quantity.</small>}
                </label>
                <label className="form-field">
                  <span>Accepted quantity</span>
                  <input type="number" min="0" step="1" value={draft.acceptedQuantity} onChange={(event) => updateDraft('acceptedQuantity', event.target.value)} required />
                </label>
                <label className="form-field">
                  <span>Rejected quantity</span>
                  <input type="number" min="0" step="1" value={draft.rejectedQuantity} onChange={(event) => updateDraft('rejectedQuantity', event.target.value)} required />
                </label>
                <label className="form-field quality-notes-field">
                  <span>Inspection notes (optional)</span>
                  <textarea value={draft.notes} onChange={(event) => updateDraft('notes', event.target.value)} maxLength="2000" rows="3" />
                </label>
              </div>

              <div className="quality-defects-section">
                <div className="quality-subheading">
                  <div><h3>Defect categories</h3><p>Required when rejected quantity is greater than zero.</p></div>
                  <button type="button" className="secondary-button" onClick={addDefect} disabled={Number(draft.rejectedQuantity) === 0}>
                    <Plus size={14} />Add defect
                  </button>
                </div>
                {draft.defects.length === 0 ? (
                  <p className="quality-muted">No defect categories recorded.</p>
                ) : draft.defects.map((defect, index) => (
                  <div className="quality-defect-row" key={`defect-${index}`}>
                    <label className="form-field">
                      <span>Defect type</span>
                      <select value={defect.category} onChange={(event) => updateDefect(index, 'category', event.target.value)} required>
                        <option value="">Select category</option>
                        {defectCategories.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                      </select>
                    </label>
                    <label className="form-field">
                      <span>Affected units</span>
                      <input type="number" min="1" max={draft.rejectedQuantity || undefined} step="1" value={defect.quantity} onChange={(event) => updateDefect(index, 'quantity', event.target.value)} required />
                    </label>
                    <button type="button" className="icon-button quality-remove-button" aria-label={`Remove defect ${index + 1}`} onClick={() => removeDefect(index)}>×</button>
                  </div>
                ))}
              </div>
              <div className="quality-form-footer">
                <p><AlertCircle size={15} />Accepted + rejected must equal inspected. Results remain pending until you approve.</p>
                <button type="submit" className="primary-button" disabled={submitting || !selectedOrder}>
                  {submitting ? 'Preparing…' : 'Prepare inspection proposal'}
                </button>
              </div>
            </form>
          </section>

          {inspectionResponse?.execution_status === 'clarification_required' && (
            <div className="quality-feedback quality-feedback-clarification" role="status">
              <strong>More information needed</strong>
              <ul>{inspectionResponse.clarification_questions.map((question) => <li key={question}>{question}</li>)}</ul>
            </div>
          )}
          {inspectionResponse?.execution_status === 'invalid_request' && (
            <div className="quality-feedback quality-feedback-error" role="alert">
              <strong>Inspection details need correction</strong>
              <ul>{inspectionResponse.validation_issues.map((issue) => <li key={issue}>{issue}</li>)}</ul>
            </div>
          )}
          {currentInspection && (
            <>
              <InspectionSummary inspection={currentInspection} />
              {canDecideInspection && (
                <section className="panel quality-decision-panel">
                  <p>Review the recorded evidence. Approval saves this inspection result; it does not change order quantities or status.</p>
                  <label className="form-field">
                    <span>Decision note (optional)</span>
                    <input value={rejectionReason} onChange={(event) => setRejectionReason(event.target.value)} maxLength="500" />
                  </label>
                  <div>
                    <button type="button" className="primary-button" onClick={() => decideInspection('approve')} disabled={deciding}>
                      {deciding ? 'Saving…' : 'Approve results'}
                    </button>
                    <button type="button" className="secondary-button quality-reject-button" onClick={() => decideInspection('reject')} disabled={deciding}>
                      Reject proposal
                    </button>
                  </div>
                </section>
              )}
            </>
          )}

          {eligibleReworkInspections.length > 0 && (
            <section className="panel quality-rework-panel" aria-labelledby="quality-rework-heading">
              <div className="panel-header">
                <div><h2 className="panel-title" id="quality-rework-heading">Corrective work</h2><p className="panel-subtitle">Assignments must cover the rejected quantity exactly.</p></div>
              </div>
              <div className="quality-rework-source-list">
                {eligibleReworkInspections.map((inspection) => (
                  <div className="quality-rework-source" key={inspection.id}>
                    <div><strong>{inspection.inspectionReference}</strong><span>{inspection.rejectedQuantity} rejected units · {inspection.defects.map((item) => defectLabel(item.category)).join(', ')}</span></div>
                    <button type="button" className="secondary-button" onClick={() => beginRework(inspection)}>Plan rework</button>
                  </div>
                ))}
              </div>
            </section>
          )}

          {reworkTarget && (
            <section className="panel quality-rework-form-panel" aria-labelledby="quality-rework-form-heading">
              <div className="panel-header">
                <div><h2 className="panel-title" id="quality-rework-form-heading">Plan corrective work</h2><p className="panel-subtitle">{reworkTarget.inspectionReference} · {reworkTarget.rejectedQuantity} rejected units</p></div>
                <button type="button" className="text-button" onClick={() => setReworkTarget(null)}>Close</button>
              </div>
              <form className="quality-form" onSubmit={prepareRework}>
                <div className="quality-form-grid">
                  <label className="form-field"><span>Task title</span><input value={reworkTitle} onChange={(event) => { setReworkTitle(event.target.value); setReworkProposal(null); reworkTraceId.current = null }} maxLength="200" required /></label>
                  <label className="form-field"><span>Work stage</span><input value={reworkStage} onChange={(event) => { setReworkStage(event.target.value); setReworkProposal(null); reworkTraceId.current = null }} maxLength="100" /></label>
                </div>
                <div className="quality-subheading">
                  <div><h3>Member assignments</h3><p>Rework quantity: {reworkAssignments.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0)} / {reworkTarget.rejectedQuantity}</p></div>
                  <button type="button" className="secondary-button" onClick={() => setReworkAssignments((current) => [...current, { memberId: '', quantity: '' }])} disabled={!members.length}><Plus size={14} />Add member</button>
                </div>
                {members.length === 0 ? (
                  <p className="quality-muted">No active SHG members are available for assignment.</p>
                ) : reworkAssignments.map((assignment, index) => (
                  <div className="quality-defect-row" key={`assignment-${index}`}>
                    <label className="form-field"><span>Active member</span><select value={assignment.memberId} onChange={(event) => updateAssignment(index, 'memberId', event.target.value)} required><option value="">Select member</option>{members.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}</select></label>
                    <label className="form-field"><span>Units</span><input type="number" min="1" max={reworkTarget.rejectedQuantity} step="1" value={assignment.quantity} onChange={(event) => updateAssignment(index, 'quantity', event.target.value)} required /></label>
                    <button type="button" className="icon-button quality-remove-button" aria-label={`Remove member assignment ${index + 1}`} onClick={() => setReworkAssignments((current) => current.filter((_, itemIndex) => itemIndex !== index))}>×</button>
                  </div>
                ))}
                <div className="quality-form-footer">
                  <p>Tasks are created only after explicit approval. Members will see only tasks assigned to them.</p>
                  <button type="submit" className="primary-button" disabled={reworkSubmitting || !members.length}>
                    {reworkSubmitting ? 'Preparing…' : 'Prepare rework proposal'}
                  </button>
                </div>
              </form>
            </section>
          )}

          {reworkProposal && (
            <section className="panel quality-summary-panel" aria-label="Corrective work proposal review">
              <div className="quality-summary-heading">
                <div><p className="eyebrow">CORRECTIVE WORK</p><h3>{reworkProposal.proposal?.title ?? 'Rework proposal'}</h3></div>
                <StatusBadge status={reworkProposal.proposal?.state} />
              </div>
              <ul className="quality-rework-review-list">
                {(reworkProposal.proposal?.assignments ?? []).map((assignment) => (
                  <li key={assignment.memberId}>
                    {members.find((member) => member.id === assignment.memberId)?.name ?? 'Assigned member'} · {assignment.quantity} units
                  </li>
                ))}
              </ul>
              {reworkProposal.proposal?.state === 'pending' && (
                <div className="quality-decision-actions">
                  <button type="button" className="primary-button" onClick={() => decideRework('approve')} disabled={reworkSubmitting}>Approve and create tasks</button>
                  <button type="button" className="secondary-button quality-reject-button" onClick={() => decideRework('reject')} disabled={reworkSubmitting}>Reject proposal</button>
                </div>
              )}
            </section>
          )}

          {reinspectionSources.length > 0 && (
            <section className="panel quality-rework-panel">
              <div className="panel-header"><div><h2 className="panel-title">Reinspection required</h2><p className="panel-subtitle">Corrective tasks are recorded complete. Reinspect the same rejected quantity.</p></div></div>
              <div className="quality-rework-source-list">
                {reinspectionSources.map((inspection) => (
                  <div className="quality-rework-source" key={inspection.id}>
                    <div><strong>{inspection.inspectionReference}</strong><span>{inspection.rejectedQuantity} units ready for reinspection</span></div>
                    <button type="button" className="primary-button" onClick={() => beginReinspection(inspection)}>Request reinspection</button>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="panel quality-history-panel" aria-labelledby="quality-history-heading">
            <div className="panel-header">
              <div><h2 className="panel-title" id="quality-history-heading">Inspection history</h2><p className="panel-subtitle">Saved inspection results and proposal audit states for this order.</p></div>
              <span className="live-data-badge"><ClipboardCheck size={14} />{inspections.length} records</span>
            </div>
            {historyLoading ? (
              <p className="panel-message" aria-live="polite">Loading inspection history…</p>
            ) : historyError ? (
              <div className="orders-error" role="alert"><p>{historyError}</p><button type="button" className="secondary-button" onClick={refreshPage}><RefreshCw size={14} />Retry</button></div>
            ) : inspections.length === 0 ? (
              <div className="quality-empty"><h3>Awaiting inspection</h3><p>No inspection records are saved for this order yet.</p></div>
            ) : (
              <div className="quality-history-list">
                {inspections.map((inspection) => (
                  <article className="quality-history-card" key={inspection.id}>
                    <div className="quality-history-heading">
                      <div><strong>{inspection.inspectionReference}</strong><span>{displayDate(inspection.inspectionDate)}</span></div>
                      <StatusBadge status={inspection.status} />
                    </div>
                    <div className="quality-history-counts">
                      <span>{inspection.inspectedQuantity} inspected</span>
                      <span>{inspection.acceptedQuantity} accepted</span>
                      <span>{inspection.rejectedQuantity} rejected</span>
                    </div>
                    {inspection.previousInspectionId && <p className="quality-muted">Reinspection of record {inspection.previousInspectionId}</p>}
                    {inspection.defects.length > 0 && <p className="quality-muted">{inspection.defects.map((defect) => `${defectLabel(defect.category)} (${defect.quantity})`).join(' · ')}</p>}
                    {inspection.reworkProposals.map((proposal) => (
                      <div className="quality-history-rework" key={proposal.id}>
                        <span>{proposal.title} · {proposal.state.replaceAll('_', ' ')}</span>
                        <span>{proposal.assignments.reduce((sum, item) => sum + item.quantity, 0)} corrective units · {proposal.taskIds.length} saved task(s)</span>
                      </div>
                    ))}
                    <div className="quality-audit-list">
                      {inspection.auditHistory.map((entry, index) => (
                        <span key={`${entry.action}-${index}`}><CheckCircle2 size={13} />{entry.action} · {displayDate(entry.timestamp)}</span>
                      ))}
                      {inspection.state === 'pending' && (
                        <button
                          type="button"
                          className="text-button quality-history-review"
                          onClick={() => {
                            setInspectionResponse({
                              execution_status: 'awaiting_approval',
                              operation_performed: false,
                              proposal_id: inspection.id,
                              inspection,
                            })
                            setError('')
                          }}
                        >
                          Review pending inspection
                        </button>
                      )}
                      {inspection.reworkProposals.filter((proposal) => proposal.state === 'pending').map((proposal) => (
                        <button
                          type="button"
                          className="text-button quality-history-review"
                          key={`review-${proposal.id}`}
                          onClick={() => setReworkProposal({ proposal })}
                        >
                          Review pending corrective work
                        </button>
                      ))}
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  )
}
