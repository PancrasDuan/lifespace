import { afterEach, expect, test, vi } from 'vitest'
import app from '../../worker/index'
import { authEnv, AuthTestKv, testAccessHeaders, testAssertion, testAudience, testEmail, testIssuer, testJwks, testOwner, testOrigin, testSubject } from '../support/auth-kv'

const other = '00000000-0000-4000-8000-000000000002'
const mapping = new AuthTestKv([testOwner, other])
const env = { ...authEnv({}, [testOwner, other]), AUTH_KV: mapping.binding() }
const me = (header: string | undefined, bindings: Partial<CloudflareEnv> = env) => app.request('/api/auth/me', { headers: header ? { 'Cf-Access-Jwt-Assertion': header } : {} }, bindings)
afterEach(() => { vi.unstubAllGlobals(); mapping.value = new AuthTestKv([testOwner, other]).value; mapping.failReads = false })

test('verified assertion maps explicitly configured normalized email to the original owner without Supabase Auth', async () => {
  const fetcher = vi.fn(async (_url: string) => testJwks()); vi.stubGlobal('fetch', fetcher)
  for (const owner of [testOwner, other]) {
    const email = testEmail(owner)
    const result = await me(testAssertion(owner, email.toUpperCase()))
    expect(result.status).toBe(200)
    expect(await result.json()).toEqual({ user: { id: owner, email } })
    expect(result.headers.get('Cache-Control')).toBe('no-store')
    expect(testSubject(owner)).not.toBe(owner)
  }
  expect(fetcher.mock.calls).toHaveLength(2)
  expect(String(fetcher.mock.calls[0]?.[0])).toBe(testIssuer + '/cdn-cgi/access/certs')
})

test('an explicitly mapped email keeps its owner across Access subject changes; unlisted email never claims an owner', async () => {
  vi.stubGlobal('fetch', async () => testJwks())
  const changed = await me(testAssertion(other, testEmail(testOwner)))
  expect(changed.status).toBe(200)
  expect(await changed.json()).toEqual({ user: { id: testOwner, email: testEmail(testOwner) } })
  expect((await me(testAssertion(testOwner, 'unmapped@example.invalid'))).status).toBe(403)
  mapping.value = JSON.stringify([{ email: 'replacement@example.invalid', ownerId: testOwner }])
  expect((await me(testAssertion(testOwner))).status).toBe(403)
  expect(await (await me(testAssertion(other, 'replacement@example.invalid'))).json()).toEqual({ user: { id: testOwner, email: 'replacement@example.invalid' } })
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
test('optional JOSE typ is not the signed Access application identity discriminator', async () => {
  vi.stubGlobal('fetch', async () => testJwks())
  const withoutTyp = testAssertion(testOwner, 'demo@example.com', {}, { typ: undefined })
  expect((await me(withoutTyp)).status).toBe(200)
  for (const typ of ['at+jwt', 'JOSE', '', null]) {
    expect((await me(testAssertion(testOwner, 'demo@example.com', {}, { typ }))).status).toBe(401)
  }
  for (const claims of [{ type: 'org' }, { sub: '' }, { aud: ['b'.repeat(64)] }, { exp: 2 }]) {
    expect((await me(testAssertion(testOwner, 'demo@example.com', claims, { typ: undefined }))).status).toBe(401)
  }
  expect((await me(withoutTyp.slice(0, withoutTyp.lastIndexOf('.') + 1) + 'invalid')).status).toBe(401)
  expect((await me(testAssertion(testOwner, 'demo@example.com', {}, { typ: undefined, kid: undefined }))).status).toBe(401)
})
test('invalid configuration, unavailable JWKS and mapping failures deny access', async () => {
  vi.stubGlobal('fetch', async () => testJwks())
  expect((await me(testAssertion(), { ...env, ACCESS_AUD: '' })).status).toBe(503)
  expect((await me(testAssertion(), { ...env, AUTH_KV: undefined })).status).toBe(503)
  for (const value of [null, '', '{}', '[{}]', JSON.stringify([{ email: testEmail(testOwner), ownerId: 'bad' }]),
    JSON.stringify([{ issuer: testIssuer, sub: testSubject(testOwner), ownerId: testOwner }]),
    JSON.stringify([{ email: 'invalid', ownerId: testOwner }]), JSON.stringify([{ email: ' Demo@example.com ', ownerId: testOwner }])]) {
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
  const { Origin: _origin, ...withoutOrigin } = testAccessHeaders()
  for (const headers of [
    { ...testAccessHeaders(), Origin: 'https://foreign.example' },
    { ...testAccessHeaders(), 'Sec-Fetch-Site': 'same-site' },
    { ...testAccessHeaders(), Origin: '' },
    { ...testAccessHeaders(), Origin: 'null', 'Sec-Fetch-Site': 'same-origin' },
    withoutOrigin,
  ]) {
    const response = await app.request('/api/ledger/accounts', { method: 'POST', headers, body: '{}' }, env)
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ error: { code: 'REQUEST_ORIGIN_REJECTED' } })
  }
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
    expect((await app.request(`/api/token/registrations/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }, { ACCESS_APP_ORIGIN: testOrigin })).status).toBe(400)
    expect((await app.request(`/api/token/registrations/${path}`, {}, env)).status).toBe(401)
    expect((await app.request(`/api/token/registrations/${path}/other`, { method: 'POST', body: '{}' }, env)).status).toBe(401)
  }
  expect((await app.request('/api/token/registrations/decide', { method: 'POST', body: '{}' }, env)).status).toBe(401)
  expect(fetcher).not.toHaveBeenCalled()
})
test('conflicting mapping data fails closed instead of borrowing another owner', async () => {
  vi.stubGlobal('fetch', async () => testJwks())
  const a = { email: testEmail(testOwner), ownerId: testOwner }
  for (const b of [{ ...a, ownerId: other }, { ...a, email: testEmail(other) }, { ...a, email: a.email.toUpperCase(), ownerId: other }, a]) {
    mapping.value = JSON.stringify([a, b])
    expect((await me(testAssertion())).status).toBe(503)
  }
})

test('未登录用户不能读取业务接口', async () => {
  const upstream = vi.fn()
  vi.stubGlobal('fetch', upstream)
  const response = await app.request('/api/tasks/today', {}, {})
  expect(response.status).toBe(401)
  expect(await response.json()).toMatchObject({ error: { code: 'AUTH_REQUIRED' } })
  expect(upstream).not.toHaveBeenCalled()
})

// GHSA-h7mg-cq63-vhpq: encoded line terminators must not bypass /api/*.
const unknownApiPaths = ['', '%0A', '%0D', '%E2%80%A8', '%E2%80%A9']
  .map(suffix => `/api/does-not-exist${suffix ? `/${suffix}` : ''}`)

test.each([...unknownApiPaths, '/api/ledger/entries/%0A'])('匿名请求 %s 仍经过鉴权与禁止缓存中间件', async path => {
  const upstream = vi.fn()
  vi.stubGlobal('fetch', upstream)
  const response = await app.request(path, {}, {})
  expect({ status: response.status, cacheControl: response.headers.get('Cache-Control') })
    .toEqual({ status: 401, cacheControl: 'no-store' })
  expect(await response.json()).toMatchObject({ error: { code: 'AUTH_REQUIRED' } })
  expect(upstream).not.toHaveBeenCalled()
})

test.each(unknownApiPaths)('已鉴权请求 %s 的 404 仍禁止缓存', async path => {
  const upstream = vi.fn(async () => testJwks())
  vi.stubGlobal('fetch', upstream)
  const response = await app.request(path, { headers: { ...testAccessHeaders() } }, env)
  expect({ status: response.status, cacheControl: response.headers.get('Cache-Control') })
    .toEqual({ status: 404, cacheControl: 'no-store' })
  expect(upstream).toHaveBeenCalledOnce()
})

test('machine registration exceptions exist only on the configured application origin', async () => {
  const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher)
  for (const path of ['start', 'claim']) {
    const response = await app.request(`https://another.example.invalid/api/token/registrations/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }, env)
    expect(response.status).toBe(403)
  }
  expect(fetcher).not.toHaveBeenCalled()
})
