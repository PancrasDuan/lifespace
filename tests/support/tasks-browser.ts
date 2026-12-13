import { chromium } from 'playwright'
import { expect } from 'vitest'
import type { Workspace } from '../../src/tasks/data'

export async function verifyTasksBrowser(
  owner: string,
  send: (action?: string, body?: object) => Promise<Response>,
  read: () => Promise<Workspace>,
) {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE })
  try {
    const page = await browser.newPage({ timezoneId: 'Asia/Shanghai' })
    page.setDefaultTimeout(5000)
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    let loseResponse = false
    await page.route('**/*', async (route) => {
      const req = route.request(),
        { origin, pathname } = new URL(req.url())
      if (origin !== 'http://localhost') return route.abort()
      if (pathname === '/api/auth/me') return route.fulfill({ json: { user: { id: owner, email: 'demo@example.com' } } })
      if (pathname.startsWith('/api/tasks')) {
        expect(req.headers()['x-lifespace-owner']).toBe(owner)
        const response = await send(pathname.split('/')[3], req.postData() ? req.postDataJSON() : undefined)
        if (loseResponse && req.method() === 'POST') {
          loseResponse = false
          return route.abort()
        }
        return route.fulfill({ status: response.status, json: await response.json() })
      }
      if (pathname === '/tasks') return route.fulfill({ path: 'dist/client/index.html' })
      if (!/^\/(assets\/|favicon\.)/.test(pathname)) return route.abort()
      return route.fulfill({ path: 'dist/client' + pathname })
    })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const click = (name: string) => button(name).click()
    try {
      await page.goto('http://localhost/tasks')
      await click('添加一次性任务')
      await page.getByLabel('快速添加任务').fill('取预约的书')
      loseResponse = true
      await page.keyboard.press('Enter')
      await click('核对原请求')
      await button('完成取预约的书').waitFor()
      expect((await read()).items.filter((i) => i.title === '取预约的书')).toHaveLength(1)
      await page.reload()
      await click('完成取预约的书')
      await page.locator('.completed .row').filter({ hasText: '取预约的书' }).waitFor({ state: 'attached' })
      await click('全部任务')
      await click('已完成')
      await page.getByText('取预约的书', { exact: true }).first().click()
      await page.locator('dialog').getByText('撤销', { exact: true }).click()
      await page.waitForFunction(() => !document.querySelector('dialog[open]'))
      await click('今天')
      await button('完成取预约的书').waitFor()
      for (const width of [1440, 390, 952, 320]) {
        await page.setViewportSize({ width, height: width > 700 ? 960 : 844 })
        const shot = (name: string) => page.screenshot({ path: '.cache/tasks/' + name + '-' + width + '.png' })
        await page.evaluate(() => document.fonts.ready)
        for (const [i, tab] of ['今天', '近期', '全部任务', '习惯', '重要日期'].entries()) {
          await click(tab)
          await shot(['today', 'upcoming', 'all', 'habits', 'dates'][i])
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), tab + width).toBe(true)
          if (i === 1) {
            const top = (await page.locator('.week').boundingBox())!.y
            await page.locator('.week button').last().click()
            await page.waitForFunction(
              () =>
                document.querySelector('.agenda section:last-child header')!.getBoundingClientRect().bottom <=
                document.querySelector('.agenda')!.getBoundingClientRect().bottom + 1,
            )
            expect((await page.locator('.week').boundingBox())!.y).toBe(top)
            expect(await page.evaluate(() => scrollY)).toBe(0)
          }
        }
        await click('今天')
        await click('排序')
        await shot('sort')
        await page.getByRole('switch').click()
        await click('筛选')
        await click('优先级：全部')
        await page.locator('.actionPanel').getByText('高', { exact: true }).click()
        await click('应用')
        expect(await page.locator('.settings b').innerText()).toBe('1')
        await click('筛选')
        await click('重置')
        await click('排序')
        expect(await page.getByRole('switch').getAttribute('aria-checked')).toBe('true')
        await page.getByRole('switch').click()
        await click('新建')
        await click('周期性任务')
        await shot('editor')
        await click('选择开始日期')
        await shot('calendar')
        await page.getByLabel('输入日期').fill('2025-02-29')
        expect(await button('确认日期').isDisabled()).toBe(true)
        await page.keyboard.press('Escape')
        await click('选择时间')
        await page.getByLabel('输入时间').fill('17:35')
        await shot('time')
        await click('确认时间')
        expect(await button('选择时间').innerText()).toBe('17:35')
        await click('选择标签')
        const input = page.getByLabel('添加标签', { exact: true })
        await input.pressSequentially('Deep Work')
        await input.press('Enter')
        await shot('tags')
        await click('完成')
        await shot('selected-tags')
        await page.locator('.tagEditor .tag span').evaluate((el) => {
          const box = el.getBoundingClientRect()
          const target = document.elementFromPoint(box.left + 2, box.top + 2)
          if (!target?.closest('.choice')) throw Error('标签文字未命中选择器')
        })
        await click('移除标签Deep Work')
        await page.keyboard.press('Escape')
        await shot('confirm')
        await click('确认放弃修改')
        for (const action of ['行动记录', '仅本次改期']) {
          await click('更多操作 取预约的书')
          if (action === '行动记录') await shot('actions')
          await click(action)
          const offset = await page.locator('dialog[open]:not(.actionPanel)').evaluate((dialog) => {
            const rect = dialog.getBoundingClientRect()
            return Math.max(Math.abs(rect.left + rect.width / 2 - innerWidth / 2), Math.abs(rect.top + rect.height / 2 - innerHeight / 2))
          })
          expect(offset, action + ' @ ' + width).toBeLessThan(1)
          await page.keyboard.press('Escape')
        }
      }
      await click('新建')
      await page.getByLabel('标题', { exact: true }).fill('正式表单')
      await click('选择标签')
      await page.getByLabel('添加标签').fill('个人 学习')
      await page.keyboard.press('Enter')
      await click('完成')
      await click('保存')
      await button('完成正式表单').waitFor()
      await page.getByText('正式表单', { exact: true }).first().click()
      await button('移除标签个人 学习').waitFor()
      await click('取消')
      await click('新建')
      await page.getByLabel('标题', { exact: true }).fill('未保存草稿')
      await page.goBack()
      await click('确认放弃修改')
      await button('新建').waitFor()
      await click('新建')
      await page.locator('dialog').getByRole('button', { name: '习惯', exact: true }).click()
      await page.getByLabel('标题', { exact: true }).fill('睡前阅读')
      await click('完成方式：直接完成')
      await click('累计数量')
      await page.getByLabel('达标数量').fill('30')
      await click('保存')
      await click('记录睡前阅读')
      await page.getByLabel('本次新增', { exact: true }).fill('30.25')
      await click('记录')
      await page.locator('.habit').filter({ hasText: '睡前阅读' }).filter({ hasText: '30.25 / 30' }).waitFor()
      await click('查看七日记录')
      await click('更多操作 睡前阅读')
      await click('归档')
      await click('确认归档')
      await page.waitForFunction(() => !document.querySelector('dialog[open]'))
      await click('已归档')
      await page.locator('.row').filter({ hasText: '睡前阅读' }).getByText('恢复').click()
      await click('进行中')
      await page.locator('.matrix').filter({ hasText: '睡前阅读' }).waitFor()
      await click('今天')
      await page.getByText('正式表单', { exact: true }).first().click()
      const titleField = page.getByLabel('标题', { exact: true })
      await titleField.fill('尚未保存的修改')
      const snapshot = await read()
      const original = snapshot.items.find((i) => i.title === '正式表单')!
      const updated = await send('edit', {
        requestId: crypto.randomUUID(),
        expectedVersion: snapshot.version,
        planningDate: snapshot.planningDate,
        input: { taskId: original.id, title: '另一窗口修改' },
      })
      expect(updated.status).toBe(200)
      await click('保存')
      await page.locator('dialog .hint').filter({ hasText: '另一窗口修改' }).waitFor()
      await click('已核对，返回草稿')
      expect(await titleField.inputValue()).toBe('尚未保存的修改')
      await click('取消')
      await button('完成另一窗口修改').waitFor()
      await click('重要日期')
      await click('新建')
      await titleField.fill('原始日期')
      await click('选择日期')
      await page.getByLabel('输入日期').fill('2020' + snapshot.planningDate.slice(4))
      await click('确认日期')
      await click('保存')
      await click('编辑原始日期')
      await titleField.fill('保留我的草稿')
      const dateState = await read()
      const event = dateState.items.find((i) => i.title === '原始日期')!
      expect(
        (
          await send('edit', {
            requestId: crypto.randomUUID(),
            expectedVersion: dateState.version,
            planningDate: dateState.planningDate,
            input: { taskId: event.id, kind: 3, date: event.date, title: event.title, yearly: true },
          })
        ).status,
      ).toBe(200)
      await click('保存')
      await page.locator('dialog .hint').filter({ hasText: '普通日期 · 每年重复' }).waitFor()
      await click('已核对，返回草稿')
      await click('取消')
      await click('全部任务')
      await click('筛选')
      await click('日期：全部')
      await page.locator('.actionPanel').getByText('今天', { exact: true }).click()
      await click('应用')
      await page.locator('.sheet').filter({ hasText: '原始日期' }).waitFor()
      await click('管理分组与标签')
      await click('新建分组')
      await page.getByLabel('分组名称').fill('旅行')
      await click('保存')
      await button('删除旅行').waitFor()
      await click('删除旅行')
      await click('确认删除分组')
      await button('删除旅行').waitFor({ state: 'detached' })
      expect(errors).toEqual([])
    } catch (e) {
      console.error(
        errors,
        (
          await page
            .locator('main')
            .innerText()
            .catch(() => '')
        ).slice(-400),
      )
      await page.screenshot({ path: '.cache/tasks-error.png' })
      throw e
    }
  } finally {
    await browser.close()
  }
}
