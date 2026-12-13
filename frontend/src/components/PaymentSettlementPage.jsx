import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CheckCircle2, CreditCard, LoaderCircle, RefreshCw, Wallet, XCircle } from 'lucide-react'
import { apiRequest } from '../auth/api.js'

const pageLimit = 100
const eligibleOrderStatuses = new Set(['accepted', 'in_production', 'quality_check', 'ready', 'completed'])
const moneyPattern = /^\d+(?:\.\d{1,2})?$/
const paymentMethods = [
  ['cash', 'Cash'],
  ['upi', 'UPI'],
  ['bank_transfer', 'Bank transfer'],
  ['cheque', 'Cheque'],
  ['other', 'Other'],
]

function amountToMinor(value, label) {
  if (!moneyPattern.test(value)) throw new Error(`${label} must be a positive INR amount with up to two decimal places.`)
  const [whole, fraction = ''] = value.split('.')
  const minor = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0') || '0')
  if (minor <= 0n || minor > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`${label} is outside the supported amount range.`)
  return Number(minor)
}

function formatRupees(minor) {
  if (!Number.isSafeInteger(minor) || minor < 0) return 'Unavailable'
  const amount = BigInt(minor)
  const rupees = amount / 100n
  const paise = (amount % 100n).toString().padStart(2, '0')
  return `₹${new Intl.NumberFormat('en-IN').format(Number(rupees))}.${paise}`
}

function dateToday() {
  return new Date().toISOString().slice(0, 10)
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

function Status({ value }) {
  return <span className={`status-pill status-${value}`}>{String(value).replaceAll('_', ' ')}</span>
}

function PaymentHistory({ entries }) {
  if (!entries.length) return <p className="payment-muted">No actual payments recorded.</p>
  return (
    <ul className="payment-history">
      {entries.map((entry) => (
        <li key={entry.traceId}>
          <strong>{formatRupees(entry.amountMinor)}</strong>
          <span>{new Date(entry.paidAt).toLocaleDateString()} · {entry.paymentMethod.replaceAll('_', ' ')}</span>
          <small>{entry.transactionReference || entry.evidenceNote || entry.evidenceDescription || 'No reference provided'}</small>
        </li>
      ))}
    </ul>
  )
}

export default function PaymentSettlementPage() {
  const [orders, setOrders] = useState([])
  const [members, setMembers] = useState([])
  const [tasks, setTasks] = useState([])
  const [receivables, setReceivables] = useState([])
  const [proposals, setProposals] = useState([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [invoice, setInvoice] = useState({ orderId: '', reference: '', amount: '' })
  const [receipt, setReceipt] = useState({ receivableId: '', amount: '', paidAt: dateToday(), method: 'cash', reference: '', evidence: '' })
  const [settlement, setSettlement] = useState({ memberId: '', taskIds: [], amount: '', basis: '', reworkTreatment: '' })
  const [paymentDraft, setPaymentDraft] = useState({ proposalId: '', amount: '', paidAt: dateToday(), method: 'cash', reference: '', evidence: '' })
  const traceIds = useRef({})

  const refresh = useCallback(async () => {
    const [orderRecords, taskResult, memberResult, invoiceResult, proposalResult] = await Promise.all([
      fetchAllOrders(),
      apiRequest('/work-tasks'),
      apiRequest('/shgs/me/members'),
      apiRequest('/customer-receivables'),
      apiRequest('/member-settlements'),
    ])
    setOrders(orderRecords)
    setTasks(taskResult.tasks)
    setMembers(memberResult.members)
    setReceivables(invoiceResult.receivables)
    setProposals(proposalResult.proposals)
  }, [])

  useEffect(() => {
    let active = true
    Promise.all([
      fetchAllOrders(),
      apiRequest('/work-tasks'),
      apiRequest('/shgs/me/members'),
      apiRequest('/customer-receivables'),
      apiRequest('/member-settlements'),
    ])
      .then(([orderRecords, taskResult, memberResult, invoiceResult, proposalResult]) => {
        if (!active) return
        setOrders(orderRecords)
        setTasks(taskResult.tasks)
        setMembers(memberResult.members)
        setReceivables(invoiceResult.receivables)
        setProposals(proposalResult.proposals)
      })
      .catch((requestError) => { if (active) setError(requestError.message) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [refresh])

  const acceptedOrders = useMemo(() => orders.filter((order) => eligibleOrderStatuses.has(order.status)), [orders])
  const memberTasks = useMemo(() => tasks.filter((task) => (
    task.assignedTo?.id === settlement.memberId
    && task.orderId
    && task.status === 'completed'
    && task.progress === 100
  )), [tasks, settlement.memberId])
  const selectedTasks = useMemo(
    () => memberTasks.filter((task) => settlement.taskIds.includes(task.id)),
    [memberTasks, settlement.taskIds],
  )
  const selectedReworkTasks = selectedTasks.filter((task) => task.qualityReworkProposalId)

  function traceFor(key) {
    if (!traceIds.current[key]) traceIds.current[key] = crypto.randomUUID()
    return traceIds.current[key]
  }

  function clearTrace(key) {
    delete traceIds.current[key]
  }

  async function performAction(key, action) {
    setBusy(key)
    setError('')
    setSuccess('')
    try {
      await action()
      clearTrace(key)
      await refresh()
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy('')
    }
  }

  async function createInvoice(event) {
    event.preventDefault()
    setError('')
    try {
      const amountDueMinor = amountToMinor(invoice.amount, 'Invoice amount')
      if (!invoice.reference.trim()) throw new Error('Enter the actual invoice or contract reference.')
      if (!window.confirm('Record this leader-entered invoice as a customer receivable? This does not record any payment received.')) return
      await performAction('invoice', async () => {
        const response = await apiRequest('/v1/agents/payment_settlement/run', {
          method: 'POST',
          body: JSON.stringify({
            agent: 'payment_settlement',
            trace_id: traceFor('invoice'),
            payload: {
              workflow: 'customer_receivable',
              currency: 'INR',
              order_id: invoice.orderId,
              invoice_reference: invoice.reference.trim(),
              amount_due_minor: amountDueMinor,
            },
          }),
        })
        if (response.execution_status !== 'customer_receivable_created' || !response.receivable) {
          throw new Error(response.message || 'The receivable was not confirmed by the backend.')
        }
        setSuccess('Customer receivable recorded. No payment is assumed or recorded.')
        setInvoice({ orderId: '', reference: '', amount: '' })
      })
    } catch (requestError) {
      setError(requestError.message)
    }
  }

  async function recordReceipt(event) {
    event.preventDefault()
    try {
      const amountMinor = amountToMinor(receipt.amount, 'Receipt amount')
      if (!receipt.receivableId) throw new Error('Select an open invoice.')
      if (receipt.method !== 'cash' && !receipt.reference.trim()) throw new Error('Enter a transaction reference for non-cash payments.')
      if (!window.confirm('Record this amount as actually received from the customer?')) return
      await performAction('receipt', async () => {
        const id = traceFor('receipt')
        const response = await apiRequest(`/v1/agents/payment_settlement/receivables/${encodeURIComponent(receipt.receivableId)}/receipts`, {
          method: 'POST',
          body: JSON.stringify({
            trace_id: id,
            amount_minor: amountMinor,
            currency: 'INR',
            paid_at: receipt.paidAt,
            payment_method: receipt.method,
            transaction_reference: receipt.reference.trim() || null,
            evidence_note: receipt.evidence.trim() || null,
          }),
        })
        if (response.execution_status !== 'payment_recorded') throw new Error(response.message || 'The receipt was not confirmed.')
        setReceipt((current) => ({ ...current, amount: '', reference: '', evidence: '' }))
        setSuccess('Actual customer receipt recorded.')
      })
    } catch (requestError) {
      setError(requestError.message)
    }
  }

  async function createSettlement(event) {
    event.preventDefault()
    try {
      const proposedAmountMinor = amountToMinor(settlement.amount, 'Proposed settlement')
      if (!settlement.memberId || !settlement.taskIds.length) throw new Error('Select a member and their completed work evidence.')
      if (!settlement.basis.trim()) throw new Error('A supporting basis is required. No payout formula is assumed.')
      if (selectedReworkTasks.length && !settlement.reworkTreatment.trim()) {
        throw new Error('Explain the leader-agreed treatment for selected corrective rework.')
      }
      if (!window.confirm('Submit this leader-entered settlement amount for explicit review? No payment will be recorded.')) return
      await performAction('proposal', async () => {
        const id = traceFor('proposal')
        const response = await apiRequest('/v1/agents/payment_settlement/run', {
          method: 'POST',
          body: JSON.stringify({
            agent: 'payment_settlement',
            trace_id: id,
            payload: {
              workflow: 'member_settlement',
              currency: 'INR',
              member_id: settlement.memberId,
              proposed_amount_minor: proposedAmountMinor,
              basis_description: settlement.basis.trim(),
              completed_task_ids: selectedTasks.filter((task) => !task.qualityReworkProposalId).map((task) => task.id),
              rework_task_ids: selectedReworkTasks.map((task) => task.id),
              rework_treatment: selectedReworkTasks.length ? settlement.reworkTreatment.trim() : null,
            },
          }),
        })
        if (response.execution_status !== 'awaiting_approval' || !response.proposal) {
          const clarification = response.clarification_questions?.join(' ')
          throw new Error(clarification || response.validation_issues?.join(' ') || response.message || 'The proposal was not confirmed.')
        }
        setSettlement((current) => ({ ...current, taskIds: [], amount: '', basis: '', reworkTreatment: '' }))
        setSuccess('Settlement proposal saved for leader review. Approval is not proof of transfer.')
      })
    } catch (requestError) {
      setError(requestError.message)
    }
  }

  async function decideProposal(proposal, decision) {
    const message = decision === 'approve'
      ? 'Approve this leader-entered proposal? Approval is not a payment.'
      : 'Reject this settlement proposal?'
    if (!window.confirm(message)) return
    await performAction(`decision-${proposal.id}`, async () => {
      const response = await apiRequest(`/v1/agents/payment_settlement/proposals/${encodeURIComponent(proposal.id)}/${decision}`, {
        method: 'POST',
        body: JSON.stringify({}),
      })
      const expectedState = decision === 'approve' ? 'approved' : 'rejected'
      if (response.execution_status !== expectedState || response.proposal?.state !== expectedState) {
        throw new Error('The saved proposal status did not confirm the requested decision.')
      }
      setSuccess(decision === 'approve' ? 'Approval recorded; no transfer was made.' : 'Proposal rejection recorded.')
    })
  }

  async function recordSettlementPayment(proposal) {
    const draft = paymentDraft
    try {
      const amountMinor = amountToMinor(draft.amount, 'Settlement payment')
      if (draft.method !== 'cash' && !draft.reference.trim()) throw new Error('Enter a transaction reference for non-cash payments.')
      if (!draft.evidence.trim()) throw new Error('Describe the actual payment evidence.')
      if (!window.confirm('Record this actual member payment with the supplied evidence?')) return
      await performAction(`payment-${proposal.id}`, async () => {
        const id = traceFor(`payment-${proposal.id}`)
        const response = await apiRequest(`/v1/agents/payment_settlement/proposals/${encodeURIComponent(proposal.id)}/payments`, {
          method: 'POST',
          body: JSON.stringify({
            trace_id: id,
            amount_minor: amountMinor,
            paid_at: draft.paidAt,
            payment_method: draft.method,
            transaction_reference: draft.reference.trim() || null,
            evidence_description: draft.evidence.trim(),
          }),
        })
        if (!['payment_recorded', 'partially_settled', 'settled'].includes(response.execution_status)) {
          throw new Error(response.message || 'The actual payment was not confirmed.')
        }
        setPaymentDraft({ proposalId: '', amount: '', paidAt: dateToday(), method: 'cash', reference: '', evidence: '' })
        setSuccess('Actual member payment recorded separately from approval.')
      })
    } catch (requestError) {
      setError(requestError.message)
    }
  }

  if (loading) return <p className="panel-message" aria-live="polite">Loading saved payment and work records…</p>

  return (
    <div className="management-page payment-page">
      <div className="orders-page-heading">
        <div>
          <h2>Payment &amp; Settlement</h2>
          <p className="shg-location">Record actual customer receipts and leader-entered member settlements. Nothing is transferred automatically.</p>
        </div>
        <button type="button" className="secondary-button" disabled={Boolean(busy)} onClick={() => {
          setLoading(true)
          setError('')
          refresh().catch((requestError) => setError(requestError.message)).finally(() => setLoading(false))
        }}><RefreshCw size={15} />Refresh records</button>
      </div>
      {error && <p className="form-error allocation-alert" role="alert">{error}</p>}
      {success && <p className="form-success order-notice" role="status">{success}</p>}

      <section className="payment-section">
        <div className="panel payment-panel">
          <div className="panel-header"><div><h2 className="panel-title"><CreditCard size={16} />Customer payments</h2><p className="panel-subtitle">Invoice totals and references come from your actual contract records.</p></div></div>
          <form className="payment-form" onSubmit={createInvoice}>
            <label className="form-field"><span>Accepted order</span><select required value={invoice.orderId} onChange={(event) => { clearTrace('invoice'); setInvoice({ ...invoice, orderId: event.target.value }) }}>
              <option value="">Select an order</option>
              {acceptedOrders.map((order) => <option key={order.id} value={order.id}>{order.orderNumber} · {order.product}</option>)}
            </select></label>
            <label className="form-field"><span>Invoice / contract reference</span><input required maxLength={120} value={invoice.reference} onChange={(event) => { clearTrace('invoice'); setInvoice({ ...invoice, reference: event.target.value }) }} /></label>
            <label className="form-field"><span>Actual invoice amount (₹)</span><input required inputMode="decimal" value={invoice.amount} onChange={(event) => { clearTrace('invoice'); setInvoice({ ...invoice, amount: event.target.value }) }} /></label>
            <button type="submit" className="primary-button" disabled={Boolean(busy) || !acceptedOrders.length}>{busy === 'invoice' ? <LoaderCircle size={15} className="allocation-spinner" /> : <Wallet size={15} />}Record receivable</button>
          </form>
          <form className="payment-form payment-receipt-form" onSubmit={recordReceipt}>
            <h3>Record an actual customer receipt</h3>
            <label className="form-field"><span>Open invoice</span><select required value={receipt.receivableId} onChange={(event) => { clearTrace('receipt'); setReceipt({ ...receipt, receivableId: event.target.value }) }}>
              <option value="">Select an unpaid invoice</option>
              {receivables.filter((item) => ['pending', 'partially_paid'].includes(item.state)).map((item) => (
                <option key={item.id} value={item.id}>{item.orderNumber} · {item.invoiceReference} · outstanding {formatRupees(item.outstandingMinor)}</option>
              ))}
            </select></label>
            <label className="form-field"><span>Amount received (₹)</span><input required inputMode="decimal" value={receipt.amount} onChange={(event) => { clearTrace('receipt'); setReceipt({ ...receipt, amount: event.target.value }) }} /></label>
            <label className="form-field"><span>Date received</span><input type="date" required max={dateToday()} value={receipt.paidAt} onChange={(event) => { clearTrace('receipt'); setReceipt({ ...receipt, paidAt: event.target.value }) }} /></label>
            <label className="form-field"><span>Method</span><select value={receipt.method} onChange={(event) => { clearTrace('receipt'); setReceipt({ ...receipt, method: event.target.value }) }}>{paymentMethods.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
            <label className="form-field"><span>Transaction reference {receipt.method !== 'cash' && '(required)'}</span><input required={receipt.method !== 'cash'} maxLength={160} value={receipt.reference} onChange={(event) => { clearTrace('receipt'); setReceipt({ ...receipt, reference: event.target.value }) }} /></label>
            <label className="form-field"><span>Evidence note <small>(optional)</small></span><input maxLength={500} value={receipt.evidence} onChange={(event) => { clearTrace('receipt'); setReceipt({ ...receipt, evidence: event.target.value }) }} /></label>
            <button type="submit" className="primary-button" disabled={Boolean(busy) || !receivables.some((item) => item.id === receipt.receivableId && ['pending', 'partially_paid'].includes(item.state))}>{busy === 'receipt' ? <LoaderCircle size={15} className="allocation-spinner" /> : <CheckCircle2 size={15} />}Record received amount</button>
          </form>
        </div>
        <div className="panel payment-panel">
          <div className="panel-header"><div><h2 className="panel-title">Customer receivable history</h2><p className="panel-subtitle">Outstanding balance is calculated from recorded receipts only.</p></div></div>
          {receivables.length === 0 ? <div className="empty-panel-state"><p>No customer receivables recorded.</p><span>Record an invoice using an actual contract amount.</span></div> : (
            <div className="payment-record-list">{receivables.map((item) => (
              <article className="payment-record" key={item.id}>
                <div className="payment-record-heading"><div><strong>{item.orderNumber} · {item.product}</strong><span>{item.invoiceReference}</span></div><Status value={item.state} /></div>
                <div className="payment-amount-grid">
                  <div><span>Invoice</span><strong>{formatRupees(item.amountDueMinor)}</strong></div>
                  <div><span>Received</span><strong>{formatRupees(item.amountReceivedMinor)}</strong></div>
                  <div><span>Outstanding</span><strong>{formatRupees(item.outstandingMinor)}</strong></div>
                </div>
                <PaymentHistory entries={item.receipts} />
              </article>
            ))}</div>
          )}
        </div>
      </section>

      <section className="payment-section">
        <div className="panel payment-panel">
          <div className="panel-header"><div><h2 className="panel-title"><Wallet size={16} />Prepare member settlement</h2><p className="panel-subtitle">Enter the amount and its basis; completed work and approved quality records are evidence, not a wage formula.</p></div></div>
          <form className="payment-form" onSubmit={createSettlement}>
            <label className="form-field"><span>Member</span><select required value={settlement.memberId} onChange={(event) => { clearTrace('proposal'); setSettlement({ memberId: event.target.value, taskIds: [], amount: settlement.amount, basis: settlement.basis, reworkTreatment: settlement.reworkTreatment }) }}>
              <option value="">Select a member</option>
              {members.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
            </select></label>
            <fieldset className="payment-task-picker">
              <legend>Completed work eligible as evidence</legend>
              {!memberTasks.length ? <p className="payment-muted">No completed work is available for this member.</p> : memberTasks.map((task) => (
                <label key={task.id}>
                  <input type="checkbox" checked={settlement.taskIds.includes(task.id)} onChange={(event) => {
                    clearTrace('proposal')
                    setSettlement((current) => ({
                      ...current,
                      taskIds: event.target.checked ? [...current.taskIds, task.id] : current.taskIds.filter((id) => id !== task.id),
                    }))
                  }} />
                  <span>{orders.find((order) => order.id === task.orderId)?.orderNumber ?? 'Order unavailable'} · {task.title} · {task.quantity} units · {task.qualityReworkProposalId ? 'corrective rework' : 'regular work'}</span>
                </label>
              ))}
            </fieldset>
            <label className="form-field"><span>Leader-entered proposed amount (₹)</span><input required inputMode="decimal" value={settlement.amount} onChange={(event) => { clearTrace('proposal'); setSettlement({ ...settlement, amount: event.target.value }) }} /></label>
            <label className="form-field"><span>Supporting basis <small>(required)</small></span><textarea required maxLength={1000} value={settlement.basis} onChange={(event) => { clearTrace('proposal'); setSettlement({ ...settlement, basis: event.target.value }) }} /></label>
            {selectedReworkTasks.length > 0 && <label className="form-field"><span>Agreed treatment for rework <small>(required; Sakhi will not decide whether rework is payable)</small></span><textarea required maxLength={500} value={settlement.reworkTreatment} onChange={(event) => { clearTrace('proposal'); setSettlement({ ...settlement, reworkTreatment: event.target.value }) }} /></label>}
            <button type="submit" className="primary-button" disabled={Boolean(busy) || !memberTasks.length}>{busy === 'proposal' ? <LoaderCircle size={15} className="allocation-spinner" /> : <CheckCircle2 size={15} />}Prepare proposal for review</button>
          </form>
        </div>
        <div className="panel payment-panel">
          <div className="panel-header"><div><h2 className="panel-title">Member settlements</h2><p className="panel-subtitle">Proposed, approved and actually paid amounts remain distinct.</p></div></div>
          {proposals.length === 0 ? <div className="empty-panel-state"><p>No settlement proposals recorded.</p><span>Only leader-entered proposals with verified completed work are shown.</span></div> : (
            <div className="payment-record-list">{proposals.map((proposal) => (
              <article className="payment-record" key={proposal.id}>
                <div className="payment-record-heading"><div><strong>{proposal.member?.name ?? 'Member unavailable'}</strong><span>{proposal.basisDescription}</span></div><Status value={proposal.state} /></div>
                <div className="payment-amount-grid">
                  <div><span>Proposed</span><strong>{formatRupees(proposal.proposedAmountMinor)}</strong></div>
                  <div><span>Approved</span><strong>{proposal.approvedAmountMinor === null ? '—' : formatRupees(proposal.approvedAmountMinor)}</strong></div>
                  <div><span>Actually paid</span><strong>{formatRupees(proposal.settledAmountMinor)}</strong></div>
                  <div><span>Approved balance</span><strong>{proposal.remainingApprovedMinor === null ? '—' : formatRupees(proposal.remainingApprovedMinor)}</strong></div>
                </div>
                <p className="payment-muted">{proposal.workEvidence.map((item) => `${item.title}${item.isRework ? ' (rework)' : ''} · ${item.quantity}`).join(' | ')}</p>
                {proposal.qualityEvidence.map((item) => <p className="payment-muted" key={item.inspectionId}>Approved inspection {item.inspectionReference}: {item.acceptedQuantity} accepted, {item.rejectedQuantity} rejected</p>)}
                <PaymentHistory entries={proposal.payments} />
                {proposal.state === 'pending' && <div className="payment-actions">
                  <button type="button" className="secondary-button" disabled={Boolean(busy)} onClick={() => decideProposal(proposal, 'reject')}><XCircle size={15} />Reject</button>
                  <button type="button" className="primary-button" disabled={Boolean(busy)} onClick={() => decideProposal(proposal, 'approve')}><CheckCircle2 size={15} />Approve (no transfer)</button>
                </div>}
                {['approved', 'partially_settled'].includes(proposal.state) && proposal.remainingApprovedMinor > 0 && (
                  <form className="payment-form payment-record-form" onSubmit={(event) => { event.preventDefault(); recordSettlementPayment(proposal) }}>
                    <h3>Record actual payment</h3>
                    <label className="form-field"><span>Amount (₹)</span><input required inputMode="decimal" value={paymentDraft.proposalId === proposal.id ? paymentDraft.amount : ''} onChange={(event) => { clearTrace(`payment-${proposal.id}`); setPaymentDraft({ ...paymentDraft, proposalId: proposal.id, amount: event.target.value }) }} /></label>
                    <label className="form-field"><span>Date paid</span><input type="date" required max={dateToday()} value={paymentDraft.proposalId === proposal.id ? paymentDraft.paidAt : dateToday()} onChange={(event) => { clearTrace(`payment-${proposal.id}`); setPaymentDraft({ ...paymentDraft, proposalId: proposal.id, paidAt: event.target.value }) }} /></label>
                    <label className="form-field"><span>Method</span><select value={paymentDraft.proposalId === proposal.id ? paymentDraft.method : 'cash'} onChange={(event) => { clearTrace(`payment-${proposal.id}`); setPaymentDraft({ ...paymentDraft, proposalId: proposal.id, method: event.target.value }) }}>{paymentMethods.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
                    <label className="form-field"><span>Transaction reference {paymentDraft.proposalId === proposal.id && paymentDraft.method !== 'cash' && '(required)'}</span><input required={paymentDraft.proposalId === proposal.id && paymentDraft.method !== 'cash'} maxLength={160} value={paymentDraft.proposalId === proposal.id ? paymentDraft.reference : ''} onChange={(event) => { clearTrace(`payment-${proposal.id}`); setPaymentDraft({ ...paymentDraft, proposalId: proposal.id, reference: event.target.value }) }} /></label>
                    <label className="form-field"><span>Payment evidence description</span><input required maxLength={500} value={paymentDraft.proposalId === proposal.id ? paymentDraft.evidence : ''} onChange={(event) => { clearTrace(`payment-${proposal.id}`); setPaymentDraft({ ...paymentDraft, proposalId: proposal.id, evidence: event.target.value }) }} /></label>
                    <button type="submit" className="primary-button" disabled={Boolean(busy)}>{busy === `payment-${proposal.id}` ? <LoaderCircle size={15} className="allocation-spinner" /> : <Wallet size={15} />}Record actual settlement</button>
                  </form>
                )}
              </article>
            ))}</div>
          )}
        </div>
      </section>
    </div>
  )
}
