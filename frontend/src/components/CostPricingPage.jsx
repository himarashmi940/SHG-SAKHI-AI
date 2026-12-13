import { useEffect, useMemo, useRef, useState } from 'react'
import { Calculator, CheckCircle2, LoaderCircle, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { Link } from 'react-router-dom'
import { apiRequest } from '../auth/api.js'

const pageLimit = 100
const proposalHistoryPageSize = 50
const decimalPattern = /^\d+(?:\.\d{1,6})?$/
const moneyPattern = /^\d+(?:\.\d{1,2})?$/
const marginPattern = /^\d+(?:\.\d{1,2})?$/
const wholeNumberFormatter = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 })

function blankMaterial() {
  return { item: '', unit: '', quantity: '', unitCost: '' }
}

function blankLabour() {
  return { description: '', hours: '', hourlyRate: '' }
}

function blankOverhead() {
  return { description: '', amount: '' }
}

function parseMinorUnits(value, label) {
  if (!moneyPattern.test(value)) throw new Error(`${label} must be a non-negative amount with up to two decimal places.`)
  const [whole, fraction = ''] = value.split('.')
  const minor = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0') || '0')
  if (minor > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`${label} is too large.`)
  return Number(minor)
}

function validatePositiveDecimal(value, label) {
  if (!decimalPattern.test(value)) {
    throw new Error(`${label} must be a positive number with up to six decimal places.`)
  }
  const [whole, fraction = ''] = value.split('.')
  const scaled = BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0') || '0')
  if (scaled <= 0n) throw new Error(`${label} must be greater than zero.`)
  return value
}

function validateMargin(value) {
  if (!marginPattern.test(value)) throw new Error('Desired profit percentage must use up to two decimal places.')
  const [whole, fraction = ''] = value.split('.')
  const hundredths = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0') || '0')
  if (hundredths > 100_000n) throw new Error('Desired profit percentage must be between 0 and 1000.')
  return value
}

function formatRupees(minorUnits) {
  if (!Number.isSafeInteger(minorUnits) || minorUnits < 0) return 'Unavailable'
  const amount = BigInt(minorUnits)
  const rupees = amount / 100n
  const paise = (amount % 100n).toString().padStart(2, '0')
  return `₹${wholeNumberFormatter.format(Number(rupees))}.${paise}`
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

async function fetchCostingHistory(orderId = '') {
  const query = new URLSearchParams({ page: '1', limit: String(proposalHistoryPageSize) })
  if (orderId) query.set('orderId', orderId)
  return apiRequest(`/cost-pricing-proposals?${query}`)
}

async function fetchCostingHistoryPage(orderId, page) {
  const query = new URLSearchParams({
    page: String(page),
    limit: String(proposalHistoryPageSize),
  })
  if (orderId) query.set('orderId', orderId)
  return apiRequest(`/cost-pricing-proposals?${query}`)
}

function ProposalBreakdown({ proposal }) {
  const calculations = proposal.calculations

  return (
    <section className="panel costing-proposal-panel" aria-labelledby="costing-review-heading">
      <div className="panel-header">
        <div>
          <h2 className="panel-title" id="costing-review-heading">Review costing proposal</h2>
          <p className="panel-subtitle">
            {proposal.orderNumber ? `${proposal.orderNumber} · ${proposal.product}` : 'Standalone costing'} · {proposal.quantity} units
          </p>
        </div>
        <span className={`status-pill status-${proposal.state}`}>{proposal.state}</span>
      </div>

      <div className="costing-details-grid">
        <div><span>Materials total</span><strong>{formatRupees(calculations.materialCostMinor)}</strong></div>
        <div><span>Labour total</span><strong>{formatRupees(calculations.labourCostMinor)}</strong></div>
        <div><span>Overhead total</span><strong>{formatRupees(calculations.overheadCostMinor)}</strong></div>
        <div><span>Total production cost</span><strong>{formatRupees(calculations.totalProductionCostMinor)}</strong></div>
        <div><span>Cost per unit</span><strong>{formatRupees(calculations.costPerUnitMinor)}</strong></div>
        <div><span>Suggested selling price per unit</span><strong>{formatRupees(calculations.suggestedSellingPricePerUnitMinor)}</strong></div>
        <div><span>Expected total revenue</span><strong>{formatRupees(calculations.expectedTotalRevenueMinor)}</strong></div>
        <div><span>Expected profit</span><strong>{formatRupees(calculations.expectedProfitMinor)}</strong></div>
        <div>
          <span>Calculated profit margin</span>
          <strong>{calculations.profitMarginPercent === null ? 'Not defined (zero revenue)' : `${calculations.profitMarginPercent}%`}</strong>
        </div>
      </div>

      <div className="costing-line-breakdowns">
        <div>
          <h3>Materials</h3>
          <div className="table-wrap">
            <table className="orders-table">
              <thead><tr><th scope="col">Material</th><th scope="col">Quantity</th><th scope="col">Unit cost</th><th scope="col">Line cost</th></tr></thead>
              <tbody>
                {proposal.materials.map((line, index) => (
                  <tr key={`${line.item}-${index}`}>
                    <td>{line.item} ({line.unit})</td>
                    <td>{line.quantity}</td>
                    <td>{formatRupees(line.unitCostMinor)}</td>
                    <td>{formatRupees(line.lineCostMinor)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        <div>
          <h3>Labour</h3>
          <div className="table-wrap">
            <table className="orders-table">
              <thead><tr><th scope="col">Work</th><th scope="col">Hours</th><th scope="col">Hourly rate</th><th scope="col">Line cost</th></tr></thead>
              <tbody>
                {proposal.labour.map((line, index) => (
                  <tr key={`${line.description}-${index}`}>
                    <td>{line.description}</td>
                    <td>{line.hours}</td>
                    <td>{formatRupees(line.hourlyRateMinor)}</td>
                    <td>{formatRupees(line.lineCostMinor)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        <div>
          <h3>Overheads</h3>
          <div className="table-wrap">
            <table className="orders-table">
              <thead><tr><th scope="col">Description</th><th scope="col">Amount</th></tr></thead>
              <tbody>
                {proposal.overheads.map((line, index) => (
                  <tr key={`${line.description}-${index}`}>
                    <td>{line.description}</td>
                    <td>{formatRupees(line.costMinor)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div className="costing-formulas">
        <h3>How these figures were calculated</h3>
        <p>Currency: INR. All money values are rounded half-up to the nearest paise as described below.</p>
        <ul>{proposal.formulas.map((formula) => <li key={formula}>{formula}</li>)}</ul>
        <p className="costing-rounding-note">{calculations.roundingRule}</p>
        <p>This proposal is only a recommendation. Approving it records your decision; it does not change order prices or create payments.</p>
      </div>
    </section>
  )
}

export default function CostPricingPage() {
  const [orders, setOrders] = useState([])
  const [proposalHistory, setProposalHistory] = useState([])
  const [historyPagination, setHistoryPagination] = useState(null)
  const [historyOrderId, setHistoryOrderId] = useState('')
  const [selectedOrderId, setSelectedOrderId] = useState('')
  const [materials, setMaterials] = useState([blankMaterial()])
  const [labour, setLabour] = useState([blankLabour()])
  const [overheads, setOverheads] = useState([blankOverhead()])
  const [margin, setMargin] = useState('')
  const [proposalResponse, setProposalResponse] = useState(null)
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [decisionPending, setDecisionPending] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [historyLoading, setHistoryLoading] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [refreshKey, setRefreshKey] = useState(0)
  const [rejectionReason, setRejectionReason] = useState('')
  const traceIdRef = useRef(null)
  const historyRequestPendingRef = useRef(false)

  useEffect(() => {
    let active = true
    async function loadPage() {
      try {
        const currentOrders = await fetchAllOrders()
        if (!active) return
        setOrders(currentOrders)
        const history = await fetchCostingHistory()
        if (active) {
          setProposalHistory(history.proposals)
          setHistoryPagination(history.pagination)
        }
        const savedProposalId = window.sessionStorage.getItem('shg-sakhi-cost-pricing-proposal')
        if (savedProposalId) {
          try {
            const savedProposal = await apiRequest(
              `/v1/agents/cost_pricing/proposals/${encodeURIComponent(savedProposalId)}`,
            )
            if (active) setProposalResponse(savedProposal)
          } catch (requestError) {
            if (requestError.status === 404 || requestError.status === 403) {
              window.sessionStorage.removeItem('shg-sakhi-cost-pricing-proposal')
              if (active) setError('The saved costing proposal is not available to this account.')
            } else if (active) {
              setError(requestError.message)
            }
          }
        }
      } catch (requestError) {
        if (active) setError(requestError.message)
      } finally {
        if (active) setLoading(false)
      }
    }
    loadPage()
    return () => {
      active = false
    }
  }, [refreshKey])

  const selectedOrder = useMemo(
    () => orders.find((order) => order.id === selectedOrderId) ?? null,
    [orders, selectedOrderId],
  )
  const proposal = proposalResponse?.proposal ?? null
  const isPendingProposal = proposal?.state === 'pending'
  const isDecidedProposal = proposal && ['approved', 'rejected', 'expired'].includes(proposal.state)

  function resetProposalForEdits() {
    if (isPendingProposal) return
    setProposalResponse(null)
    setError('')
    setSuccess('')
    traceIdRef.current = null
  }

  function updateLine(setter, index, field, value) {
    resetProposalForEdits()
    setter((current) => current.map((line, lineIndex) => (
      lineIndex === index ? { ...line, [field]: value } : line
    )))
  }

  function updateOrder(value) {
    resetProposalForEdits()
    setSelectedOrderId(value)
  }

  async function submitCosting(event) {
    event.preventDefault()
    setError('')
    setSuccess('')
    if (!selectedOrder) {
      setError('Select an existing order so its saved quantity can be used in the costing.')
      return
    }

    let payload
    try {
      payload = {
        order_id: selectedOrder.id,
        quantity: selectedOrder.quantity,
        currency: 'INR',
        materials: materials.map((line, index) => ({
          item: line.item.trim(),
          unit: line.unit.trim(),
          quantity: validatePositiveDecimal(line.quantity, `Material ${index + 1} quantity`),
          unit_cost_minor: parseMinorUnits(line.unitCost, `Material ${index + 1} unit cost`),
        })),
        labour: labour.map((line, index) => ({
          description: line.description.trim(),
          hours: validatePositiveDecimal(line.hours, `Labour ${index + 1} hours`),
          hourly_rate_minor: parseMinorUnits(line.hourlyRate, `Labour ${index + 1} hourly rate`),
        })),
        overheads: overheads.map((line, index) => ({
          description: line.description.trim(),
          cost_minor: parseMinorUnits(line.amount, `Overhead ${index + 1} amount`),
        })),
        desired_profit_margin_percent: validateMargin(margin),
      }
      if (payload.materials.some((line) => !line.item || !line.unit)) {
        throw new Error('Enter a name and unit for every material line.')
      }
      if (payload.labour.some((line) => !line.description)) {
        throw new Error('Enter a work description for every labour line.')
      }
      if (payload.overheads.some((line) => !line.description)) {
        throw new Error('Enter a description for every overhead line. Enter 0.00 if there is no overhead.')
      }
    } catch (validationError) {
      setError(validationError.message)
      return
    }

    if (!traceIdRef.current) traceIdRef.current = crypto.randomUUID()
    setSubmitting(true)
    try {
      const response = await apiRequest('/v1/agents/cost_pricing/run', {
        method: 'POST',
        body: JSON.stringify({
          agent: 'cost_pricing',
          trace_id: traceIdRef.current,
          payload,
        }),
      })
      setProposalResponse(response)
      if (response.proposal?.id) {
        window.sessionStorage.setItem('shg-sakhi-cost-pricing-proposal', response.proposal.id)
      }
      setHistoryOrderId('')
      try {
        const history = await fetchCostingHistory()
        setProposalHistory(history.proposals)
        setHistoryPagination(history.pagination)
      } catch (historyError) {
        setError(`Proposal saved, but costing history could not be refreshed: ${historyError.message}`)
      }
      if (response.execution_status === 'clarification_required') {
        setSuccess('')
      } else if (response.execution_status === 'awaiting_approval') {
        setSuccess('Costing proposal saved for your review. No order price or payment was changed.')
      } else if (response.execution_status === 'invalid_request') {
        setError(response.validation_issues?.join(' ') || response.message)
      }
    } catch (requestError) {
      const payloadError = requestError.payload?.error ?? requestError.payload
      if (payloadError?.execution_status === 'outcome_uncertain') {
        setError(`${requestError.message} Retry this unchanged costing to reuse the same request ID.`)
      } else {
        setError(requestError.message)
      }
    } finally {
      setSubmitting(false)
    }
  }

  async function reconcileProposal(proposalId) {
    try {
      const response = await apiRequest(`/v1/agents/cost_pricing/proposals/${encodeURIComponent(proposalId)}`)
      setProposalResponse(response)
      if (response.proposal?.id) {
        window.sessionStorage.setItem('shg-sakhi-cost-pricing-proposal', response.proposal.id)
      }
      if (response.proposal?.state === 'approved') {
        setSuccess('The backend confirms that your approval was recorded.')
        setError('')
      } else if (response.proposal?.state === 'rejected') {
        setSuccess('The backend confirms that your rejection was recorded.')
        setError('')
      } else if (response.proposal?.state === 'pending') {
        setError('The proposal is still awaiting a decision. No approval or rejection has been confirmed.')
      }
    } catch (requestError) {
      setError(`${requestError.message} The decision outcome is not confirmed; check this proposal again before retrying.`)
    }
  }

  async function decideProposal(decision) {
    if (!proposal?.id || !isPendingProposal) return
    const actionText = decision === 'approve' ? 'Approve this costing proposal?' : 'Reject this costing proposal?'
    if (!window.confirm(`${actionText}\n\nThis records your decision only. It will not change an order price or create a payment.`)) return

    setDecisionPending(true)
    setError('')
    setSuccess('')
    try {
      const response = await apiRequest(
        `/v1/agents/cost_pricing/proposals/${encodeURIComponent(proposal.id)}/${decision}`,
        { method: 'POST', body: JSON.stringify(decision === 'reject' && rejectionReason.trim() ? { reason: rejectionReason.trim() } : {}) },
      )
      const expectedState = decision === 'approve' ? 'approved' : 'rejected'
      if (response.execution_status !== expectedState || response.proposal?.state !== expectedState) {
        setError('The backend response did not confirm this decision. Check the saved proposal status before continuing.')
        return
      }
      setProposalResponse(response)
      window.sessionStorage.setItem('shg-sakhi-cost-pricing-proposal', response.proposal.id)
      setSuccess(decision === 'approve'
        ? 'Approval recorded. No order price or payment was changed.'
        : 'Rejection recorded.')
      traceIdRef.current = null
    } catch (requestError) {
      setError(`${requestError.message} Checking the saved proposal status…`)
      await reconcileProposal(proposal.id)
    } finally {
      setDecisionPending(false)
    }
  }

  async function refreshOrders() {
    if (historyRequestPendingRef.current) return
    historyRequestPendingRef.current = true
    setRefreshing(true)
    setError('')
    setSuccess('')
    try {
      const [currentOrders, history] = await Promise.all([
        fetchAllOrders(),
        fetchCostingHistory(historyOrderId),
      ])
      setOrders(currentOrders)
      setProposalHistory(history.proposals)
      setHistoryPagination(history.pagination)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setRefreshing(false)
      historyRequestPendingRef.current = false
    }
  }

  async function searchProposalHistory(event) {
    event.preventDefault()
    if (historyRequestPendingRef.current) return
    historyRequestPendingRef.current = true
    setHistoryLoading(true)
    setError('')
    try {
      const history = await fetchCostingHistory(historyOrderId)
      setProposalHistory(history.proposals)
      setHistoryPagination(history.pagination)
    } catch (requestError) {
      setError(`Could not load costing history: ${requestError.message}`)
    } finally {
      setHistoryLoading(false)
      historyRequestPendingRef.current = false
    }
  }

  async function loadMoreProposalHistory() {
    if (historyRequestPendingRef.current || !historyPagination?.hasMore) return
    historyRequestPendingRef.current = true
    setHistoryLoading(true)
    setError('')
    try {
      const history = await fetchCostingHistoryPage(historyOrderId, historyPagination.page + 1)
      setProposalHistory((current) => [...current, ...history.proposals])
      setHistoryPagination(history.pagination)
    } catch (requestError) {
      setError(`Could not load more costing history: ${requestError.message}`)
    } finally {
      setHistoryLoading(false)
      historyRequestPendingRef.current = false
    }
  }

  async function openHistoricalProposal(proposalId) {
    try {
      const response = await apiRequest(`/v1/agents/cost_pricing/proposals/${encodeURIComponent(proposalId)}`)
      setProposalResponse(response)
      window.sessionStorage.setItem('shg-sakhi-cost-pricing-proposal', proposalId)
      setError('')
      setSuccess('')
    } catch (requestError) {
      setError(requestError.message)
    }
  }

  function startNewCosting() {
    window.sessionStorage.removeItem('shg-sakhi-cost-pricing-proposal')
    setProposalResponse(null)
    setSelectedOrderId('')
    setMaterials([blankMaterial()])
    setLabour([blankLabour()])
    setOverheads([blankOverhead()])
    setMargin('')
    setRejectionReason('')
    setError('')
    setSuccess('')
    traceIdRef.current = null
  }

  if (loading) return <p className="panel-message" aria-live="polite">Loading real SHG orders…</p>
  if (error && orders.length === 0) {
    return (
      <div className="orders-error" role="alert">
        <p>{error}</p>
        <button type="button" className="secondary-button" onClick={() => {
          setLoading(true)
          setError('')
          setRefreshKey((current) => current + 1)
        }}>
          <RefreshCw size={14} />Retry
        </button>
      </div>
    )
  }

  return (
    <div className="management-page costing-page">
      <div className="orders-page-heading">
        <div>
          <h2>Cost &amp; Pricing</h2>
          <p className="shg-location">Prepare a transparent INR costing proposal from your entered costs and saved order quantity.</p>
        </div>
        <button type="button" className="secondary-button" onClick={refreshOrders} disabled={refreshing || historyLoading}>
          <RefreshCw size={15} />{refreshing ? 'Refreshing…' : 'Refresh orders and history'}
        </button>
      </div>

      {error && <p className="form-error allocation-alert" role="alert">{error}</p>}
      {success && <p className="form-success order-notice" role="status">{success}</p>}

      <section className="panel costing-section" aria-labelledby="costing-history-heading">
        <div className="panel-header">
          <div>
            <h2 className="panel-title" id="costing-history-heading">Costing proposal history</h2>
            <p className="panel-subtitle">Saved proposals remain available when you prepare another costing or reload this page.</p>
          </div>
        </div>
        <form className="costing-order-select" onSubmit={searchProposalHistory}>
          <label className="form-field">
            <span>Filter by order ID</span>
            <select value={historyOrderId} onChange={(event) => setHistoryOrderId(event.target.value)}>
              <option value="">All orders</option>
              {orders.map((order) => (
                <option key={order.id} value={order.id}>{order.orderNumber} · {order.product}</option>
              ))}
            </select>
          </label>
          <button type="submit" className="secondary-button" disabled={historyLoading || refreshing}>
            {historyLoading ? <LoaderCircle size={15} className="allocation-spinner" /> : null}
            {historyLoading ? 'Searching history…' : 'Search history'}
          </button>
        </form>
        {proposalHistory.length === 0 ? (
          <p className="orders-empty">No costing proposals found for this order.</p>
        ) : (
          <ul className="costing-history-list">
            {proposalHistory.map((item) => (
              <li key={item.id}>
                <button type="button" className="text-button" onClick={() => openHistoricalProposal(item.id)}>
                  {item.orderNumber ? `${item.orderNumber} · ${item.product}` : 'Standalone costing'}
                  {' · '}{item.quantity} units · {item.state}
                  {' · '}{new Date(item.createdAt).toLocaleString()}
                </button>
              </li>
            ))}
          </ul>
        )}
        {historyPagination?.hasMore && (
          <button type="button" className="text-button" onClick={loadMoreProposalHistory} disabled={historyLoading || refreshing}>
            {historyLoading ? 'Loading…' : 'Load more proposals'}
          </button>
        )}
      </section>

      {proposal ? (
        <>
          <ProposalBreakdown proposal={proposal} />
          {isPendingProposal ? (
            <section className="panel costing-decision-panel" aria-label="Proposal decision">
              <label className="form-field">
                <span>Reason for rejection <small>(optional)</small></span>
                <textarea
                  maxLength={500}
                  value={rejectionReason}
                  onChange={(event) => setRejectionReason(event.target.value)}
                  placeholder="Add a short reason if you are rejecting this proposal."
                />
              </label>
              <p>Review all inputs and calculations before choosing. No financial or order records change at this stage.</p>
              <div>
                <button type="button" className="secondary-button costing-reject-button" onClick={() => decideProposal('reject')} disabled={decisionPending}>
                  {decisionPending ? <LoaderCircle size={15} className="allocation-spinner" /> : <Trash2 size={15} />}
                  Reject proposal
                </button>
                <button type="button" className="primary-button" onClick={() => decideProposal('approve')} disabled={decisionPending}>
                  {decisionPending ? <LoaderCircle size={15} className="allocation-spinner" /> : <CheckCircle2 size={15} />}
                  Approve proposal
                </button>
              </div>
              <button type="button" className="text-button" onClick={() => reconcileProposal(proposal.id)} disabled={decisionPending}>
                Check saved proposal status
              </button>
            </section>
          ) : isDecidedProposal ? (
            <div className="costing-new-action">
              <button type="button" className="primary-button" onClick={startNewCosting}>
                <Plus size={15} />Prepare another costing
              </button>
            </div>
          ) : null}
        </>
      ) : (
        <form className="costing-form" onSubmit={submitCosting}>
          <section className="panel costing-section" aria-labelledby="costing-order-heading">
            <div className="panel-header">
              <div>
                <h2 className="panel-title" id="costing-order-heading"><Calculator size={16} />Select order</h2>
                <p className="panel-subtitle">The order quantity comes from the authenticated backend record and cannot be changed here.</p>
              </div>
            </div>
            {orders.length === 0 ? (
              <div className="orders-empty">
                <p>No orders are available for costing.</p>
                <Link to="/dashboard/orders/new" className="primary-button">Create an order</Link>
              </div>
            ) : (
              <div className="costing-order-select">
                <label className="form-field">
                  <span>Existing order</span>
                  <select required value={selectedOrderId} onChange={(event) => updateOrder(event.target.value)}>
                    <option value="">Choose an order</option>
                    {orders.map((order) => (
                      <option key={order.id} value={order.id}>
                        {order.orderNumber} · {order.product} · {order.quantity} units
                      </option>
                    ))}
                  </select>
                </label>
                {selectedOrder && (
                  <p className="costing-order-quantity" role="status">
                    Quantity used: <strong>{selectedOrder.quantity.toLocaleString()} units</strong>
                  </p>
                )}
              </div>
            )}
          </section>

          {orders.length > 0 && (
            <>
              <section className="panel costing-section" aria-labelledby="materials-heading">
                <div className="panel-header">
                  <div>
                    <h2 className="panel-title" id="materials-heading">Materials</h2>
                    <p className="panel-subtitle">Enter the actual quantity used and the unit price you know.</p>
                  </div>
                  <button type="button" className="secondary-button" onClick={() => setMaterials((current) => [...current, blankMaterial()])}>
                    <Plus size={14} />Add material
                  </button>
                </div>
                <div className="costing-line-list">
                  {materials.map((line, index) => (
                    <div className="costing-input-row material-input-row" key={index}>
                      <label className="form-field"><span>Material name</span><input required maxLength={200} value={line.item} onChange={(event) => updateLine(setMaterials, index, 'item', event.target.value)} /></label>
                      <label className="form-field"><span>Unit</span><input required maxLength={80} placeholder="kg, metres, pieces…" value={line.unit} onChange={(event) => updateLine(setMaterials, index, 'unit', event.target.value)} /></label>
                      <label className="form-field"><span>Quantity</span><input required inputMode="decimal" value={line.quantity} onChange={(event) => updateLine(setMaterials, index, 'quantity', event.target.value)} /></label>
                      <label className="form-field"><span>Unit cost (₹)</span><input required inputMode="decimal" value={line.unitCost} onChange={(event) => updateLine(setMaterials, index, 'unitCost', event.target.value)} /></label>
                      <button type="button" className="icon-button costing-remove-button" aria-label={`Remove material ${index + 1}`} onClick={() => {
                        resetProposalForEdits()
                        setMaterials((current) => current.filter((_, lineIndex) => lineIndex !== index))
                      }} disabled={materials.length === 1}>
                        <Trash2 size={16} />
                      </button>
                    </div>
                  ))}
                </div>
              </section>

              <section className="panel costing-section" aria-labelledby="labour-heading">
                <div className="panel-header">
                  <div>
                    <h2 className="panel-title" id="labour-heading">Labour</h2>
                    <p className="panel-subtitle">Enter recorded hours and the hourly rate; no member wages are assumed.</p>
                  </div>
                  <button type="button" className="secondary-button" onClick={() => setLabour((current) => [...current, blankLabour()])}>
                    <Plus size={14} />Add labour
                  </button>
                </div>
                <div className="costing-line-list">
                  {labour.map((line, index) => (
                    <div className="costing-input-row labour-input-row" key={index}>
                      <label className="form-field"><span>Work description</span><input required maxLength={200} value={line.description} onChange={(event) => updateLine(setLabour, index, 'description', event.target.value)} /></label>
                      <label className="form-field"><span>Hours</span><input required inputMode="decimal" value={line.hours} onChange={(event) => updateLine(setLabour, index, 'hours', event.target.value)} /></label>
                      <label className="form-field"><span>Hourly rate (₹)</span><input required inputMode="decimal" value={line.hourlyRate} onChange={(event) => updateLine(setLabour, index, 'hourlyRate', event.target.value)} /></label>
                      <button type="button" className="icon-button costing-remove-button" aria-label={`Remove labour ${index + 1}`} onClick={() => {
                        resetProposalForEdits()
                        setLabour((current) => current.filter((_, lineIndex) => lineIndex !== index))
                      }} disabled={labour.length === 1}>
                        <Trash2 size={16} />
                      </button>
                    </div>
                  ))}
                </div>
              </section>

              <section className="panel costing-section" aria-labelledby="overheads-heading">
                <div className="panel-header">
                  <div>
                    <h2 className="panel-title" id="overheads-heading">Overheads</h2>
                    <p className="panel-subtitle">List each overhead. If there is none, add a clear description and enter ₹0.00.</p>
                  </div>
                  <button type="button" className="secondary-button" onClick={() => setOverheads((current) => [...current, blankOverhead()])}>
                    <Plus size={14} />Add overhead
                  </button>
                </div>
                <div className="costing-line-list">
                  {overheads.map((line, index) => (
                    <div className="costing-input-row overhead-input-row" key={index}>
                      <label className="form-field"><span>Overhead description</span><input required maxLength={200} value={line.description} onChange={(event) => updateLine(setOverheads, index, 'description', event.target.value)} /></label>
                      <label className="form-field"><span>Amount (₹)</span><input required inputMode="decimal" value={line.amount} onChange={(event) => updateLine(setOverheads, index, 'amount', event.target.value)} /></label>
                      <button type="button" className="icon-button costing-remove-button" aria-label={`Remove overhead ${index + 1}`} onClick={() => {
                        resetProposalForEdits()
                        setOverheads((current) => current.filter((_, lineIndex) => lineIndex !== index))
                      }} disabled={overheads.length === 1}>
                        <Trash2 size={16} />
                      </button>
                    </div>
                  ))}
                </div>
              </section>

              <section className="panel costing-section costing-margin-section" aria-labelledby="margin-heading">
                <label className="form-field">
                  <span id="margin-heading">Desired percentage (%)</span>
                  <input required inputMode="decimal" max="1000" step="0.01" value={margin} onChange={(event) => {
                    resetProposalForEdits()
                    setMargin(event.target.value)
                  }} />
                  <small>Applied using the visible formula: cost per unit × (1 + percentage / 100).</small>
                </label>
                <p>All amounts are entered in INR. Unit costs, labour rates, and overheads must come from your own records.</p>
              </section>

              <button type="submit" className="primary-button costing-submit" disabled={submitting || historyLoading || refreshing || !selectedOrder}>
                {submitting ? <LoaderCircle size={16} className="allocation-spinner" /> : <Calculator size={16} />}
                {submitting ? 'Calculating and saving proposal…' : 'Prepare costing proposal'}
              </button>
            </>
          )}
        </form>
      )}
      {proposalResponse?.execution_status === 'clarification_required' && (
        <section className="allocation-feedback allocation-clarification" role="status">
          <strong>More information is needed</strong>
          <p>{proposalResponse.message}</p>
          {proposalResponse.missing_information?.length > 0 && <p>Missing: {proposalResponse.missing_information.join(', ')}.</p>}
          {proposalResponse.clarification_questions?.map((question) => <p key={question}>{question}</p>)}
        </section>
      )}
    </div>
  )
}
