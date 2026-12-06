import { afterEach, expect, test, vi } from 'vitest'
import app from '../../worker/index'
import { authEnv, AuthTestKv, testAccessHeaders, testAssertion, testAudience, testIssuer, testJwks, testOwner, testOrigin, testSubject } from '../support/auth-kv'

const other = '00000000-0000-4000-8000-000000000002'
const mapping = new AuthTestKv([testOwner, other])
const env = { ...authEnv({}, [testOwner, other]), AUTH_KV: mapping.binding() }
const me = (header: string | undefined, bindings: Partial<CloudflareEnv> = env) => app.request('/api/auth/me', { headers: header ? { 'Cf-Access-Jwt-Assertion': header } : {} }, bindings)
afterEach(() => { vi.unstubAllGlobals(); mapping.value = new AuthTestKv([testOwner, other]).value; mapping.failReads = false })

test('verified assertion maps stable Access identity to original owner, without Supabase Auth or email matching', async () => {
  const fetcher = vi.fn(async (_url: string) => testJwks()); vi.stubGlobal('fetch', fetcher)
  for (const [owner, email] of [[testOwner, 'demo@example.com'], [other, 'demo@example.com']]) {
    const result = await me(testAssertion(owner, email))
    expect(result.status).toBe(200)
    expect(await result.json()).toEqual({ user: { id: owner, email } })
    expect(result.headers.get('Cache-Control')).toBe('no-store')
    expect(testSubject(owner)).not.toBe(owner)
  }
  expect(fetcher.mock.calls).toHaveLength(2)
  expect(String(fetcher.mock.calls[0]?.[0])).toBe(testIssuer + '/cdn-cgi/access/certs')
})

test.each([
  { iss: 'https://another.cloudflareaccess.com' }, { aud: ['b'.repeat(64)] }, { aud: [testAudience, 'b'.repeat(64)] },
  { type: 'org' }, { sub: '' }, { email: '' }, { common_name: 'machine' },
  { exp: 2 }, { iat: 4102444799 }, { nbf: 4102444799 }, { iat: undefined }, { exp: undefined },
])('invalid trusted claims are rejected before mapping or business access: %j', async claims => {
  vi.stubGlobal('fetch', async () => testJwks())
  expect((await me(testAssertion(testOwner, 'demo@example.com', claims))).status).toBe(401)
})
test('missing assertion and retired bearer credentials cannot establish identity', async () => {
  const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher)
  expect((await me(undefined, {})).status).toBe(401)
  expect((await app.request('/api/auth/me', { headers: { Authorization: 'Bearer obsolete-credential' } }, env)).status).toBe(401)
  expect(fetcher).not.toHaveBeenCalled()
})
test('JWT verification fails closed for signature and unknown key', async () => {
  vi.stubGlobal('fetch', async () => testJwks())
  const assertion = testAssertion()
  expect((await me(assertion.slice(0, assertion.lastIndexOf('.') + 1) + 'invalid')).status).toBe(401)
  expect((await me(testAssertion(testOwner, 'demo@example.com', {}, { kid: 'retired-key' }))).status).toBe(401)
})
test('invalid configuration, unavailable JWKS and mapping failures deny access', async () => {
  vi.stubGlobal('fetch', async () => testJwks())
  expect((await me(testAssertion(), { ...env, ACCESS_AUD: '' })).status).toBe(503)
  expect((await me(testAssertion(), { ...env, AUTH_KV: undefined })).status).toBe(503)
  for (const value of [null, '', '{}', '[{}]', JSON.stringify([{ issuer: testIssuer, sub: testSubject(testOwner), ownerId: 'bad' }])]) {
    mapping.value = value
    expect((await me(testAssertion())).status).toBe(503)
  }
  mapping.value = '[]'
  expect((await me(testAssertion())).status).toBe(403)
  mapping.failReads = true
  expect((await me(testAssertion())).status).toBe(503)
  vi.stubGlobal('fetch', async () => new Response(null, { status: 503 }))
  expect((await me(testAssertion())).status).toBe(503)
})
test('REST owner header is mandatory and stale page cannot read or write new owner data', async () => {
  const fetcher = vi.fn(async () => testJwks()); vi.stubGlobal('fetch', fetcher)
  const headers = { ...testAccessHeaders(other), 'X-LifeSpace-Owner': testOwner }
  expect((await app.request('/api/ledger/accounts', { headers }, env)).status).toBe(401)
  expect((await app.request('/api/ledger/accounts', { method: 'POST', headers, body: '{}' }, env)).status).toBe(401)
  expect((await app.request('/api/ledger/accounts', { headers: { 'Cf-Access-Jwt-Assertion': testAssertion() } }, env)).status).toBe(401)
  expect(fetcher).toHaveBeenCalledTimes(3)
})
test('browser unsafe requests require approved origin, JSON and owner; MCP rejects a foreign browser origin', async () => {
  vi.stubGlobal('fetch', async () => testJwks())
  for (const headers of [
    { ...testAccessHeaders(), Origin: 'https://foreign.example' },
    { ...testAccessHeaders(), 'Sec-Fetch-Site': 'same-site' },
    { ...testAccessHeaders(), Origin: '' },
  ]) expect((await app.request('/api/ledger/accounts', { method: 'POST', headers, body: '{}' }, env)).status).toBe(403)
  expect((await app.request('/api/ledger/accounts', { method: 'POST', headers: { ...testAccessHeaders(), 'Content-Type': 'text/plain' }, body: '{}' }, env)).status).toBe(400)
  expect((await app.request('/api/agent/mcp', { method: 'POST', headers: { ...testAccessHeaders(), Origin: 'https://foreign.example' }, body: '{}' }, env)).status).toBe(403)
  expect((await app.request('/api/auth/me', { headers: { ...testAccessHeaders(), Origin: testOrigin } }, env)).status).toBe(200)
})
test('retired application protocol and auth routes do not grant access', async () => {
  for (const path of ['/api/auth/config', '/api/auth/hooks/before-user-created', '/oauth/token', '/oauth/register', '/oauth/authorize', '/oauth/grants', '/auth/reset', '/auth/callback', '/.well-known/oauth-authorization-server', '/api/oauth/grants', '/api/agent/legacy/mcp']) {
    expect((await app.request(path, {}, env)).status).toBe(404)
  }
})

test('machine registration paths retain only their exact independent POST contract', async () => {
  const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher)
  for (const path of ['start', 'claim']) {
    expect((await app.request(`/api/token/registrations/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }, env)).status).toBe(400)
    expect((await app.request(`/api/token/registrations/${path}`, {}, env)).status).toBe(401)
    expect((await app.request(`/api/token/registrations/${path}/other`, { method: 'POST', body: '{}' }, env)).status).toBe(401)
  }
  expect((await app.request('/api/token/registrations/decide', { method: 'POST', body: '{}' }, env)).status).toBe(401)
  expect(fetcher).not.toHaveBeenCalled()
})
test('conflicting mapping data fails closed instead of borrowing another owner', async () => {
  vi.stubGlobal('fetch', async () => testJwks())
  const a = { issuer: testIssuer, sub: testSubject(testOwner), ownerId: testOwner }
  for (const b of [{ ...a, ownerId: other }, { ...a, sub: testSubject(other) }, { ...a, issuer: 'https://another.cloudflareaccess.com' }]) {
    mapping.value = JSON.stringify([a, b])
    expect((await me(testAssertion())).status).toBe(503)
  }
})
