import { afterEach, expect, test, vi } from 'vitest'
import app from '../../worker/index'

const origin = 'https://app.example'
const secret = crypto.randomUUID()
const env = { ACCESS_APP_ORIGIN: origin, TOKSCALE_SUBMIT_TOKEN: secret, SUPABASE_URL: 'https://db.example', SUPABASE_SECRET_KEY: crypto.randomUUID() }
const headers = { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json; charset=utf-8' }
const row = { client: 'codex', modelId: 'm1', tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, reasoning: 5 }, cost: 0.25 }
const day = { date: '2026-12-22', clients: [row] }
const payload = { device: { id: 'device' }, meta: {}, contributions: [day] }
const submit = (body: unknown) => app.request(origin + '/api/submit', { method: 'POST', headers, body: JSON.stringify(body) }, env)
afterEach(() => { vi.unstubAllGlobals() })

test.each([['GET', '/api/auth/token?sync=1'], ['POST', '/api/submit']])('%s %s checks target and bearer before payload or Access', async (method, path) => {
  const upstream = vi.fn()
  vi.stubGlobal('fetch', upstream)
  for (const key of [undefined, '', '   ']) {
    expect((await app.request(origin + path, { method, headers }, { ...env, TOKSCALE_SUBMIT_TOKEN: key })).status).toBe(503)
  }
  for (const Authorization of ['', 'Bearer wrong', 'Basic ' + secret, 'Bearer ' + crypto.randomUUID()]) {
    expect((await app.request(origin + path, { method, headers: Authorization ? { Authorization } : {} }, env)).status).toBe(401)
  }
  expect((await app.request('https://other.example' + path, { method, headers }, env)).status).toBe(403)
  expect((await app.request(origin + path, { method, headers: { ...headers, Origin: 'https://other.example' } }, env)).status).toBe(403)
  expect(upstream).not.toHaveBeenCalled()
})

test('CLI login and sync, bearer grants no browser access', async () => {
  for (const suffix of ['', '?sync=1']) {
    const response = await app.request(origin + '/api/auth/token' + suffix, { headers }, env)
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(await response.json()).toEqual({ valid: true, user: { id: 'lifespace', username: 'lifespace' }, username: 'lifespace' })
  }
  expect((await app.request(origin + '/api/auth/token', { method: 'HEAD', headers }, env)).status).toBe(401)
  expect((await app.request(origin + '/api/auth/me', { headers }, env)).status).toBe(401)
})

test('rejects malformed or unsafe submissions before RPC', async () => {
  const upstream = vi.fn()
  vi.stubGlobal('fetch', upstream)
  const raw = (body: string, type = 'application/json') => app.request(origin + '/api/submit', {
    method: 'POST', headers: { ...headers, 'Content-Type': type }, body,
  }, env)
  expect((await raw('{}', 'text/plain')).status).toBe(415)
  expect((await raw('{')).status).toBe(400)
  const extended = { ...payload, contributions: [{ ...day, clients: [{ ...row, costProvenance: { extra: 'overflow' } }] }] }
  for (const number of ['9007199254740993', '1e400']) {
    expect((await raw(JSON.stringify(extended).replace('"overflow"', number))).status).toBe(400)
  }
  const damaged = new TextEncoder().encode(JSON.stringify({ ...payload, device: { id: '~' } }))
  damaged[damaged.indexOf(0x7e)] = 0xff
  expect((await app.request(origin + '/api/submit', { method: 'POST', headers, body: damaged }, env)).status).toBe(400)
  expect((await raw(' '.repeat(10 * 1024 * 1024 + 1))).status).toBe(413)
  for (const invalid of [{ device: { id: ' ' } }, { timeMetrics: { sessionCount: -1 } }, { contributions: [day, day] },
    { contributions: [{ ...day, date: '2026-02-29' }] }, { contributions: [{ ...day, activeTimeMs: 0.5 }] }]) {
    expect((await submit({ ...payload, ...invalid })).status).toBe(400)
  }
  for (const invalid of [{ client: '' }, { modelId: null }, { cost: -1 }, { messages: -1 },
    { tokens: { ...row.tokens, input: -1 } }, { tokens: { ...row.tokens, input: Number.MAX_SAFE_INTEGER } }]) {
    expect((await submit({ ...payload, contributions: [{ ...day, clients: [{ ...row, ...invalid }] }] })).status).toBe(400)
  }
  expect(upstream).not.toHaveBeenCalled()
})

test('groups raw models by day and client, preserves extra fields and computes metrics', async () => {
  const upstream = vi.fn(async (_url: URL, _init: RequestInit) => Response.json(true))
  vi.stubGlobal('fetch', upstream)
  const second = { ...row, modelId: 'm2', providerId: 'provider', messages: 2, costProvenance: { kind: 'estimated' }, extra: 1 }
  const other = { ...row, client: 'other' }
  const timeMetrics = { totalActiveTimeMs: 100, sessionCount: 1 }
  const response = await submit({
    meta: { version: '4.27.2' }, device: { id: 'device', name: 'desktop' }, timeMetrics,
    years: [], summary: {}, scanScope: 'all',
    contributions: [{ ...day, clients: [row, other, second], activeTimeMs: 100 }, { ...day, date: '2026-12-01' }],
  })
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ success: true, submissionId: expect.any(String), username: 'lifespace', mode: 'upsert',
    metrics: { totalTokens: 60, totalCost: 1, activeDays: 2, clients: ['codex', 'other'], dateRange: { start: '2026-12-01', end: day.date } } })
  expect(upstream).toHaveBeenCalledTimes(1)
  const [url, init] = upstream.mock.calls[0]
  expect(url.href).toBe('https://db.example/rest/v1/rpc/tokscale_submit_upsert')
  expect(new Headers(init.headers).get('apikey')).toBe(env.SUPABASE_SECRET_KEY)
  expect(JSON.parse(String(init.body))).toEqual({
    p_device_id: 'device', p_device_name: 'desktop', p_cli_version: '4.27.2', p_time_metrics: timeMetrics,
    p_clients: [{ date: day.date, client: 'codex', models: [row, second] }, { date: day.date, client: 'other', models: [other] },
      { date: '2026-12-01', client: 'codex', models: [row] }],
    p_activity: [{ date: day.date, active_time_ms: 100 }, { date: '2026-12-01', active_time_ms: null }],
  })
})

test('never acknowledges an unconfirmed write', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(false)).mockResolvedValueOnce(Response.json(true, { status: 500 })))
  expect((await submit(payload)).status).toBe(503)
  expect((await submit(payload)).status).toBe(503)
})
