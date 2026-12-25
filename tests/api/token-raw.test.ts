import { test, expect, vi, afterEach } from 'vitest'
import app from '../../worker'
import { fixture } from '../fixtures/token'
import { authEnv, testAccessHeaders, testOwner, testIssuer, testJwks, testOrigin } from '../support/auth-kv'
const other = '00000000-0000-4000-8000-000000000002'
const env = authEnv({ SUPABASE_URL: 'https://db.example', SUPABASE_SECRET_KEY: crypto.randomUUID() }, [testOwner, other])
const read = (headers: Record<string, string>) => app.request(testOrigin + '/api/token/raw', { headers }, env)
afterEach(() => vi.unstubAllGlobals())
test('Access shared read enforces origin, owner and response contract', async () => {
  const payload = fixture()
  const rpc = vi.fn().mockImplementation(() => Response.json(payload))
  vi.stubGlobal('fetch', (url: URL, init: RequestInit) =>
    String(url).startsWith(testIssuer + '/') ? testJwks() : rpc(String(url), init),
  )
  expect((await read({})).status).toBe(401)
  expect((await read({ ...testAccessHeaders(), Origin: 'https://elsewhere.example' })).status).toBe(403)
  expect((await read({ ...testAccessHeaders(), 'X-LifeSpace-Owner': other })).status).toBe(401)
  for (const path of [
    'usage',
    'summary',
    'devices',
    'registrations/start',
    'registrations/claim',
    'registrations/inspect',
    'registrations/decide',
    'devices/disable',
  ]) {
    expect(
      (
        await app.request(
          testOrigin + '/api/token/' + path,
          { method: path.includes('/') ? 'POST' : 'GET', headers: testAccessHeaders() },
          env,
        )
      ).status,
    ).toBe(404)
  }
  expect(rpc).not.toHaveBeenCalled()
  for (const owner of [testOwner, other]) {
    const result = await read(testAccessHeaders(owner))
    expect(result.headers.get('Cache-Control')).toBe('no-store')
    expect(await result.json()).toEqual(payload)
    expect(rpc).toHaveBeenLastCalledWith(
      'https://db.example/rest/v1/rpc/tokscale_dashboard_read',
      expect.objectContaining({ body: '{}', method: 'POST' }),
    )
  }
  rpc.mockResolvedValueOnce(Response.json({ ...payload, dailyActivity: [{ active_time_ms: -1 }] }))
  expect((await read(testAccessHeaders())).status).toBe(503)
})
