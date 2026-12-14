import { afterEach, expect, test, vi } from 'vitest'
import { accessFixture } from '../support/mcp-access'

afterEach(() => vi.unstubAllGlobals())

const retired = [
  'list_adventure_goals',
  'get_adventure_goal',
  'list_adventure_date_tasks',
  'list_adventure_recurring_tasks',
  'get_adventure_recurring_task',
  'create_adventure_goal',
  'edit_adventure_goal',
  'create_adventure_task',
  'edit_adventure_task',
  'complete_adventure_task',
  'create_adventure_recurring_task',
  'edit_adventure_recurring_task',
  'record_adventure_recurring_completion',
]

test.each(retired)('旧客户端调用 %s 返回 Unknown tool，不触发业务 RPC', async name => {
  const fixture = accessFixture()
  const response = await fixture.mcp(fixture.token(), name)
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'Unknown tool' } })
  expect(fixture.businessCalls).toHaveLength(0)
})

test('MCP 请求封套精确字节边界：16384 接收，16385 拒绝且不调用 RPC', async () => {
  const fixture = accessFixture(), token = fixture.token()
  const body = JSON.stringify({ jsonrpc: '2.0', id: 'limit', method: 'tools/call', params: { name: 'list_ledger_accounts', arguments: {} } })
  const padded = body + ' '.repeat(16384 - new TextEncoder().encode(body).length)
  const send = (raw: string) => fixture.request('/api/agent/mcp', { method: 'POST', body: raw, headers: { 'Cf-Access-Jwt-Assertion': token, Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' } })
  expect(await (await send(padded)).json()).toMatchObject({ result: { structuredContent: { accounts: [] } } })
  expect((await send(padded + ' ')).status).toBe(400)
  expect(fixture.businessCalls).toHaveLength(1)
})
