import { useEffect, useState } from 'react'
import { Copy, UserPlus, UsersRound } from 'lucide-react'
import { apiRequest } from '../auth/api.js'

export default function MembersPage() {
  const [members, setMembers] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [inviteError, setInviteError] = useState('')
  const [generating, setGenerating] = useState(false)
  const [invite, setInvite] = useState(null)
  const [usageLimit, setUsageLimit] = useState('1')
  const [expiresInDays, setExpiresInDays] = useState('7')
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    let active = true
    apiRequest('/shgs/me/members')
      .then(({ members: currentMembers }) => {
        if (active) setMembers(currentMembers)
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

  async function generateInvite(event) {
    event.preventDefault()
    setGenerating(true)
    setInviteError('')
    setInvite(null)
    setCopied(false)
    try {
      const { inviteCode } = await apiRequest('/shgs/invite-codes', {
        method: 'POST',
        body: JSON.stringify({ usageLimit: Number(usageLimit), expiresInDays: Number(expiresInDays) }),
      })
      setInvite(inviteCode)
    } catch (requestError) {
      setInviteError(requestError.message)
    } finally {
      setGenerating(false)
    }
  }

  async function copyInviteCode() {
    try {
      await navigator.clipboard.writeText(invite.code)
      setCopied(true)
    } catch {
      setInviteError('Clipboard access is unavailable. Select and copy the invitation code.')
    }
  }

  return (
    <div className="management-page">
      <div className="dashboard-intro">
        <div>
          <h2>SHG members</h2>
          <p className="shg-location">Members are scoped to your SHG workspace.</p>
        </div>
        <span className="live-data-badge"><UsersRound size={14} />{members.length} active {members.length === 1 ? 'member' : 'members'}</span>
      </div>

      <section className="panel member-management-panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">Invite a member</h2>
            <p className="panel-subtitle">Invitation codes join members to this SHG only.</p>
          </div>
        </div>
        <form className="invite-form" onSubmit={generateInvite}>
          <label className="form-field">
            <span>Usage limit</span>
            <input type="number" min="1" max="100" required value={usageLimit} onChange={(event) => setUsageLimit(event.target.value)} />
          </label>
          <label className="form-field">
            <span>Expires in (days)</span>
            <input type="number" min="1" max="30" required value={expiresInDays} onChange={(event) => setExpiresInDays(event.target.value)} />
          </label>
          <button type="submit" className="primary-button" disabled={generating}>
            <UserPlus size={16} />{generating ? 'Generating...' : 'Generate invitation code'}
          </button>
        </form>
        {inviteError && <p className="inline-error" role="alert">{inviteError}</p>}
        {invite && (
          <div className="invite-result" role="status">
            <div>
              <strong>Share this code securely</strong>
              <p>This code is shown only once and expires {new Date(invite.expiresAt).toLocaleString()}.</p>
            </div>
            <div className="invite-code-row">
              <code>{invite.code}</code>
              <button type="button" className="secondary-button" onClick={copyInviteCode}><Copy size={15} />{copied ? 'Copied' : 'Copy'}</button>
            </div>
          </div>
        )}
      </section>

      <section className="panel members-list-panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">Registered members</h2>
            <p className="panel-subtitle">Active accounts in this SHG</p>
          </div>
        </div>
        {loading ? <p className="panel-message">Loading member records…</p> : error ? (
          <p className="panel-message inline-error" role="alert">{error}</p>
        ) : members.length === 0 ? (
          <div className="empty-panel-state">
            <p>You haven&apos;t invited any members yet.</p>
            <span>Generate an invitation code above to invite your first SHG member.</span>
          </div>
        ) : (
          <div className="member-directory">
            {members.map((member) => (
              <article className="directory-member" key={member.id}>
                <span className="member-avatar" aria-hidden="true">
                  {member.name.split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase()}
                </span>
                <div>
                  <strong>{member.name}</strong>
                  <span>{member.email}{member.phone ? ` · ${member.phone}` : ''}</span>
                </div>
                <small>Joined {new Date(member.joinedAt).toLocaleDateString()}</small>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
