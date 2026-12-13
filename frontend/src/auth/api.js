const apiBaseUrl = import.meta.env.VITE_API_BASE_URL ?? '/api'

export class ApiError extends Error {
  constructor(message, status, code, payload = null) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.payload = payload
  }
}

export async function apiRequest(path, options = {}) {
  let response
  try {
    response = await fetch(`${apiBaseUrl}${path}`, {
      ...options,
      credentials: 'include',
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...options.headers,
      },
    })
  } catch {
    throw new ApiError('Cannot reach the SHG SAKHI AI API. Check the backend connection and try again.', 0, 'API_UNAVAILABLE')
  }

  if (response.status === 204) return null

  let payload
  try {
    payload = await response.json()
  } catch {
    throw new ApiError('The server returned an unreadable response.', response.status, 'INVALID_RESPONSE')
  }

  if (!response.ok) {
    if (response.status === 401 && !path.startsWith('/auth/login') && !path.startsWith('/auth/register')) {
      window.dispatchEvent(new Event('shg-session-expired'))
    }
    throw new ApiError(
      payload?.error?.message
        ?? payload?.detail?.message
        ?? payload?.message
        ?? (typeof payload?.detail === 'string' ? payload.detail : null)
        ?? 'The request could not be completed.',
      response.status,
      payload?.error?.code ?? payload?.detail?.code ?? payload?.code ?? 'REQUEST_FAILED',
      payload,
    )
  }
  return payload
}
