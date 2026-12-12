import { z } from 'zod'
import { requestOriginError } from '../shared/request-origin-error'

const failureSchema = z.object({ error: z.object({ code: z.string() }) })
let verifiedOwner: { id: string; signal: AbortSignal } | undefined
// Only the gate can set the last remotely verified business owner. It isn't a credential.
export function setVerifiedOwner(owner: { id: string; signal: AbortSignal } | undefined) { verifiedOwner = owner }

export function accessFetch(path: string, init: RequestInit = {}) {
  const url = new URL(path, window.location.origin)
  if (url.origin !== window.location.origin) throw new Error('仅允许同源业务请求')
  const headers = new Headers(init.headers)
  headers.set('X-Requested-With', 'XMLHttpRequest')
  return fetch(path, { ...init, headers, credentials: 'same-origin', mode: 'same-origin', redirect: 'manual', cache: 'no-store' })
}

function reject(status: 401 | 403 | 503, code: string, message: string) {
  window.dispatchEvent(new CustomEvent('lifespace-auth-rejected', { detail: status }))
  return Response.json({ error: { code, message } }, { status })
}
function changedIdentity() {
  window.dispatchEvent(new Event('lifespace-auth-session-changed'))
  return Response.json({ error: { code: 'AUTH_IDENTITY_CHANGED', message: '账户已变化，请等待重新验证后重新操作' } }, { status: 401 })
}
async function readResponse(response: Response, signal: AbortSignal) {
  signal.throwIfAborted()
  if (response.redirected || response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
    return reject(401, 'AUTH_REQUIRED', '请先登录')
  }
  const json = response.headers.get('Content-Type')?.toLowerCase().includes('application/json')
  if (!json) {
    if (response.status === 401) return reject(401, 'AUTH_REQUIRED', '请先登录')
    if (response.status === 403) return reject(403, 'AUTH_DENIED', '此账户暂未获准访问')
    return reject(503, 'AUTH_UNAVAILABLE', '认证服务暂时不可用，请稍后重试')
  }
  if ([401, 403, 503].includes(response.status)) {
    const parsed = failureSchema.safeParse(await response.clone().json().catch(() => null))
    signal.throwIfAborted()
    if (parsed.success && parsed.data.error.code === 'AUTH_IDENTITY_CHANGED') return changedIdentity()
    if (response.status === 403 && parsed.success && parsed.data.error.code === requestOriginError.code) return response
    if (response.status === 401 || response.status === 403 || (parsed.success && parsed.data.error.code.startsWith('AUTH_')))
      window.dispatchEvent(new CustomEvent('lifespace-auth-rejected', { detail: response.status }))
  }
  return response
}

async function sendAuthorized(path: string, signal: AbortSignal, expectedOwner: string | undefined, init: RequestInit) {
  signal.throwIfAborted()
  const current = verifiedOwner
  if (!current || (expectedOwner !== undefined && current.id !== expectedOwner)) return changedIdentity()
  const requestSignal = AbortSignal.any([signal, current.signal])
  requestSignal.throwIfAborted()
  const headers = new Headers(init.headers)
  headers.set('X-LifeSpace-Owner', current.id)
  const response = await accessFetch(path, { ...init, headers, signal: requestSignal })
  return readResponse(response, requestSignal)
}

export function authorizedFetch(path: string, signal: AbortSignal, expectedOwner?: string): Promise<Response> {
  return sendAuthorized(path, signal, expectedOwner, {})
}

// One send only. The browser never retries a write after a redirect or auth error.
// The Worker compares the page owner with the verified assertion atomically.
export function authorizedMutation(path: string, body: string, signal: AbortSignal, expectedOwner: string,
  method: 'POST' | 'PATCH' = 'POST', extraHeaders: Record<string, string> = {}): Promise<Response> {
  return sendAuthorized(path, signal, expectedOwner ?? '', {
    method, headers: { ...extraHeaders, 'Content-Type': 'application/json' }, body,
    // The document's no-referrer policy can nullify Origin on same-origin POST/PATCH.
    // Send at most the site's origin as Referer, with no page path or query.
    referrerPolicy: 'origin',
  })
}
