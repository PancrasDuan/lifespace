import { test, expect } from './authenticated-test'

test('focus recheck clears private UI on revoked Access session', async ({ page, context }) => {
  await page.goto('/finance')
  await context.route('**/api/auth/me', route => route.fulfill({ status: 401, contentType: 'text/html', body: 'Access required' }))
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(page.getByRole('button', { name: '继续登录' })).toBeVisible()
  await expect(page.locator('.finance-page')).toHaveCount(0)
})
test('old owner is sent with a business request and authentication rejection does not replay', async ({ context }) => {
  const page = await context.newPage()
  const owners: string[] = []
  await context.route('**/api/ledger/**', route => {
    owners.push(route.request().headers()['x-lifespace-owner'])
    return route.fulfill({ status: 401, contentType: 'text/html', body: 'Access required' })
  })
  // Raw navigation because the authentication rejection intentionally removes the page.
  await page.goto('/finance')
  await expect(page.getByRole('button', { name: '继续登录' })).toBeVisible()
  expect(owners.length).toBeGreaterThan(0)
  expect(new Set(owners)).toEqual(new Set(['00000000-0000-4000-8000-000000000001']))
  const count = owners.length
  await page.waitForTimeout(200)
  expect(owners.length).toBe(count)
})

test('old private view is hidden during a delayed recheck, without remounting the same account', async ({ page, context }) => {
  await page.goto('/finance')
  await page.evaluate(() => { document.querySelector('.finance-page')?.setAttribute('data-recheck-fixture', 'mounted') })
  let release = () => {}
  const pending = new Promise<void>(resolve => { release = resolve })
  await context.route('**/api/auth/me', async route => {
    await pending
    await route.fulfill({ json: { user: { id: '00000000-0000-4000-8000-000000000001', email: 'demo@example.com' } } })
  })
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(page.locator('.finance-page')).toBeHidden()
  await expect(page.getByRole('status').filter({ hasText: '正在确认访问资格' })).toBeVisible()
  release()
  await expect(page.locator('.finance-page')).toBeVisible()
  await expect(page.locator('.finance-page')).toHaveAttribute('data-recheck-fixture', 'mounted')
})

test('a newer focus supersedes a delayed identity check; stale result cannot re-allow the old owner', async ({ page, context }) => {
  await page.goto('/finance')
  let checks = 0, release = () => {}
  const pending = new Promise<void>(resolve => { release = resolve })
  await context.route('**/api/auth/me', async route => {
    const first = ++checks === 1
    if (first) await pending
    await route.fulfill({ json: { user: first ? { id: '00000000-0000-4000-8000-000000000001', email: 'demo@example.com' } : { id: '00000000-0000-4000-8000-000000000002', email: 'second@example.com' } } }).catch(() => {})
  })
  try {
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(() => checks).toBe(1)
    await expect(page.locator('.finance-page')).toBeHidden()
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(() => checks).toBeGreaterThanOrEqual(2)
    await expect(page.locator('.finance-page')).toBeVisible()
    release()
    await page.getByRole('button', { name: '账户菜单' }).click()
    await expect(page.getByRole('menu')).toContainText('second@example.com')
    await expect(page.getByRole('menu')).not.toContainText('demo@example.com')
  } finally { release() }
})

test('revalidation hides a native modal portal and its backdrop while preserving the same-owner draft', async ({ page, context }) => {
  const { recurringFixture } = await import('./adventure-recurring-fixture')
  await recurringFixture(context)
  await page.goto('/adventure')
  await page.getByRole('button', { name: '新建行动', exact: true }).click()
  const dialog = page.locator('dialog.recurring-dialog')
  await expect(dialog).toBeVisible()
  const field = dialog.getByLabel('任务名称')
  await field.fill('合成私有草稿')
  let release = () => {}
  const pending = new Promise<void>(resolve => { release = resolve })
  await context.route('**/api/auth/me', async route => {
    await pending
    await route.fulfill({ json: { user: { id: '00000000-0000-4000-8000-000000000001', email: 'demo@example.com' } } })
  })
  try {
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(dialog).toBeHidden()
    await expect.poll(() => dialog.evaluate(element => getComputedStyle(element, '::backdrop').visibility)).toBe('hidden')
    await page.keyboard.press('Escape')
    const cancelled = await dialog.evaluate(element => !element.dispatchEvent(new Event('cancel', { cancelable: true })))
    expect(cancelled).toBe(true)
    await expect(dialog).toHaveAttribute('open', '')
  } finally { release() }
  await expect(dialog).toBeVisible()
  await expect(field).toHaveValue('合成私有草稿')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('button', { name: '新建行动', exact: true })).toBeFocused()
})

test('revalidation suspends global modal dismissal without discarding an edit draft', async ({ page, context }) => {
  const { recurringFixture } = await import('./adventure-recurring-fixture')
  const fixture = await recurringFixture(context)
  await page.goto('/adventure')
  await page.locator('.today-task-record').filter({ hasText: '出门散步三十分钟' }).getByRole('button', { name: '编辑任务' }).click()
  const dialog = page.locator('.adventure-overlay .adventure-dialog')
  const field = dialog.getByLabel('任务名称', { exact: true })
  await field.fill('合成编辑草稿')
  let release = () => {}
  const pending = new Promise<void>(resolve => { release = resolve })
  await context.route('**/api/auth/me', async route => {
    await pending
    await route.fulfill({ json: { user: { id: '00000000-0000-4000-8000-000000000001', email: 'demo@example.com' } } })
  })
  try {
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(dialog).toBeHidden()
    await page.keyboard.press('Escape')
    await page.mouse.click(20, 20)
    await expect(dialog).toHaveCount(1)
  } finally { release() }
  await expect(dialog).toBeVisible()
  await expect(field).toHaveValue('合成编辑草稿')
  expect(fixture.envelopes).toEqual([])
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
})

test('a date-task request-origin rejection leaves the verified Adventure page available', async ({ page, context }) => {
  const { recurringFixture } = await import('./adventure-recurring-fixture')
  await recurringFixture(context)
  await page.route('**/api/adventure/date-tasks/list', route => route.fulfill({
    status: 403,
    json: { error: { code: 'REQUEST_ORIGIN_REJECTED', message: '请求来源校验失败，请刷新页面后重试。' } },
  }))
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/adventure')
  await expect(page.getByText('请求来源校验失败，请刷新页面后重试。', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '账户菜单' })).toBeVisible()
  await expect(page.getByText('暂时无法进入', { exact: true })).toHaveCount(0)
})
