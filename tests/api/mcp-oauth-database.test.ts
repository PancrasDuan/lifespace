import { afterEach, describe, expect, test, vi } from 'vitest'
import { oauthFixture, oauthOther, oauthOwner, oauthIssuer } from '../support/mcp-oauth'
import { mcpScopes } from '../../worker/mcp-oauth-config'
import { createMcpGrant } from '../../worker/mcp-grants'
import { randomBytes } from 'node:crypto'

const rpcUrl = process.env.LEDGER_LOCAL_RPC_URL
afterEach(() => vi.unstubAllGlobals())
describe.skipIf(!rpcUrl)('OAuth 使用真实隔离 PostgreSQL/PostgREST', () => {
  test('同意、code、owner、账单幂等、退款与撤销覆盖真实数据库', async () => {
    const f = oauthFixture(rpcUrl)
    const client = await f.client()
    const owner = await f.issue(client.clientId)
    const other = await f.issue(client.clientId, [mcpScopes[0]], oauthOther)
    const accountResponse = await f.browser('/api/ledger/accounts', { requestId: crypto.randomUUID(), name: 'OAuth 合成账户', balanceCents: 0 })
    expect(accountResponse.status).toBe(200)
    const { accountId } = await accountResponse.json() as { accountId: string }
    const args = { requestId: crypto.randomUUID(), direction: 'expense', amountCents: -1500, occurredAt: '2026-01-02T03:04:05Z', accountId, categoryCode: 'dining', note: 'OAuth 合成测试' }
    const first = await f.mcp(owner.access_token, 'create_ledger_entry', args)
    const created = await first.json() as { result: { structuredContent: { entryId: string; version: number } } }
    expect(created.result.structuredContent.entryId).toBeTruthy()
    const retry = await f.mcp(owner.access_token, 'create_ledger_entry', args)
    expect(await retry.json()).toEqual(created)
    const refund = await f.mcp(owner.access_token, 'create_ledger_refund', { id: created.result.structuredContent.entryId, requestId: crypto.randomUUID(), amountCents: 500, occurredAt: '2026-01-02T03:04:05Z', note: '合成退款' })
    expect(await refund.json()).toMatchObject({ result: { structuredContent: { entryId: expect.any(String) } } })
    const accounts = await f.mcp(owner.access_token, 'list_ledger_accounts')
    expect(await accounts.json()).toMatchObject({ result: { structuredContent: { accounts: expect.arrayContaining([expect.objectContaining({ id: accountId, balanceCents: -1000 })]) } } })
    const foreign = await f.mcp(other.access_token, 'list_ledger_accounts')
    expect(JSON.stringify(await foreign.json())).not.toContain(accountId)
    const list = await f.browser('/api/oauth/grants')
    const { grants } = await list.json() as { grants: { id: string; clientId: string }[] }
    const grant = grants.find(grant => grant.clientId === client.clientId)!
    expect(grant).toBeTruthy()
    expect((await f.browser('/api/oauth/grants/revoke', { id: grant.id }, oauthOther)).status).toBe(404)
    f.kv.ignoreDeletes = true
    expect((await f.browser('/api/oauth/grants/revoke', { id: grant.id })).status).toBe(200)
    expect((await f.mcp(owner.access_token)).status).toBe(401)
    expect((await f.tokenRequest({ grant_type: 'refresh_token', refresh_token: owner.refresh_token, client_id: client.clientId })).status).toBe(400)
    expect((await f.mcp(other.access_token)).status).toBe(200)
  })

  test('数据库原子阻止跨边缘 code 重放，并以撤销提交为新的解析边界', async () => {
    const f = oauthFixture(rpcUrl)
    const client = await f.client()
    const consent = await f.approve(client.clientId)
    const snapshot = new Map(f.kv.records)
    const params = { grant_type: 'authorization_code', code: consent.code, code_verifier: consent.verifier, client_id: client.clientId, redirect_uri: 'http://127.0.0.1:19234/callback', resource: oauthIssuer + '/api/agent/mcp' }
    expect((await f.tokenRequest(params)).status).toBe(200)
    f.kv.records = snapshot
    expect((await f.tokenRequest(params)).status).toBe(400)
    const [grant] = (await (await f.browser('/api/oauth/grants')).json() as { grants: { id: string }[] }).grants
    expect((await f.browser('/api/oauth/grants/revoke', { id: grant.id }, oauthOwner)).status).toBe(200)
    f.kv.records = new Map(snapshot)
    expect((await f.tokenRequest(params)).status).toBe(400)
  })

  test('撤销与在途调用并发：已通过检查的调用可完成，之后的新解析被主库拒绝', async () => {
    const f = oauthFixture(rpcUrl)
    const client = await f.client()
    const token = await f.issue(client.clientId, [mcpScopes[0]])
    const { grants } = await (await f.browser('/api/oauth/grants')).json() as { grants: { id: string; clientId: string }[] }
    const grant = grants.find(grant => grant.clientId === client.clientId)!
    let started!: () => void
    let release!: () => void
    const entered = new Promise<void>(resolve => { started = resolve })
    const hold = new Promise<void>(resolve => { release = resolve })
    f.setRpcGate(async name => { if (name === 'ledger_accounts_list') { started(); await hold } })
    const pending = f.mcp(token.access_token, 'list_ledger_accounts')
    await entered
    try {
      f.kv.ignoreDeletes = true
      expect((await f.browser('/api/oauth/grants/revoke', { id: grant.id })).status).toBe(200)
      expect((await f.mcp(token.access_token)).status).toBe(401)
    } finally { release() }
    expect((await pending).status).toBe(200)
  })

  test('长客户端元数据的60条授权仍可分页读取及撤销', async () => {
    const f = oauthFixture(rpcUrl)
    const ids = new Set<string>()
    for (let index = 0; index < 60; index++) {
      const id = crypto.randomUUID()
      ids.add(id)
      await createMcpGrant(f.env, { id, ownerId: oauthOwner, clientId: 'https://client.example.invalid/' + 'a'.repeat(2000), clientName: '界'.repeat(200), resource: oauthIssuer + '/api/agent/mcp', scopes: [mcpScopes[0]] }, randomBytes(32).toString('hex'))
    }
    let path = '/api/oauth/grants'
    const found = new Set<string>()
    for (let page = 0; page < 10; page++) {
      const response = await f.browser(path)
      expect(response.status).toBe(200)
      const body = await response.json() as { grants: { id: string }[]; nextCursor: { before: string; beforeId: string } | null }
      expect(body.grants.length).toBeLessThanOrEqual(20)
      for (const grant of body.grants) if (ids.has(grant.id)) found.add(grant.id)
      if (!body.nextCursor) break
      path = '/api/oauth/grants?' + new URLSearchParams(body.nextCursor)
    }
    expect(found.size).toBe(60)
    expect((await f.browser('/api/oauth/grants/revoke', { id: [...found].at(-1) })).status).toBe(200)
  })

  test('四项 scope 的授权可真实写入、读取与撤销', async () => {
    const f = oauthFixture(rpcUrl)
    const client = await f.client()
    const token = await f.issue(client.clientId, mcpScopes)
    expect(token.scope.split(' ').sort()).toEqual([...mcpScopes].sort())
    const { grants } = await (await f.browser('/api/oauth/grants')).json() as { grants: { id: string; clientId: string; scopes: string[] }[] }
    const grant = grants.find(grant => grant.clientId === client.clientId)!
    expect(grant.scopes.sort()).toEqual([...mcpScopes].sort())
    expect((await f.mcp(token.access_token)).status).toBe(200)
    expect((await f.browser('/api/oauth/grants/revoke', { id: grant.id })).status).toBe(200)
    expect((await f.mcp(token.access_token)).status).toBe(401)
  })

  test('旧三项授权对新读取工具返回 403，重新授权四项后可调用', async () => {
    const f = oauthFixture(rpcUrl)
    const client = await f.client()
    const oldToken = await f.issue(client.clientId, [mcpScopes[0], mcpScopes[2], mcpScopes[3]])
    expect((await f.mcp(oldToken.access_token, 'list_ledger_entries')).status).toBe(403)
    expect((await f.mcp(oldToken.access_token, 'get_ledger_entry', { id: crypto.randomUUID() })).status).toBe(403)
    const token = await f.issue(client.clientId, mcpScopes)
    expect((await f.mcp(token.access_token, 'list_ledger_entries')).status).toBe(200)
    expect(await (await f.mcp(token.access_token, 'get_ledger_entry', { id: crypto.randomUUID() })).json())
      .toMatchObject({ result: { isError: true, structuredContent: { error: { code: 'NOT_FOUND' } } } })
  })

  test('真实隔离数据库保留合法缩权、历史集合与刷新上限', async () => {
    const f = oauthFixture(rpcUrl)
    const client = await f.client()
    const token = await f.issue(client.clientId, [mcpScopes[0], mcpScopes[1]])
    const refreshed = await f.tokenRequest({ grant_type: 'refresh_token', refresh_token: token.refresh_token,
      client_id: client.clientId, scope: mcpScopes[0] })
    expect(refreshed.status).toBe(200)
    const narrowed = await refreshed.json() as { access_token: string; scope: string; refresh_token: string }
    expect(narrowed.scope).toBe(mcpScopes[0])
    expect((await f.mcp(narrowed.access_token, 'list_ledger_accounts')).status).toBe(200)
    expect((await f.mcp(narrowed.access_token, 'list_ledger_entries')).status).toBe(403)
    const { grants } = await (await f.browser('/api/oauth/grants')).json() as { grants: { clientId: string; scopes: string[]; scopeState: string }[] }
    expect(grants.find(grant => grant.clientId === client.clientId)).toMatchObject({ scopes: [mcpScopes[0], mcpScopes[1]], scopeState: 'recognized' })
    const again = await f.tokenRequest({ grant_type: 'refresh_token', refresh_token: narrowed.refresh_token, client_id: client.clientId })
    expect(again.status).toBe(200)
    expect((await again.json() as { scope: string }).scope).toBe([mcpScopes[0], mcpScopes[1]].join(' '))
  })

  test('结构预算内的未发布历史由真实 PostgREST 返回，分页和撤销不依赖业务枚举', async () => {
    const f = oauthFixture(rpcUrl)
    const ids = new Set<string>()
    const scopes = Array.from({ length: 32 }, (_, i) => 's' + String(i).padStart(2, '0') + 'x'.repeat(61))
    // Isolated fixture data represents unsupported historical scopes, not new
    // runtime permission names; no provider credential is issued for them.
    for (let index = 0; index < 21; index++) {
      const id = crypto.randomUUID()
      ids.add(id)
      const result = await fetch(new URL('/rpc/agent_oauth_grant_create', rpcUrl), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ p_id: id, p_owner: oauthOther, p_client: 'https://client.example.invalid/' + 'a'.repeat(2000),
          p_name: '😀'.repeat(200), p_resource: oauthIssuer + '/api/agent/mcp', p_scopes: scopes,
          p_consent_hash: randomBytes(32).toString('hex') }),
      })
      expect(result.status).toBe(200)
    }
    const found = new Set<string>()
    let path = '/api/oauth/grants'
    const first = [...ids][0]
    for (let page = 0; page < 10; page++) {
      const response = await f.browser(path, undefined, oauthOther)
      expect(response.status).toBe(200)
      const { grants, nextCursor } = await response.json() as { grants: { id: string; scopes: string[]; scopeState: string }[]; nextCursor: { before: string; beforeId: string } | null }
      for (const grant of grants) if (ids.has(grant.id)) {
        found.add(grant.id)
        expect(grant.scopes).toEqual(scopes)
        expect(grant.scopeState).toBe('unsupported')
      }
      if (!nextCursor) break
      path = '/api/oauth/grants?' + new URLSearchParams(nextCursor)
    }
    expect(found.size).toBe(ids.size)
    expect((await f.browser('/api/oauth/grants/revoke', { id: first })).status).toBe(404)
    expect((await f.browser('/api/oauth/grants/revoke', { id: first }, oauthOther)).status).toBe(200)
    expect((await f.browser('/api/oauth/grants/revoke', { id: first }, oauthOther)).status).toBe(200)
  })
})
