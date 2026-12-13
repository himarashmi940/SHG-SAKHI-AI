import { Navigate, Outlet, useLocation } from 'react-router-dom'
import { useAuth } from './useAuth.js'

function SessionLoading() {
  return (
    <main className="auth-page" aria-live="polite">
      <div className="auth-card auth-status-card">
        <div className="auth-mark" aria-hidden="true">S</div>
        <p>Verifying your session...</p>
      </div>
    </main>
  )
}

export function RequireAuth({ roles }) {
  const { user, status, refresh } = useAuth()
  const location = useLocation()

  if (status === 'checking') return <SessionLoading />
  if (status === 'error') {
    return (
      <main className="auth-page">
        <section className="auth-card auth-status-card" role="alert">
          <div className="auth-mark" aria-hidden="true">S</div>
          <h1>Can&apos;t verify your session</h1>
          <p>We couldn&apos;t reach the authentication service. Protected information remains hidden.</p>
          <button type="button" className="primary-button" onClick={refresh}>Try again</button>
        </section>
      </main>
    )
  }
  if (!user) return <Navigate to="/login" replace state={{ from: location }} />
  if (roles && !roles.includes(user.role)) return <Navigate to={user.role === 'member' ? '/member' : '/dashboard'} replace />
  return <Outlet />
}

export function PublicOnly({ children }) {
  const { user, status } = useAuth()
  if (status === 'checking') return <SessionLoading />
  if (user) return <Navigate to={user.role === 'member' ? '/member' : '/dashboard'} replace />
  return children
}
