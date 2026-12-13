import { useState } from 'react'
import { ArrowLeft, Boxes, LogIn, UsersRound } from 'lucide-react'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import { apiRequest } from '../auth/api.js'
import { useAuth } from '../auth/useAuth.js'

function AuthFrame({ children, eyebrow, title, description, backLink }) {
  return (
    <main className="auth-page">
      <section className="auth-card">
        <Link to="/login" className="auth-brand" aria-label="SHG SAKHI AI sign in">
          <span className="auth-mark"><Boxes size={21} /></span>
          <span>SHG SAKHI AI</span>
        </Link>
        <div className="auth-heading">
          {backLink && <Link className="auth-back" to={backLink}><ArrowLeft size={15} />Back</Link>}
          <p className="eyebrow">{eyebrow}</p>
          <h1>{title}</h1>
          <p>{description}</p>
        </div>
        {children}
      </section>
      <p className="auth-footnote">Private workspace for self-help groups</p>
    </main>
  )
}

function AuthError({ message }) {
  if (!message) return null
  return <p className="form-error" role="alert">{message}</p>
}

function roleHome(role) {
  return role === 'member' ? '/member' : '/dashboard'
}

export function LoginPage() {
  const navigate = useNavigate()
  const { acceptSession } = useAuth()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  async function handleSubmit(event) {
    event.preventDefault()
    setError('')
    setLoading(true)
    try {
      const { user } = await apiRequest('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      })
      acceptSession(user)
      navigate(roleHome(user.role), { replace: true })
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setLoading(false)
    }
  }

  return (
    <AuthFrame
      eyebrow="Welcome back"
      title="Sign in to your workspace"
      description="Access your SHG's work and keep things moving."
    >
      <form className="auth-form" onSubmit={handleSubmit}>
        <label className="form-field">
          <span>Email address</span>
          <input type="email" autoComplete="email" required maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} />
        </label>
        <label className="form-field">
          <span>Password</span>
          <input type="password" autoComplete="current-password" required maxLength={128} value={password} onChange={(event) => setPassword(event.target.value)} />
        </label>
        <AuthError message={error} />
        <button type="submit" className="primary-button" disabled={loading}>
          <LogIn size={17} />{loading ? 'Signing in...' : 'Sign in'}
        </button>
      </form>
      <p className="auth-switch">New to SAKHI? <Link to="/register">Create an account</Link></p>
    </AuthFrame>
  )
}

export function RegisterChoicePage() {
  return (
    <AuthFrame
      eyebrow="Get started"
      title="Choose how to join"
      description="Create an SHG workspace or join your group with an invitation code."
      backLink="/login"
    >
      <div className="role-choice-list">
        <Link to="/register/leader" className="role-choice">
          <span className="role-choice-icon"><Boxes size={20} /></span>
          <span><strong>Create an SHG</strong><small>Register as the SHG leader</small></span>
          <ArrowLeft className="role-choice-arrow" size={16} />
        </Link>
        <Link to="/register/member" className="role-choice">
          <span className="role-choice-icon"><UsersRound size={20} /></span>
          <span><strong>Join an SHG</strong><small>Register with an invitation code</small></span>
          <ArrowLeft className="role-choice-arrow" size={16} />
        </Link>
      </div>
      <p className="auth-switch">Already registered? <Link to="/login">Sign in</Link></p>
    </AuthFrame>
  )
}

export function RegisterPage({ role }) {
  const navigate = useNavigate()
  const { acceptSession } = useAuth()
  const isLeader = role === 'leader'
  const [fields, setFields] = useState({
    name: '',
    email: '',
    phone: '',
    password: '',
    shgName: '',
    location: '',
    registrationNumber: '',
    inviteCode: '',
  })
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  if (role !== 'leader' && role !== 'member') return <Navigate to="/register" replace />

  function updateField(event) {
    setFields((current) => ({ ...current, [event.target.name]: event.target.value }))
  }

  async function handleSubmit(event) {
    event.preventDefault()
    setError('')
    setLoading(true)
    const body = isLeader
      ? {
          name: fields.name,
          email: fields.email,
          phone: fields.phone,
          password: fields.password,
          shg: {
            name: fields.shgName,
            location: fields.location,
            registrationNumber: fields.registrationNumber,
          },
        }
      : {
          name: fields.name,
          email: fields.email,
          phone: fields.phone,
          password: fields.password,
          inviteCode: fields.inviteCode.trim(),
        }

    try {
      const { user } = await apiRequest(`/auth/register/${role}`, {
        method: 'POST',
        body: JSON.stringify(body),
      })
      acceptSession(user)
      navigate(roleHome(user.role), { replace: true })
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setLoading(false)
    }
  }

  return (
    <AuthFrame
      eyebrow={isLeader ? 'Leader registration' : 'Member registration'}
      title={isLeader ? 'Set up your SHG' : 'Join your SHG'}
      description={isLeader ? 'Create your secure workspace and invite your members.' : 'Enter the invitation code shared by your SHG leader.'}
      backLink="/register"
    >
      <form className="auth-form register-form" onSubmit={handleSubmit}>
        <label className="form-field">
          <span>Your name</span>
          <input name="name" autoComplete="name" required maxLength={120} value={fields.name} onChange={updateField} />
        </label>
        <label className="form-field">
          <span>Email address</span>
          <input name="email" type="email" autoComplete="email" required maxLength={254} value={fields.email} onChange={updateField} />
        </label>
        <label className="form-field">
          <span>Phone <small>(optional)</small></span>
          <input name="phone" type="tel" autoComplete="tel" maxLength={30} value={fields.phone} onChange={updateField} />
        </label>
        {isLeader ? (
          <>
            <label className="form-field">
              <span>SHG name</span>
              <input name="shgName" required maxLength={160} value={fields.shgName} onChange={updateField} />
            </label>
            <label className="form-field">
              <span>SHG location</span>
              <input name="location" autoComplete="address-level2" required maxLength={200} value={fields.location} onChange={updateField} />
            </label>
            <label className="form-field">
              <span>Registration number <small>(optional)</small></span>
              <input name="registrationNumber" maxLength={100} value={fields.registrationNumber} onChange={updateField} />
            </label>
          </>
        ) : (
          <label className="form-field">
            <span>Invitation code</span>
            <input name="inviteCode" autoComplete="off" required minLength={30} maxLength={100} value={fields.inviteCode} onChange={updateField} />
          </label>
        )}
        <label className="form-field">
          <span>Password <small>(12+ characters, upper/lowercase and number)</small></span>
          <input name="password" type="password" autoComplete="new-password" required minLength={12} maxLength={128} value={fields.password} onChange={updateField} />
        </label>
        <AuthError message={error} />
        <button type="submit" className="primary-button" disabled={loading}>
          {loading ? 'Creating account...' : isLeader ? 'Create SHG workspace' : 'Join SHG'}
        </button>
      </form>
      <p className="auth-switch">Already registered? <Link to="/login">Sign in</Link></p>
    </AuthFrame>
  )
}
