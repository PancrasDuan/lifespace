import { test, expect } from './authenticated-test'
import { fixture } from '../fixtures/token'

for (const width of [1440, 952, 390, 320])
  test('Token 看板 ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    let calls = 0
    await page.route('**/api/token/raw', (route) => {
      calls++
      return route.fulfill({ json: fixture() })
    })
    await page.goto('/token')
    const board = page.locator('.td')
    await expect(board.getByText('总 Token 用量')).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    expect(
      await board
        .locator('section')
        .evaluateAll((nodes) =>
          nodes.filter((n) => n.scrollWidth > n.clientWidth + 1).map((n) => n.textContent?.slice(0, 15)),
        ),
    ).toEqual([])
    await page.screenshot({ path: '.cache/token-' + width + '.png', fullPage: true })
    const slider = board.getByRole('slider')
    await slider.press('ArrowLeft')
    await expect(slider).toHaveAttribute('aria-valuetext', /12-17/)
    const calendar = board.locator('.calendar button').last()
    await calendar.click()
    await calendar.press('ArrowUp')
    await expect(slider).toHaveAttribute('aria-valuetext', /12-24/)
    await board.getByRole('button', { name: '前一天' }).click()
    await expect(slider).toHaveAttribute('aria-valuetext', /12-23/)
    if (width <= 390) expect((await calendar.boundingBox())!.width).toBeGreaterThanOrEqual(24)
    await board.locator('.calendar button').first().click()
    await expect(slider).toHaveAttribute('aria-valuetext', /01-01/)
    expect((await slider.locator('div').first().boundingBox())!.width).toBeGreaterThanOrEqual(24)
    await board.getByText('重置', { exact: true }).click()
    await board.getByText('查看全部 9 个').click()
    await board.getByRole('dialog').getByRole('button').last().click()
    await expect(board.getByLabel('模型', { exact: true })).not.toHaveValue('')
    await board.getByText('重置', { exact: true }).click()
    await board.getByLabel('模型', { exact: true }).selectOption('gpt-1')
    await expect(board.getByLabel('Agent', { exact: true }).locator('option')).toHaveCount(2)
    await board.getByLabel('设备', { exact: true }).selectOption('machine-1')
    await board.getByRole('button', { name: '今天', exact: true }).click()
    await expect(board.getByText(/当前筛选无匹配记录/)).toBeVisible()
    await board.getByText('重置筛选').click()
    await board.getByRole('button', { name: '全部', exact: true }).click()
    await expect(board.getByText(/相比上一周期/)).toHaveCount(0)
    const open = board.getByRole('button', { name: '展开明细' })
    await expect(open).toHaveAttribute('aria-expanded', 'false')
    await open.click()
    await board.locator('.detail button').first().click()
    await expect(board.getByRole('table')).toBeVisible()
    expect(calls).toBe(1)
  })
test('读取失败重试与无数据', async ({ page }) => {
  let failed = false
  await page.route('**/api/token/raw', (route) => {
    if (!failed) {
      failed = true
      return route.fulfill({ status: 503, json: { error: { code: 'TOKEN_UNAVAILABLE' } } })
    }
    return route.fulfill({ json: { ...fixture(), dailyClients: [] } })
  })
  await page.goto('/token')
  await page.getByText('重试').click()
  await expect(page.getByText(/暂无用量记录/)).toBeVisible()
})
