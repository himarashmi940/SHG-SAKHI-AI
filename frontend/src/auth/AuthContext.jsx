import { useCallback, useEffect, useMemo, useState } from 'react'
import authContext from './authContext.js'
import { apiRequest } from './api.js'

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  const [status, setStatus] = useState('checking')
  const [verificationAttempt, setVerificationAttempt] = useState(0)

  useEffect(() => {
    function expireSession() {
      setUser(null)
      setStatus('unauthenticated')
    }
    window.addEventListener('shg-session-expired', expireSession)
    return () => window.removeEventListener('shg-session-expired', expireSession)
  }, [])

  useEffect(() => {
    let active = true
    apiRequest('/auth/me')
      .then(({ user: currentUser }) => {
        if (!active) return
        setUser(currentUser)
        setStatus('authenticated')
      })
      .catch((error) => {
        if (!active) return
        if (error.status === 401) {
          setUser(null)
          setStatus('unauthenticated')
        } else {
          setUser(null)
          setStatus('error')
        }
      })
    return () => {
      active = false
    }
  }, [verificationAttempt])

  const acceptSession = useCallback((currentUser) => {
    setUser(currentUser)
    setStatus('authenticated')
  }, [])

  const refresh = useCallback(() => {
    setStatus('checking')
    setVerificationAttempt((attempt) => attempt + 1)
  }, [])

  const logout = useCallback(async () => {
    await apiRequest('/auth/logout', { method: 'POST' })
    setUser(null)
    setStatus('unauthenticated')
  }, [])

  const value = useMemo(() => ({
    user,
    status,
    acceptSession,
    refresh,
    logout,
  }), [user, status, acceptSession, refresh, logout])

  return <authContext.Provider value={value}>{children}</authContext.Provider>
}
