import { expect, test } from '@playwright/test'
import { mcpScopes } from '../../src/shared/mcp-oauth'

const user = { id: '00000000-0000-4000-8000-000000000001', email: 'demo@example.com', aud: 'authenticated', role: 'authenticated', email_confirmed_at: '2026-10-11', app_metadata: {}, user_metadata: {}, created_at: '2026-10-11' }
const details = { clientName: 'Codex', clientDomain: 'client.example.invalid', redirectHost: '127.0.0.1', redirectIsLoopback: true, scope: [mcpScopes[0]] }
test.beforeEach(async ({ page }) => {
  await page.addInitScript(({ user }) => localStorage.setItem('sb-auth-test-auth-token', JSON.stringify({ access_token: 'test-access-token', refresh_token: 'test-refresh-token', token_type: 'bearer', expires_at: 4102444800, user })), { user })
  await page.route('**/api/auth/config', route => route.fulfill({ json: { url: 'https://auth-test.supabase.co', publishableKey: 'sb_publishable_test-only' } }))
  await page.route('**/api/auth/me', route => route.fulfill({ json: { user: { id: user.id, email: user.email } } }))
  await page.route('https://auth-test.supabase.co/**', route => route.fulfill({ status: 400, json: {} }))
  await page.route('**/api/oauth/consent/start', route => route.fulfill({ json: { handle: 'synthetic-consent-handle', details } }))
})

for (const width of [1440, 390]) {
  test(`${width}px 同意页默认空选、键盘选择、全选与取消全选、明确提交`, async ({ page }) => {
    await page.setViewportSize({ width, height: 980 })
    let submitted: { decision: string; scopes: string[] } | undefined
    let submissions = 0
    await page.route('**/api/oauth/consent/finish', async route => {
      submitted = route.request().postDataJSON()
      submissions++
      await route.fulfill({ json: { redirectTo: 'https://client.example.invalid/callback?code=synthetic-code' } })
    })
    await page.route('https://client.example.invalid/callback**', route => route.fulfill({ body: '已返回合成客户端' }))
    await page.goto('/oauth/authorize?client_id=synthetic')
    await expect(page.getByRole('heading', { name: '授权访问 LifeSpace' })).toBeVisible()
    await expect(page).toHaveTitle('客户端授权 · LifeSpace')
    const authorization = page.locator('.mcp-authorization')
    await expect(authorization).not.toContainText('Codex')
    await expect(authorization).not.toContainText('client.example.invalid')
    await expect(authorization).not.toContainText('127.0.0.1')
    await expect(authorization.locator('a')).toHaveCount(0)
    const approve = page.getByRole('button', { name: '授权所选权限' })
    const selectionToggle = page.getByRole('button', { name: /^(全选|取消全选)$/ })
    await expect(page.getByRole('checkbox')).toHaveCount(7)
    await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(0)
    await expect(page.getByText('已选 0 项权限', { exact: true })).toBeVisible()
    await expect(approve).toHaveAttribute('disabled', '')
    await page.screenshot({ path: `.cache/mcp-consent-empty-${width}.png`, fullPage: true })
    for (const label of ['读取人生冒险', '新建与编辑人生冒险', '登记人生冒险完成']) await expect(page.getByRole('checkbox', { name: label })).not.toBeChecked()
    const read = page.getByRole('checkbox', { name: '读取交易账户' })
    await read.focus()
    await page.keyboard.press('Space')
    await expect(read).toBeChecked()
    await expect(page.getByText('已选 1 项权限', { exact: true })).toBeVisible()
    await expect(approve).toBeEnabled()
    await page.keyboard.press('Space')
    await expect(page.getByText('已选 0 项权限', { exact: true })).toBeVisible()
    await expect(approve).toBeDisabled()
    // Native disabled blocks clicks; a forced form submission still hits the defensive guard.
    await page.locator('.mcp-authorization form').evaluate((form: HTMLFormElement) => form.requestSubmit())
    await expect(page.getByRole('alert')).toContainText('至少选择一项权限')
    await expect(page.getByRole('alert')).toBeFocused()
    expect(submissions).toBe(0)
    await selectionToggle.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(7)
    await expect(page.getByText('已选 7 项权限', { exact: true })).toBeVisible()
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(approve).toBeEnabled()
    await expect(selectionToggle).toHaveText('取消全选')
    await page.keyboard.press('Space')
    await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(0)
    await expect(page.getByText('已选 0 项权限', { exact: true })).toBeVisible()
    await expect(approve).toBeDisabled()
    await expect(selectionToggle).toHaveText('全选')
    expect(submissions).toBe(0)
    await selectionToggle.click()
    await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(7)
    await expect(page.getByText('已选 7 项权限', { exact: true })).toBeVisible()
    expect(submissions).toBe(0)
    await page.screenshot({ path: `.cache/mcp-consent-all-${width}.png`, fullPage: true })
    await read.uncheck()
    await expect(selectionToggle).toHaveText('全选')
    await selectionToggle.click()
    await expect(read).toBeChecked()
    await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(7)
    expect(submissions).toBe(0)
    await read.uncheck()
    await page.getByRole('checkbox', { name: '新建收支流水' }).uncheck()
    await page.getByRole('checkbox', { name: '登记退款' }).uncheck()
    for (const label of ['读取人生冒险', '新建与编辑人生冒险', '登记人生冒险完成']) await page.getByRole('checkbox', { name: label }).uncheck()
    await expect(page.getByText('已选 1 项权限', { exact: true })).toBeVisible()
    await page.screenshot({ path: `.cache/mcp-consent-${width}.png`, fullPage: true })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await approve.click()
    await expect(page).toHaveURL(/client\.example\.invalid\/callback/)
    expect(submitted).toMatchObject({ decision: 'approve', scopes: [mcpScopes[1]] })
    expect(submissions).toBe(1)
  })

  test(`${width}px 提交中锁定全部操作、防重复提交并从失败恢复`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    let submissions = 0
    let release: () => void = () => {}
    const pendingResponse = new Promise<void>(resolve => { release = resolve })
    await page.route('**/api/oauth/consent/finish', async route => {
      submissions++
      expect(route.request().postDataJSON()).toMatchObject({ decision: 'approve', scopes: mcpScopes })
      await pendingResponse
      await route.fulfill({ status: 503, json: { error: { message: '暂时无法连接，请稍后重试' } } })
    })
    await page.goto('/oauth/authorize')
    const selectionToggle = page.getByRole('button', { name: /^(全选|取消全选)$/ })
    await selectionToggle.click()
    await page.getByRole('button', { name: '授权所选权限' }).click()
    await expect(page.getByRole('button', { name: '正在处理…' })).toBeDisabled()
    await expect(selectionToggle).toHaveText('取消全选')
    await expect(selectionToggle).toBeDisabled()
    await expect(page.getByRole('button', { name: '拒绝授权' })).toBeDisabled()
    for (const checkbox of await page.getByRole('checkbox').all()) await expect(checkbox).toBeDisabled()
    await page.locator('.mcp-authorization form').evaluate((form: HTMLFormElement) => { form.requestSubmit(); form.requestSubmit() })
    await expect(page.getByText('已选 7 项权限', { exact: true })).toBeVisible()
    expect(submissions).toBe(1)
    release()
    await expect(page.getByRole('alert')).toBeFocused()
    await expect(page.getByRole('alert')).toBeInViewport()
    await expect(selectionToggle).toBeEnabled()
    await expect(page.getByRole('button', { name: '授权所选权限' })).toBeEnabled()
    await expect(page.getByRole('button', { name: '拒绝授权' })).toBeEnabled()
    for (const checkbox of await page.getByRole('checkbox').all()) await checkbox.uncheck()
    await expect(page.getByRole('button', { name: '授权所选权限' })).toBeDisabled()
    await selectionToggle.click()
    await page.getByRole('button', { name: '授权所选权限' }).click()
    await expect(page.getByRole('alert')).toBeFocused()
    expect(submissions).toBe(2)
  })
}

for (const width of [1440, 390]) test(`${width}px 空选可独立拒绝；客户端资料不出现在授权表单`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 })
  await page.route('**/api/oauth/consent/start', route => route.fulfill({ json: { handle: 'synthetic', details: { ...details, clientName: '<img src=x onerror=alert(1)>', clientDomain: undefined } } }))
  let submitted: { decision: string; scopes: string[] } | undefined
  await page.route('**/api/oauth/consent/finish', route => { submitted = route.request().postDataJSON(); return route.fulfill({ status: 400, json: { error: { message: '授权页面已失效，请从客户端重新连接' } } }) })
  await page.goto('/oauth/authorize')
  await expect(page.locator('.mcp-authorization')).not.toContainText('<img src=x onerror=alert(1)>')
  await expect(page.locator('.mcp-authorization img')).toHaveCount(0)
  await page.getByRole('button', { name: '拒绝授权' }).click()
  await expect(page.getByRole('alert')).toContainText('授权页面已失效')
  await expect(page.getByRole('alert')).toBeFocused()
  expect(submitted).toMatchObject({ decision: 'deny', scopes: [] })
})

for (const width of [1440, 390]) test(`${width}px 授权管理以权限、时间和状态区分记录并确认撤销`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 })
  const grant = { id: '00000000-0000-4000-8000-000000000002', clientId: 'https://client.example.invalid/metadata.json', clientName: 'Codex', scopes: mcpScopes, scopeState: 'recognized', createdAt: '2026-11-14T00:00:00Z', expiresAt: '2099-01-01T00:00:00Z', revokedAt: null }
  const second = { ...grant, scopes: mcpScopes.slice(0, 4), id: '00000000-0000-4000-8000-000000000003', clientName: '另一个 MCP 客户端', createdAt: '2026-11-14T00:10:00Z' }
  await page.route('**/api/oauth/grants', route => route.fulfill({ json: { grants: [grant, second], nextCursor: null } }))
  let revoked = ''
  await page.route('**/api/oauth/grants/revoke', route => { revoked = route.request().postDataJSON().id; return route.fulfill({ json: { revoked: true } }) })
  await page.goto('/oauth/grants')
  await expect(page.getByRole('heading', { name: '客户端授权' })).toBeVisible()
  const panel = page.locator('.mcp-authorization')
  await expect(panel).not.toContainText('Codex')
  await expect(panel).not.toContainText('另一个 MCP 客户端')
  await expect(panel).not.toContainText('client.example.invalid')
  await expect(panel.locator('a')).toHaveCount(0)
  const records = page.locator('.mcp-grants > li')
  await expect(records.nth(0)).toContainText('已授权')
  await expect(records.nth(1)).toContainText('已授权')
  for (const label of ['读取人生冒险', '新建与编辑人生冒险', '登记人生冒险完成']) {
    await expect(records.nth(0)).toContainText(label)
    await expect(records.nth(1)).not.toContainText(label)
  }
  const revokeFirst = records.nth(0).getByRole('button', { name: /^撤销授权/ })
  await revokeFirst.click()
  await expect(page.getByRole('button', { name: '确认撤销' })).toBeFocused()
  await page.getByRole('button', { name: '保留授权' }).click()
  await expect(revokeFirst).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('button', { name: '确认撤销' })).toBeFocused()
  await page.getByRole('button', { name: '确认撤销' }).click()
  await expect(page.getByRole('status')).toContainText('授权已撤销')
  await expect(page.getByRole('status')).toBeFocused()
  expect(revoked).toBe(grant.id)
  await expect(revokeFirst).toHaveCount(0)
  const revokeSecond = records.nth(1).getByRole('button', { name: /^撤销授权/ })
  await revokeSecond.click()
  await page.getByRole('button', { name: '保留授权' }).click()
  await expect(revokeSecond).toBeFocused()
  await page.screenshot({ path: `.cache/mcp-grants-${width}.png`, fullPage: true })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('授权管理空状态、加载失败和撤销失败均可恢复', async ({ page }) => {
  let failed = true
  await page.route('**/api/oauth/grants', route => route.fulfill(failed ? { status: 503, json: {} } : { json: { grants: [], nextCursor: null } }))
  await page.goto('/oauth/grants')
  await expect(page.getByRole('alert')).toContainText('暂时无法读取授权')
  failed = false
  await page.getByRole('button', { name: '刷新授权' }).click()
  await expect(page.getByText('暂无客户端授权', { exact: true })).toBeVisible()
  await page.route('**/api/oauth/grants', route => route.fulfill({ json: { grants: [{ id: '00000000-0000-4000-8000-000000000002', clientId: 'client-test', clientName: 'Codex', scopes: [mcpScopes[0]], scopeState: 'recognized', createdAt: '2026-11-14T00:00:00Z', expiresAt: '2099-01-01T00:00:00Z', revokedAt: null }], nextCursor: null } }))
  let revokeFails = true
  await page.route('**/api/oauth/grants/revoke', route => route.fulfill(revokeFails ? { status: 503, json: {} } : { json: { revoked: true } }))
  await page.reload()
  await page.getByRole('button', { name: /^撤销授权/ }).click()
  await page.getByRole('button', { name: '确认撤销' }).click()
  await expect(page.getByRole('alert')).toContainText('撤销结果未确认')
  await expect(page.getByRole('alert')).toBeFocused()
  revokeFails = false
  await page.getByRole('button', { name: '确认撤销' }).click()
  await expect(page.getByRole('status')).toBeFocused()
  await expect(page.getByRole('status')).toContainText('授权已撤销')
})

for (const width of [1440, 390]) test(`${width}px 异常历史独立展示、保守状态、仍可撤销`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 })
  const grant = { id: '00000000-0000-4000-8000-000000000002', clientId: 'synthetic-client', clientName: 'Synthetic', scopes: [mcpScopes[0]], scopeState: 'recognized', createdAt: '2026-11-14T00:00:00Z', expiresAt: '2099-01-01T00:00:00Z', revokedAt: null }
  const unsupported = { ...grant, id: '00000000-0000-4000-8000-000000000003', scopes: [mcpScopes[0], 'synthetic:scope'], scopeState: 'unsupported' }
  const missingState = { ...grant, id: '00000000-0000-4000-8000-000000000004', scopeState: undefined }
  const expired = { ...unsupported, id: '00000000-0000-4000-8000-000000000005', expiresAt: '2026-01-01T00:00:00Z' }
  await page.route('**/api/oauth/grants', route => route.fulfill({ json: { grants: [grant, unsupported, missingState, expired], nextCursor: null } }))
  let revoked = ''
  await page.route('**/api/oauth/grants/revoke', route => {
    revoked = route.request().postDataJSON().id
    return route.fulfill({ json: { revoked: true } })
  })
  await page.goto('/oauth/grants')
  const records = page.locator('.mcp-grants > li')
  await expect(records).toHaveCount(4)
  await expect(records.nth(0)).toContainText('已授权')
  await expect(records.nth(1)).toContainText('暂不可用')
  await expect(records.nth(1)).toContainText('包含当前版本不支持或异常的权限')
  await expect(records.nth(2)).toContainText('待核对')
  await expect(records.nth(2)).toContainText('请刷新页面核对')
  await expect(records.nth(3)).toContainText('已到期')
  await expect(records.nth(3).getByRole('button', { name: /^撤销授权/ })).toHaveCount(0)
  await expect(records.nth(1)).not.toContainText('synthetic:scope')
  await records.nth(1).getByRole('button', { name: /^撤销授权/ }).click()
  await expect(page.getByRole('button', { name: '确认撤销' })).toBeFocused()
  await page.getByRole('button', { name: '确认撤销' }).click()
  await expect(records.nth(1)).toContainText('已撤销')
  expect(revoked).toBe(unsupported.id)
  await expect(records.nth(0)).toContainText('已授权')
})

for (const decision of ['授权所选权限', '拒绝授权']) test(`手机异步${decision}失败后聚焦可见错误并允许重新操作`, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.route('**/api/oauth/consent/finish', async route => {
    await new Promise(resolve => setTimeout(resolve, 100))
    await route.fulfill({ status: 400, json: { error: { message: '授权页面已失效，请从客户端重新连接' } } })
  })
  await page.goto('/oauth/authorize')
  if (decision === '授权所选权限') await page.getByRole('checkbox', { name: '读取交易账户' }).check()
  await page.getByRole('button', { name: decision }).click()
  await expect(page.getByRole('alert')).toBeFocused()
  await expect(page.getByRole('alert')).toBeInViewport()
  await expect(page.getByRole('button', { name: decision })).toBeEnabled()
})
