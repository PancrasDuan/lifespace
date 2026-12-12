import { afterEach, expect, test, vi } from 'vitest'
import { authorizedFetch, authorizedMutation, setVerifiedOwner } from '../../src/auth/request'

const first = '00000000-0000-4000-8000-000000000001'
const second = '00000000-0000-4000-8000-000000000002'
function browser(owner = first) {
  const controller = new AbortController()
  const dispatchEvent = vi.fn()
  vi.stubGlobal('window', { location: { origin: 'https://example.invalid' }, dispatchEvent })
  setVerifiedOwner({ id: owner, signal: controller.signal })
  return { controller, dispatchEvent }
}
afterEach(() => { setVerifiedOwner(undefined); vi.unstubAllGlobals() })

test('same-origin write uses the gate owner and never follows or repeats an auth redirect', async () => {
  const { dispatchEvent } = browser()
  const fetcher = vi.fn(async (_path: string, _init: RequestInit) => new Response(null, { status: 302 }))
  vi.stubGlobal('fetch', fetcher)
  const signal = new AbortController().signal
  const result = await authorizedMutation('/api/ledger/entries', '{"requestId":"fixture"}', signal, first)
  expect(result.status).toBe(401)
  expect(fetcher).toHaveBeenCalledTimes(1)
  const init = fetcher.mock.calls[0][1]
  expect(init).toMatchObject({ method: 'POST', body: '{"requestId":"fixture"}', credentials: 'same-origin', redirect: 'manual' })
  expect(new Headers(init.headers).get('X-LifeSpace-Owner')).toBe(first)
  expect(new Headers(init.headers).has('Authorization')).toBe(false)
  expect(dispatchEvent).toHaveBeenCalledTimes(1)
})
test('stale page owner is refused before transmitting a pending write', async () => {
  const { dispatchEvent } = browser(second)
  const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher)
  const response = await authorizedMutation('/api/ledger/entries', '{}', new AbortController().signal, first)
  expect(response.status).toBe(401)
  expect(fetcher).not.toHaveBeenCalled()
  expect(dispatchEvent.mock.calls[0][0].type).toBe('lifespace-auth-session-changed')
})
test('revocation of the verified owner aborts delayed responses even without caller-specific owner', async () => {
  const { controller } = browser()
  let resolve!: (response: Response) => void
  vi.stubGlobal('fetch', () => new Promise<Response>(done => { resolve = done }))
  const promise = authorizedFetch('/api/tasks/today', new AbortController().signal)
  controller.abort()
  resolve(Response.json({ private: 'old-fixture' }))
  await expect(promise).rejects.toMatchObject({ name: 'AbortError' })
})

test.each([
  ['/api/adventure/date-tasks/list', 'POST'],
  ['/api/adventure/recurring/list', 'POST'],
  ['/api/adventure/tasks/create', 'POST'],
  ['/api/ledger/accounts/fixture', 'PATCH'],
  ['/api/token/registrations/decide', 'POST'],
] as const)('%s sends a single same-origin %s with an origin-only referrer policy', async (path, method) => {
  browser()
  const fetcher = vi.fn(async (_path: string, _init: RequestInit) => Response.json({}))
  vi.stubGlobal('fetch', fetcher)
  await authorizedMutation(path, '{}', new AbortController().signal, first, method)
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(path, expect.objectContaining({
    method, mode: 'same-origin', credentials: 'same-origin', redirect: 'manual',
    referrerPolicy: 'origin', body: '{}',
  }))
  expect(fetcher.mock.calls[0][1]).not.toHaveProperty('referrer')
})

test('a request-origin 403 preserves the verified owner; a real Access 403 still blocks the page', async () => {
  const { dispatchEvent } = browser()
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({ error: { code: 'REQUEST_ORIGIN_REJECTED' } }, { status: 403 }))
    .mockResolvedValueOnce(Response.json({}))
    .mockResolvedValueOnce(Response.json({ error: { code: 'AUTH_DENIED' } }, { status: 403 }))
  vi.stubGlobal('fetch', fetcher)
  const signal = new AbortController().signal
  const response = await authorizedMutation('/api/adventure/recurring/list', '{}', signal, first)
  expect(response.status).toBe(403)
  expect(dispatchEvent).not.toHaveBeenCalled()
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect((await authorizedFetch('/api/adventure', signal, first)).ok).toBe(true)
  expect(fetcher.mock.calls[1][1]).not.toHaveProperty('referrerPolicy')
  await authorizedFetch('/api/adventure', signal, first)
  expect(dispatchEvent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    type: 'lifespace-auth-rejected', detail: 403,
  }))
})
