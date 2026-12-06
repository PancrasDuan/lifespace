import { test, expect } from '@playwright/test'

const owner = '00000000-0000-4000-8000-000000000001'
const user = { id: owner, email: 'demo@example.com' }
test.beforeEach(async ({ context }) => {
  await context.route('**/api/**', route => route.fulfill({ status: 503, json: { error: { code: 'SOURCE_UNAVAILABLE', message: '测试数据源未配置' } } }))
})
test('Access identity is verified before business UI; no browser bearer or old SDK config', async ({ page, context }) => {
  let release = () => {}
  const gate = new Promise<void>(resolve => { release = resolve })
  let checked = false
  const requests: string[] = []
  page.on('request', request => { if (request.url().includes('/api/')) requests.push(new URL(request.url()).pathname) })
  await context.route('**/api/auth/me', async route => {
    checked = true
    expect(route.request().headers()['authorization']).toBeUndefined()
    expect(route.request().headers()['x-requested-with']).toBe('XMLHttpRequest')
    await gate
    await route.fulfill({ json: { user } })
  })
  await page.goto('/')
  await expect.poll(() => checked).toBe(true)
  await expect(page.locator('.home-page')).toHaveCount(0)
  expect(requests).toEqual(['/api/auth/me'])
  release()
  await expect(page.locator('.home-page')).toBeVisible()
  expect(requests).not.toContain('/api/auth/config')
})
for (const [status, button] of [[401, '继续登录'], [403, '重试'], [503, '重试']] as const) {
  test(`Access identity ${status} refuses application data`, async ({ page, context }) => {
    let statusCode: number = status
    await context.route('**/api/auth/me', route => route.fulfill(statusCode === 200 ? { json: { user } } : { status: statusCode, json: {} }))
    await page.goto('/')
    await expect(page.getByRole('button', { name: button })).toBeVisible()
    await expect(page.locator('.home-page')).toHaveCount(0)
    await expect(page.locator('input[type=password]')).toHaveCount(0)
    statusCode = 200
    await page.getByRole('button', { name: button }).click()
    await expect(page.locator('.home-page')).toBeVisible()
  })
}
test('legacy SDK credential and recovery markers are removed; unrelated preferences are preserved', async ({ context, page }) => {
  await context.addInitScript(() => {
    localStorage.setItem('sb-zvdcjzjfhkjasikchceo-auth-token', 'retired-fixture')
    sessionStorage.setItem('lifespace.auth.resetPending', 'retired-fixture')
    localStorage.setItem('test-preference', 'keep')
  })
  await context.route('**/api/auth/me', route => route.fulfill({ json: { user } }))
  await page.goto('/')
  await expect(page.locator('.home-page')).toBeVisible()
  expect(await page.evaluate(() => [localStorage.getItem('sb-zvdcjzjfhkjasikchceo-auth-token'), sessionStorage.getItem('lifespace.auth.resetPending'), localStorage.getItem('test-preference')])).toEqual([null, null, 'keep'])
})
