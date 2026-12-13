import { useEffect, useState } from 'react'
import { ClipboardList, LogOut, Wallet } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { apiRequest } from '../auth/api.js'
import { useAuth } from '../auth/useAuth.js'

function formatAmount(amountMinor, currency) {
  return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(amountMinor / 100)
}

function MemberTask({ task, onUpdate }) {
  const [progress, setProgress] = useState(task.progress)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const editable = task.status === 'assigned' || task.status === 'in_progress'

  async function saveProgress() {
    setSaving(true)
    setError('')
    try {
      const { task: updated } = await apiRequest(`/work-tasks/${encodeURIComponent(task.id)}/progress`, {
        method: 'PATCH',
        body: JSON.stringify({ progress: Number(progress) }),
      })
      onUpdate(updated)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <article className="member-work-card">
      <div className="member-work-heading">
        <span className="member-work-icon"><ClipboardList size={17} /></span>
        <div>
          <h3>{task.title}</h3>
          <p>{task.stage || 'Assigned work'} · {task.status.replaceAll('_', ' ')}</p>
          {task.qualityReworkProposalId && <small className="member-corrective-work">Corrective work</small>}
        </div>
      </div>
      {editable ? (
        <label className="member-progress-control">
          <span>Progress: {progress}%</span>
          <input type="range" min={task.progress} max="100" step="5" value={progress} onChange={(event) => setProgress(event.target.value)} aria-label={`Update progress for ${task.title}`} />
        </label>
      ) : (
        <div className="progress-meta"><span>Progress</span><strong>{task.progress}%</strong></div>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      {editable && (
        <button type="button" className="secondary-button" onClick={saveProgress} disabled={saving || Number(progress) === task.progress}>
          {saving ? 'Saving...' : 'Save progress'}
        </button>
      )}
    </article>
  )
}

export default function MemberDashboard() {
  const { user, logout } = useAuth()
  const navigate = useNavigate()
  const [summary, setSummary] = useState(null)
  const [settlements, setSettlements] = useState(null)
  const [settlementError, setSettlementError] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [logoutError, setLogoutError] = useState('')

  useEffect(() => {
    let active = true
    apiRequest('/dashboard/summary')
      .then((data) => {
        if (active) setSummary(data)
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

  useEffect(() => {
    let active = true
    apiRequest('/member-settlements/me')
      .then((data) => { if (active) setSettlements(data) })
      .catch((requestError) => { if (active) setSettlementError(requestError.message) })
    return () => { active = false }
  }, [])

  async function handleLogout() {
    setLogoutError('')
    try {
      await logout()
      navigate('/login', { replace: true })
    } catch (requestError) {
      setLogoutError(requestError.message)
    }
  }

  function updateTask(updatedTask) {
    setSummary((current) => ({
      ...current,
      tasks: current.tasks.map((task) => task.id === updatedTask.id ? { ...task, ...updatedTask } : task),
    }))
  }

  return (
    <main className="member-workspace">
      <header className="member-topbar">
        <div className="auth-brand"><span className="auth-mark"><ClipboardList size={20} /></span><span>SHG SAKHI AI</span></div>
        <div className="member-user">
          <span>{user.name}</span>
          <small>SHG Member</small>
          <button type="button" className="icon-button" aria-label="Sign out" title="Sign out" onClick={handleLogout}><LogOut size={18} /></button>
        </div>
      </header>
      <div className="member-dashboard-content">
        <div className="dashboard-intro"><div><p className="eyebrow">MEMBER WORKSPACE</p><h2>Welcome, {user.name}</h2><p className="shg-location">Your assigned work and payment records.</p></div></div>
        {logoutError && <p className="inline-error" role="alert">{logoutError}</p>}
        {loading ? <p className="panel-message">Loading your records…</p> : error ? (
          <p className="dashboard-error" role="alert">{error}</p>
        ) : (
          <>
            <section className="member-dashboard-grid">
              <section className="panel member-section">
                <div className="panel-header"><div><h2 className="panel-title">My assigned work</h2><p className="panel-subtitle">Only tasks assigned to your account</p></div></div>
                {summary.tasks.length === 0 ? (
                  <div className="empty-panel-state"><p>No work has been assigned to you yet.</p><span>Your leader will see task updates when work is assigned.</span></div>
                ) : <div className="member-task-list">{summary.tasks.map((task) => <MemberTask key={task.id} task={task} onUpdate={updateTask} />)}</div>}
              </section>
              <section className="panel member-section">
                <div className="panel-header"><div><h2 className="panel-title"><Wallet size={16} /> My payments</h2><p className="panel-subtitle">Payment records for your account</p></div></div>
                {summary.payments.length === 0 ? (
                  <div className="empty-panel-state"><p>No payment records available.</p></div>
                ) : (
                  <div className="payment-list">
                    {summary.payments.map((payment) => (
                      <article className="payment-row" key={payment.id}>
                        <div><strong>{formatAmount(payment.amountMinor, payment.currency)}</strong><span>{new Date(payment.createdAt).toLocaleDateString()}</span></div>
                        <span className={`status-pill ${payment.status === 'paid' ? 'ready' : 'pending'}`}>{payment.status}</span>
                      </article>
                    ))}
                  </div>
                )}
              </section>
              <section className="panel member-section">
                <div className="panel-header"><div><h2 className="panel-title"><Wallet size={16} /> My settlements</h2><p className="panel-subtitle">Only proposals and actual payments associated with your account</p></div></div>
                {settlementError ? <p className="form-error" role="alert">{settlementError}</p> : !settlements ? (
                  <p className="panel-message">Loading your settlement history…</p>
                ) : (
                  <>
                    <div className="member-settlement-totals">
                      <div><span>Proposed, awaiting approval</span><strong>{formatAmount(settlements.summary.awaitingApprovalMinor, settlements.currency)}</strong></div>
                      <div><span>Approved</span><strong>{formatAmount(settlements.summary.approvedAmountMinor, settlements.currency)}</strong></div>
                      <div><span>Actually paid</span><strong>{formatAmount(settlements.summary.settledAmountMinor, settlements.currency)}</strong></div>
                      <div><span>Approved balance</span><strong>{formatAmount(settlements.summary.pendingAmountMinor, settlements.currency)}</strong></div>
                    </div>
                    {settlements.proposals.length === 0 ? <div className="empty-panel-state"><p>No settlement records available.</p></div> : (
                      <div className="payment-list">
                        {settlements.proposals.map((proposal) => (
                          <article className="member-settlement-row" key={proposal.id}>
                            <div className="member-work-heading">
                              <div><strong>{formatAmount(proposal.proposedAmountMinor, proposal.currency)} proposed</strong><span>{proposal.basisDescription}</span></div>
                              <span className={`status-pill status-${proposal.state}`}>{proposal.state.replaceAll('_', ' ')}</span>
                            </div>
                            <p>{proposal.workEvidence.map((item) => `${item.title}${item.isRework ? ' (rework)' : ''}`).join(' · ')}</p>
                            {proposal.payments.map((payment) => (
                              <div className="payment-row" key={payment.traceId}>
                                <div><strong>{formatAmount(payment.amountMinor, proposal.currency)}</strong><span>{new Date(payment.paidAt).toLocaleDateString()} · actual payment</span></div>
                                <span>{payment.transactionReference || payment.evidenceDescription}</span>
                              </div>
                            ))}
                          </article>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </section>
            </section>
          </>
        )}
      </div>
    </main>
  )
}
