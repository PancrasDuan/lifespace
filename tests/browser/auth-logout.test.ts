import { test, expect } from './authenticated-test'

test('logout clears private page and navigates to Access, not Supabase', async ({ page, context }) => {
  let logout = false
  await context.route('**/cdn-cgi/access/logout', route => { logout = true; return route.fulfill({ status: 200, contentType: 'text/html', body: '<p>Access logged out</p>' }) })
  await page.goto('/')
  await page.getByRole('button', { name: '账户菜单' }).click()
  await expect(page.getByText('退出 Access 可能影响其他应用会话。')).toBeVisible()
  await page.getByRole('menuitem', { name: '退出登录' }).click()
  await expect.poll(() => logout).toBe(true)
  await expect(page).toHaveURL(/\/cdn-cgi\/access\/logout$/)
  await expect(page.locator('.home-page')).toHaveCount(0)
})
