import { test, expect, type Page } from '@playwright/test'
import { registerHooks } from 'node:module'
import { adventureClientVersion, adventureClientVersionHeader } from '../../src/shared/adventure-client-version'
import { planningPageSchema, planningReceiptSchema } from '../../src/shared/adventure-planning'
import { isAdventureWrite } from '../support/adventure-actions'

const rpcUrl = process.env.ADVENTURE_LOCAL_RPC_URL
const ownerId = '00000000-0000-4000-8000-000000000008'
const dialog = (page: Page) => page.getByRole('dialog', { name: '编辑目标' }).or(page.getByRole('dialog', { name: '编辑任务' }))
const scopes = ['adventure:read', 'adventure:planning:write', 'adventure:completion:write']

test.describe('真实 MCP 修改与浏览器旧编辑草稿并发', () => {
  test.skip(!rpcUrl, '需要同一隔离 PostgreSQL/PostgREST 的 Adventure 与 OAuth schema')
  test.describe.configure({ timeout: 60_000 })
  for (const width of [1440, 390]) test(`${width}px：同目标/一次性/周期父、其他实体并发，旧草稿保留而不能覆盖`, async ({ page, context }) => {
    const local = new URL(rpcUrl!)
    expect(local.hostname).toBe('127.0.0.1')
    expect(local.protocol).toBe('http:')
    // Production OAuth library with the same WorkerEntrypoint stand-in as the
    // Vitest fixture; Node's browser-test host has no cloudflare:workers module.
    const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
      if (specifier === 'cloudflare:workers') return { url: 'data:text/javascript,export class WorkerEntrypoint {}', shortCircuit: true }
      return nextResolve(specifier, context)
    } })
    const globals = new Map<string, PropertyDescriptor | undefined>()
    try {
      const { createOAuthFixture } = await import('../support/mcp-oauth-fixture')
      const f = createOAuthFixture(rpcUrl, (name, value) => {
        globals.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
        Reflect.set(globalThis, name, value)
      })
      const token = (await f.issue((await f.client()).clientId, scopes, ownerId)).access_token
      const rest = (path: string, input?: unknown, clientVersion = adventureClientVersion) => f.request(path, { method: input === undefined ? 'GET' : 'POST', headers: {
        Authorization: `Bearer ${f.browserToken(ownerId)}`, 'Content-Type': 'application/json', [adventureClientVersionHeader]: clientVersion,
      }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) })
      const snapshot = async () => { const response = await rest('/api/adventure'); expect(response.status).toBe(200); return planningPageSchema.parse(await response.json()) }
      const today = (await snapshot()).today
      const mcp = async (name: string, payload: object) => {
        const input = { requestId: crypto.randomUUID(), expectedVersion: (await snapshot()).version, ...payload }
        const response = await f.mcp(token, name, input)
        expect(response.status).toBe(200)
        const { result } = await response.json() as { result: { isError?: boolean; structuredContent: unknown } }
        expect(result.isError, JSON.stringify(result.structuredContent)).toBeUndefined()
        return planningReceiptSchema.parse(result.structuredContent)
      }
      const prefix = `并发${width}`
      const goalTitle = `${prefix}目标`, onceTitle = `${prefix}一次性`, recurringTitle = `${prefix}周期`
      const standards = ['标准']
      const goalId = (await mcp('create_adventure_goal', { title: goalTitle, standards })).result.entityId
      const onceId = (await mcp('create_adventure_task', { title: onceTitle, description: '旧说明', plannedOn: today, destination: '' })).result.entityId
      const recurringId = (await mcp('create_adventure_recurring_task', { title: recurringTitle, description: '旧周期说明', requiredCount: 5, periodType: 'week', startOn: today, destination: goalId, today })).result.entityId
      await context.route(/\/api\/(?!auth\/)/, route => route.fulfill({ status: 503, json: { error: { code: 'SOURCE_UNAVAILABLE', message: '未配置此合成数据源' } } }))
      const user = { id: ownerId, email: 'oauth@example.invalid', aud: 'authenticated', role: 'authenticated', email_confirmed_at: '2026-10-11', app_metadata: {}, user_metadata: {}, created_at: '2026-10-11' }
      await context.addInitScript(({ user }) => localStorage.setItem('sb-auth-test-auth-token', JSON.stringify({ access_token: 'test-access-token', refresh_token: 'test-refresh-token', token_type: 'bearer', expires_at: 4102444800, user })), { user })
      await context.route('**/api/auth/config', route => route.fulfill({ json: { url: 'https://auth-test.supabase.co', publishableKey: 'sb_publishable_test-only' } }))
      await context.route('**/api/auth/me', route => route.fulfill({ json: { user: { id: user.id, email: user.email } } }))
      await context.route('https://auth-test.supabase.co/**', route => route.fulfill({ status: 400, json: {} }))
      const webWrites: { status: number; body: unknown }[] = []
      await context.route('**/api/adventure**', async route => {
        const request = route.request(), url = new URL(request.url())
        const body = request.method() === 'POST' ? request.postDataJSON() : undefined
        const response = await rest(url.pathname + url.search, body, request.headers()[adventureClientVersionHeader.toLowerCase()] ?? '')
        if (isAdventureWrite(url.pathname)) webWrites.push({ status: response.status, body })
        await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() })
      })
      await page.setViewportSize({ width, height: width === 1440 ? 1000 : 844 })
      await page.goto('/adventure?view=planning')
      async function openGoal(title: string) {
        const row = page.getByRole('row').filter({ hasText: title })
        await row.getByRole('button', { name: `变更目标 ${title}`, exact: true }).click()
        await expect(page.getByLabel('目标名称')).toHaveValue(title)
      }
      async function openOnce(title: string) {
        await page.getByRole('article', { name: `任务：${title}`, exact: true }).getByRole('button', { name: '编辑任务', exact: true }).click()
        await expect(page.getByLabel('任务名称', { exact: true })).toHaveValue(title)
      }
      async function openRecurring(title: string) {
        await page.getByRole('button', { name: title, exact: true }).click()
        await page.getByRole('dialog').getByRole('button', { name: '编辑任务', exact: true }).click()
        await expect(page.getByLabel('任务名称', { exact: true })).toHaveValue(title)
      }
      async function conflict(button: string, field: string, draft: string) {
        const n = webWrites.length
        await dialog(page).getByRole('button', { name: button, exact: true }).click()
        await expect(dialog(page).getByText(/草稿已保留/)).toBeVisible()
        await expect(dialog(page).getByLabel(field, { exact: true })).toHaveValue(draft)
        await expect(dialog(page).getByRole('button', { name: button, exact: true })).toBeDisabled()
        expect(webWrites).toHaveLength(n + 1)
        expect(webWrites.at(-1)?.status).toBe(409)
        // Even a programmatic submission of this stale form cannot rebase it.
        await dialog(page).locator('form').evaluate((form: HTMLFormElement) => form.requestSubmit())
        expect(webWrites).toHaveLength(n + 1)
        await dialog(page).getByRole('button', { name: '取消', exact: true }).click()
      }
      await openGoal(goalTitle)
      await page.getByLabel('目标名称').fill('网页旧目标草稿')
      await mcp('edit_adventure_goal', { id: goalId, title: `${goalTitle}新`, standards: ['MCP 新标准'] })
      await conflict('保存目标', '目标名称', '网页旧目标草稿')
      await openGoal(`${goalTitle}新`)
      await expect(page.getByRole('textbox', { name: '完成标准 1', exact: true })).toHaveValue('MCP 新标准')
      await dialog(page).getByRole('button', { name: '取消', exact: true }).click()
      await page.getByRole('button', { name: '今日聚焦', exact: true }).click()
      await openOnce(onceTitle)
      await expect(page.getByRole('combobox', { name: '任务归属' })).toBeVisible()
      await expect(dialog(page).getByRole('button', { name: '保存任务' })).toBeEnabled()
      await page.getByLabel('任务名称', { exact: true }).fill('网页旧一次性草稿')
      await mcp('edit_adventure_task', { id: onceId, title: `${onceTitle}新`, description: 'MCP 一次性新说明', plannedOn: today, destination: '' })
      await conflict('保存任务', '任务名称', '网页旧一次性草稿')
      await openOnce(`${onceTitle}新`)
      await expect(page.getByLabel('任务说明', { exact: true })).toHaveValue('MCP 一次性新说明')
      await expect(dialog(page).getByRole('button', { name: '保存任务' })).toBeEnabled()
      await page.getByLabel('任务说明', { exact: true }).fill('其他实体改变时的网页草稿')
      await mcp('edit_adventure_goal', { id: goalId, title: `${goalTitle}再更新`, standards: ['MCP 新标准'] })
      await conflict('保存任务', '任务说明', '其他实体改变时的网页草稿')
      await openOnce(`${onceTitle}新`)
      await expect(page.getByLabel('任务说明', { exact: true })).toHaveValue('MCP 一次性新说明')
      await dialog(page).getByRole('button', { name: '取消', exact: true }).click()
      await openRecurring(recurringTitle)
      await expect(dialog(page).getByRole('button', { name: '保存任务' })).toBeEnabled()
      await page.getByLabel('任务名称', { exact: true }).fill('网页旧周期草稿')
      await mcp('edit_adventure_recurring_task', { id: recurringId, title: `${recurringTitle}新`, description: 'MCP 周期新说明', requiredCount: 7, today })
      await conflict('保存任务', '任务名称', '网页旧周期草稿')
      await openRecurring(`${recurringTitle}新`)
      await expect(page.getByLabel('每期次数')).toHaveValue('7')
      await expect(page.getByRole('textbox', { name: '任务说明', exact: true })).toHaveValue('MCP 周期新说明')
      await page.getByRole('textbox', { name: '任务说明', exact: true }).fill('看过新事实后主动编辑')
      await dialog(page).getByRole('button', { name: '保存任务' }).click()
      await expect(dialog(page)).toHaveCount(0)
      expect(webWrites.at(-1)?.status).toBe(200)
      const current = await snapshot()
      const parent = await f.mcp(token, 'get_adventure_recurring_task', { expectedVersion: current.version, today, id: recurringId })
      expect(await parent.json()).toMatchObject({ result: { structuredContent: { parent: { title: `${recurringTitle}新`, description: '看过新事实后主动编辑', requiredCount: 7 } } } })
      expect(current.goals.find(goal => goal.id === goalId)).toMatchObject({ title: `${goalTitle}再更新`, standards: ['MCP 新标准'] })
      expect(current.tasks.find(task => task.id === onceId)).toMatchObject({ title: `${onceTitle}新`, description: 'MCP 一次性新说明' })
    } finally {
      for (const [name, descriptor] of globals) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor); else Reflect.deleteProperty(globalThis, name)
      }
      hooks.deregister()
    }
  })
})
