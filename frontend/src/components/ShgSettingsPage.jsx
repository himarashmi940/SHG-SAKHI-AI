import { useEffect, useState } from 'react'
import { apiRequest } from '../auth/api.js'

export default function ShgSettingsPage() {
  const [fields, setFields] = useState(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  useEffect(() => {
    let active = true
    apiRequest('/shgs/me')
      .then(({ shg }) => {
        if (active) setFields(shg)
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

  function updateField(event) {
    setFields((current) => ({ ...current, [event.target.name]: event.target.value }))
  }

  async function saveProfile(event) {
    event.preventDefault()
    setSaving(true)
    setError('')
    setSuccess('')
    try {
      const { shg } = await apiRequest('/shgs/me', {
        method: 'PUT',
        body: JSON.stringify({
          name: fields.name,
          registrationNumber: fields.registrationNumber,
          location: fields.location,
          description: fields.description,
        }),
      })
      setFields(shg)
      setSuccess('SHG profile updated.')
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setSaving(false)
    }
  }

  if (loading) return <p className="panel-message">Loading SHG profile…</p>
  if (error && !fields) return <p className="inline-error" role="alert">{error}</p>

  return (
    <div className="management-page">
      <div className="dashboard-intro"><h2>SHG profile</h2></div>
      <section className="panel settings-panel">
        <form className="settings-form" onSubmit={saveProfile}>
          <label className="form-field">
            <span>SHG name</span>
            <input name="name" required maxLength={160} value={fields.name} onChange={updateField} />
          </label>
          <label className="form-field">
            <span>Location</span>
            <input name="location" required maxLength={200} value={fields.location} onChange={updateField} />
          </label>
          <label className="form-field">
            <span>Registration number</span>
            <input name="registrationNumber" maxLength={100} value={fields.registrationNumber} onChange={updateField} />
          </label>
          <label className="form-field">
            <span>Description</span>
            <textarea name="description" rows="4" maxLength={1000} value={fields.description} onChange={updateField} />
          </label>
          {error && <p className="form-error" role="alert">{error}</p>}
          {success && <p className="form-success" role="status">{success}</p>}
          <button type="submit" className="primary-button settings-save" disabled={saving}>{saving ? 'Saving...' : 'Save SHG profile'}</button>
        </form>
      </section>
    </div>
  )
}
