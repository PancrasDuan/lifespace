import { expect, test } from './authenticated-test'

for (const width of [1440, 390, 952, 320]) {
  test('书签增改、筛选、跳转和确认删除 ' + width, async ({ page, context }) => {
    await page.setViewportSize({ width, height: 844 })
    const links = [
      {
        id: crypto.randomUUID(),
        revision: crypto.randomUUID(),
        title: '阅读清单',
        url: 'https://example.org/',
        tags: ['阅读'],
      },
    ]
    let lost = ''
    await context.route('https://example.com/**', (route) => route.fulfill({ body: 'demo' }))
    await page.route('**/api/bookmarks', async (route) => {
      const req = route.request()
      expect(req.headers()['x-lifespace-owner']).toBe('00000000-0000-4000-8000-000000000001')
      if (req.method() === 'GET') return route.fulfill({ json: links })
      const { requestId, change } = req.postDataJSON()
      if (change.action === 'create') {
        if (!lost) {
          links.unshift({ ...change, id: crypto.randomUUID(), revision: requestId })
          lost = requestId
          return route.abort()
        }
        expect(requestId).toBe(lost)
      } else {
        expect(change.id).toBe(links[0].id)
        expect(change.revision).toBe(links[0].revision)
        if (change.action === 'edit') links[0] = { ...change, revision: requestId }
        else if (change.action === 'delete') links.shift()
      }
      return route.fulfill({ json: { saved: true } })
    })
    const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
    await page.goto('/bookmarks')
    await click('新增书签')
    await page.getByLabel('网址').fill('https://example.com/')
    await page.getByLabel('名称').fill('示例网站')
    await page.getByLabel('标签', { exact: true }).fill('工具，参考')
    await page.keyboard.press('Enter')
    await click('重试原请求')
    await page.getByRole('link', { name: /示例网站/ }).waitFor()
    await page.evaluate(() => document.fonts.ready)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await page.screenshot({ path: '.cache/bookmarks/list-' + width + '.png' })
    await page.getByRole('group', { name: '按标签筛选' }).getByText('工具').click()
    await expect(page.getByText('阅读清单')).toHaveCount(0)
    const popup = context.waitForEvent('page')
    await page.getByRole('link', { name: /示例网站/ }).click()
    const tab = await popup
    await tab.waitForURL('https://example.com/')
    await tab.close()
    await click('编辑 示例网站')
    await page.screenshot({ path: '.cache/bookmarks/edit-' + width + '.png' })
    await page.getByLabel('名称').fill('新名称')
    await click('保存')
    await click('删除 新名称')
    await page.keyboard.press('Escape')
    await click('删除 新名称')
    await expect(page.getByRole('dialog')).toContainText('https://example.com/')
    await click('确认删除')
    await expect(page.getByText('阅读清单')).toBeVisible()
    await expect(page.getByText('新名称')).toHaveCount(0)
  })
}
