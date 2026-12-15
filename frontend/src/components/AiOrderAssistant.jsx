import { useState } from 'react'
import { Bot, CheckCircle2, LoaderCircle, RefreshCw, Sparkles } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { apiRequest } from '../auth/api.js'

const proposalIdPattern = /^[0-9a-f]{24}$/i

function isConfirmedOrder(response) {
  return response?.execution_status === 'approved_and_persisted'
    && response.order_created === true
    && response.order
    && /^[0-9a-f]{24}$/i.test(response.order.id ?? '')
    && typeof response.order.orderNumber === 'string'
}

export default function AiOrderAssistant() {
  const navigate = useNavigate()
  const [requirements, setRequirements] = useState('')
  const [response, setResponse] = useState(null)
  const [error, setError] = useState('')
  const [generating, setGenerating] = useState(false)
  const [approving, setApproving] = useState(false)
  const [checking, setChecking] = useState(false)
  const [approvalAttempted, setApprovalAttempted] = useState(false)

  function finishIfConfirmed(result) {
    if (!isConfirmedOrder(result)) return false
    navigate(`/dashboard/orders/${result.order.id}`, {
      replace: true,
      state: { notice: `AI-assisted order ${result.order.orderNumber} was confirmed by the backend.` },
    })
    return true
  }

  async function prepareProposal(event) {
    event.preventDefault()
    setGenerating(true)
    setError('')
    setResponse(null)
    setApprovalAttempted(false)
    try {
      const result = await apiRequest('/v1/agents/order_management/run', {
        method: 'POST',
        body: JSON.stringify({
          agent: 'order_management',
          payload: { customer_requirements: requirements.trim() },
        }),
      })
      setResponse(result)
    } catch (requestError) {
      if (requestError.payload?.execution_status) setResponse(requestError.payload)
      else setError(requestError.message)
    } finally {
      setGenerating(false)
    }
  }

  async function approveProposal() {
    if (!proposalIdPattern.test(response?.proposal_id ?? '')) {
      setError('The proposal identifier is unavailable. Prepare a new proposal.')
      return
    }
    setApproving(true)
    setApprovalAttempted(true)
    setError('')
    try {
      const result = await apiRequest(`/v1/agents/order_management/proposals/${response.proposal_id}/approve`, {
        method: 'POST',
      })
      if (!finishIfConfirmed(result)) {
        setResponse(result)
        setError('The service did not confirm order creation. Check the proposal status before taking further action.')
      }
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setApproving(false)
    }
  }

  async function checkProposalStatus() {
    if (!proposalIdPattern.test(response?.proposal_id ?? '')) return
    setChecking(true)
    setError('')
    try {
      const result = await apiRequest(`/v1/agents/order_management/proposals/${response.proposal_id}`)
      if (!finishIfConfirmed(result)) {
        setResponse(result)
        if (result.execution_status === 'awaiting_approval') setApprovalAttempted(false)
      }
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setChecking(false)
    }
  }

  const proposal = response?.proposal
  const awaitingApproval = response?.execution_status === 'awaiting_approval'
  const needsClarification = response?.execution_status === 'clarification_required'

  return (
    <section className="panel ai-order-panel" aria-labelledby="ai-order-heading">
      <div className="panel-header">
        <div>
          <h2 className="panel-title" id="ai-order-heading"><Sparkles size={16} aria-hidden="true" />Draft with AI</h2>
          <p className="panel-subtitle">Review extracted details. An order is never created without your explicit approval.</p>
        </div>
        <span className="ai-disclosure"><Bot size={14} />AI service</span>
      </div>
      <form className="ai-order-form" onSubmit={prepareProposal}>
        <label className="form-field" htmlFor="order-requirements">
          <span>Customer order requirements</span>
          <textarea
            id="order-requirements"
            required
            minLength={1}
            maxLength={2000}
            value={requirements}
            onChange={(event) => setRequirements(event.target.value)}
            placeholder="Describe the product, total quantity, and required delivery date in your own words."
          />
          <small>
            Only details stated in your description can be proposed. Avoid personal or financial details; this text is sent to the configured AI service.
          </small>
        </label>
        <button type="submit" className="secondary-button" disabled={generating || approving}>
          {generating ? <LoaderCircle size={15} className="orders-spinner" /> : <Sparkles size={15} />}
          {generating ? 'Preparing proposal…' : 'Prepare proposal'}
        </button>
      </form>

      {error && <p className="form-error ai-order-error" role="alert">{error}</p>}

      {needsClarification && (
        <div className="ai-result" role="status">
          <strong>More information is needed</strong>
          {response.missing_information?.length > 0 && (
            <p>Missing: {response.missing_information.join(', ')}.</p>
          )}
          {response.ambiguities?.length > 0 && (
            <p>Unclear: {response.ambiguities.join(' ')}</p>
          )}
          {response.clarification_questions?.length > 0 && (
            <ul>{response.clarification_questions.map((question) => <li key={question}>{question}</li>)}</ul>
          )}
          <p>No order or proposal was created. Add the requested information and prepare again.</p>
        </div>
      )}

      {response?.execution_status === 'invalid_request' && (
        <div className="ai-result ai-result-error" role="alert">
          <strong>The request could not be used to prepare a proposal.</strong>
          {response.validation_issues?.map((issue) => <p key={issue}>{issue}</p>)}
        </div>
      )}

      {proposal && (
        <div className="ai-result">
          <div className="ai-result-heading">
            <strong>{awaitingApproval ? 'Review this proposed order' : 'Proposal status'}</strong>
            <span className={`status-pill status-${awaitingApproval ? 'received' : response.execution_status}`}>
              {response.execution_status.replaceAll('_', ' ')}
            </span>
          </div>
          <dl className="proposal-details">
            {proposal.orderNumber !== response.generated_order_id && (
              <div><dt>Customer order number</dt><dd>{proposal.orderNumber}</dd></div>
            )}
            <div><dt>Generated order ID</dt><dd>{response.generated_order_id}</dd></div>
            <div><dt>Product</dt><dd>{proposal.product}</dd></div>
            <div><dt>Quantity</dt><dd>{proposal.quantity.toLocaleString()}</dd></div>
            <div><dt>Deadline</dt><dd>{proposal.deadline ? new Date(`${proposal.deadline}T00:00:00`).toLocaleDateString() : 'Not specified'}</dd></div>
          </dl>
          {awaitingApproval && <p className="ai-no-order-note">This is a proposal only. No order has been created.</p>}
          {awaitingApproval && !approvalAttempted && (
            <button type="button" className="primary-button" onClick={approveProposal} disabled={approving}>
              {approving ? <LoaderCircle size={15} className="orders-spinner" /> : <CheckCircle2 size={15} />}
              {approving ? 'Confirming approval…' : 'Approve and create order'}
            </button>
          )}
          {approvalAttempted && response.execution_status !== 'approved_and_persisted' && (
            <button type="button" className="secondary-button" onClick={checkProposalStatus} disabled={checking || approving}>
              {checking ? <LoaderCircle size={15} className="orders-spinner" /> : <RefreshCw size={15} />}
              {checking ? 'Checking status…' : 'Check approval status'}
            </button>
          )}
          {response.execution_status === 'approval_in_progress' && (
            <p className="ai-no-order-note">Approval is still being processed. Check status again before retrying.</p>
          )}
          {response.execution_status === 'proposal_expired' && (
            <p className="ai-no-order-note">This proposal expired and cannot be approved. Prepare a new proposal.</p>
          )}
        </div>
      )}
    </section>
  )
}
