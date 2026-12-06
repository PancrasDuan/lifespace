const key = 'lifespace.token.confirmation'
const validCode = (value: unknown): value is string => typeof value === 'string' && /^[A-Z2-9]{8}$/.test(value)

export function rememberTokenConfirmation(code?: string) {
  const value = code ?? (location.pathname === '/token/devices/confirm' ? new URLSearchParams(location.search).get('code') : undefined)
  if (!validCode(value)) return
  try { sessionStorage.setItem(key, JSON.stringify({ code: value, expiresAt: Date.now() + 600_000 })) } catch { /* Best effort, never an auth prerequisite. */ }
}
export function clearTokenConfirmation() {
  try { sessionStorage.removeItem(key) } catch { /* No credential or arbitrary URL is stored. */ }
}
