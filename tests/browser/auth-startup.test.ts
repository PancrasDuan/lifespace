import { test, expect } from '@playwright/test'

test('an unexpected login HTML response never becomes a verified application', async ({ page, context }) => {
  await context.route('**/api/auth/me', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Access login</h1>' }))
  await page.goto('/')
  await expect(page.locator('.home-page')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '重试' })).toBeVisible()
})
