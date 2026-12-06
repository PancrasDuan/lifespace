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
