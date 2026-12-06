import app from '../../worker/index'
import { authEnv, AuthTestKv, testAssertion, testAccessHeaders, isTestJwks, testJwks } from './auth-kv'
export const accessOwner = '00000000-0000-4000-8000-000000000007'
export const accessOther = '00000000-0000-4000-8000-000000000008'
const origin = 'https://mcp.example.invalid'
export function createAccessFixture(databaseUrl: string | undefined, setGlobal: (name: 'fetch', value: typeof fetch) => void) {
  const nativeFetch = globalThis.fetch
  const authKv = new AuthTestKv([accessOwner, accessOther])
  const env = { ...authEnv({ SUPABASE_URL: 'https://mcp-test.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test-only', SUPABASE_SECRET_KEY: 'sb_secret_test-only' }, [], origin), AUTH_KV: authKv.binding() }
  const businessCalls: { name: string; input: Record<string, unknown> }[] = []
  const commits: typeof businessCalls = []
  let databaseFailed = false
  let rpcGate: ((name: string) => Promise<void>) | undefined
  setGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    if (isTestJwks(input)) return testJwks()
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.origin !== env.SUPABASE_URL) return nativeFetch(input, init)
    if (!url.pathname.startsWith('/rest/v1/rpc/')) throw new Error('unexpected synthetic upstream')
    const name = url.pathname.split('/').at(-1)!
    const p = JSON.parse(String(init?.body))
    businessCalls.push({ name, input: p })
    if ((name === 'ledger_create' || name === 'ledger_refund') && typeof p.p_version === 'number') commits.push({ name, input: p })
    if (databaseFailed) return new Response(null, { status: 503 })
    await rpcGate?.(name)
    if (databaseUrl) return nativeFetch(new URL(url.pathname.replace('/rest/v1', ''), databaseUrl), init)
    // A Ledger action's prepare call is a fact read, not a committed write.
    if ((name === 'ledger_create' || name === 'ledger_refund') && p.p_version === null) {
      if (name === 'ledger_create') return Response.json({ version: 0, balanceCents: 0 })
      return Response.json({
        version: 0, balanceCents: 0, refundedCents: 0,
        parent: {
          id: p.p_parent, direction: 'expense', amountCents: -1000, occurredAt: '2026-01-01T00:00:00.000Z',
          accountId: '00000000-0000-4000-8000-000000000004', transferId: null, accountName: '合成账户', categoryCode: 'dining', note: '',
          parentEntryId: null, createdAt: '2026-01-01T00:00:00.000Z', status: 'completed',
        },
      })
    }
    if (name === 'ledger_accounts_list') return Response.json({ accounts: [], version: 0 })
    if (name === 'ledger_list' || name === 'ledger_list_by_account') return Response.json({ items: [], total: 0, page: p.p_page, pageSize: 30, version: 0 })
    if (name === 'ledger_detail') return Response.json({ message: 'NOT_FOUND' }, { status: 404 })
    if ((name === 'ledger_create' || name === 'ledger_refund') && p.p_version === 0) return Response.json({ entryId: p.p_input.requestId, version: 1, deleted: false })
    throw new Error('unexpected synthetic RPC')
  })
  const token = (owner = accessOwner) => { authKv.add(owner); return testAssertion(owner, 'mcp@example.invalid') }
  const headers = (owner = accessOwner) => { authKv.add(owner); return testAccessHeaders(owner, 'mcp@example.invalid', origin) }
  const request = (path: string, init: RequestInit = {}) => app.request(new URL(path, origin).href, init, env)
  const browser = (path: string, body?: unknown, owner = accessOwner) => request(path, { method: body === undefined ? 'GET' : 'POST', headers: headers(owner), body: body === undefined ? undefined : JSON.stringify(body) })
  const mcp = (assertion?: string, name?: string, args?: object, suppliedOrigin?: string) => request('/api/agent/mcp', { method: 'POST', headers: {
    ...(assertion ? { 'Cf-Access-Jwt-Assertion': assertion } : {}), ...(suppliedOrigin ? { Origin: suppliedOrigin } : {}), 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
  }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: name ? 'tools/call' : 'tools/list', ...(name ? { params: { name, arguments: args ?? {} } } : {}) }) })
  return { env, authKv, businessCalls, commits, token, headers, request, browser, mcp, failDatabase: () => { databaseFailed = true }, setRpcGate: (gate: (name: string) => Promise<void>) => { rpcGate = gate } }
}
