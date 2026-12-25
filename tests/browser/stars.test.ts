import { expect, test } from './authenticated-test'

const fixtureStars = {
  username: 'PancrasDuan',
  fetchedAt: '2026-12-25T14:00:00.000Z',
  cacheHit: false,
  stale: false,
  truncated: false,
  warning: null,
  items: [
    {
      id: 101,
      name: 'zx',
      fullName: 'google/zx',
      owner: 'google',
      ownerType: 'Organization',
      description: 'A tool for writing better scripts in JavaScript and TypeScript.',
      htmlUrl: 'https://github.com/google/zx',
      homepage: 'https://google.github.io/zx/',
      language: 'TypeScript',
      topics: ['cli', 'scripts', 'nodejs'],
      stargazersCount: 44100,
      archived: false,
      starredAt: '2026-12-24T10:00:00.000Z',
      pushedAt: '2026-12-22T09:00:00.000Z',
    },
    {
      id: 102,
      name: 'harness2',
      fullName: 'google-research/harness2',
      owner: 'google-research',
      ownerType: 'Organization',
      description: 'Research evaluation harness from Google Research.',
      htmlUrl: 'https://github.com/google-research/harness2',
      homepage: null,
      language: 'Python',
      topics: ['ai', 'eval'],
      stargazersCount: 5120,
      archived: false,
      starredAt: '2026-12-25T11:00:00.000Z',
      pushedAt: '2026-12-25T08:00:00.000Z',
    },
    {
      id: 103,
      name: 'gemini-cli',
      fullName: 'google-gemini/gemini-cli',
      owner: 'google-gemini',
      ownerType: 'Organization',
      description: 'Open-source AI agent in your terminal.',
      htmlUrl: 'https://github.com/google-gemini/gemini-cli',
      homepage: 'https://ai.google.dev/',
      language: 'TypeScript',
      topics: ['ai', 'cli'],
      stargazersCount: 68500,
      archived: false,
      starredAt: '2026-12-25T10:00:00.000Z',
      pushedAt: '2026-12-24T10:00:00.000Z',
    },
    {
      id: 104,
      name: 'guava',
      fullName: 'google/guava',
      owner: 'google',
      ownerType: 'Organization',
      description: 'Google core libraries for Java.',
      htmlUrl: 'https://github.com/google/guava',
      homepage: 'https://guava.dev/',
      language: 'Java',
      topics: ['java', 'collections'],
      stargazersCount: 51200,
      archived: true,
      starredAt: '2026-12-21T10:00:00.000Z',
      pushedAt: '2026-12-20T08:00:00.000Z',
    },
    {
      id: 105,
      name: 'markitdown',
      fullName: 'microsoft/markitdown',
      owner: 'microsoft',
      ownerType: 'Organization',
      description: 'Python tool for converting files and office documents to Markdown.',
      htmlUrl: 'https://github.com/microsoft/markitdown',
      homepage: null,
      language: 'Python',
      topics: ['markdown', 'cli'],
      stargazersCount: 62000,
      archived: false,
      starredAt: '2026-12-23T10:00:00.000Z',
      pushedAt: '2026-12-23T10:00:00.000Z',
    },
    {
      id: 106,
      name: 'autogen',
      fullName: 'microsoft/autogen',
      owner: 'microsoft',
      ownerType: 'Organization',
      description: 'A programming framework for agentic AI.',
      htmlUrl: 'https://github.com/microsoft/autogen',
      homepage: 'https://microsoft.github.io/autogen/',
      language: 'Python',
      topics: ['ai', 'agents'],
      stargazersCount: 47000,
      archived: false,
      starredAt: '2026-12-22T10:00:00.000Z',
      pushedAt: '2026-12-22T10:00:00.000Z',
    },
  ],
}

for (const width of [1440, 952, 390, 320]) {
  test('星标应用墙、按公司聚合与公司详情全链路 ' + width, async ({ page, context }) => {
    await page.setViewportSize({ width, height: 844 })
    let refreshHits = 0
    await context.route('https://github.com/**', route => route.fulfill({ body: 'github-repo' }))
    await context.route('https://google.github.io/**', route => route.fulfill({ body: 'zx-homepage' }))
    await page.route('**/api/stars*', route => {
      const url = new URL(route.request().url())
      expect(route.request().headers()['x-lifespace-owner']).toBe('00000000-0000-4000-8000-000000000001')
      if (url.searchParams.get('refresh') === '1') {
        refreshHits++
        return route.fulfill({
          json: {
            ...fixtureStars,
            cacheHit: true,
            stale: true,
            warning: { code: 'STARS_RATE_LIMITED', message: 'GitHub 接口请求额度已达上限，请稍后再试' },
          },
        })
      }
      return route.fulfill({ json: fixtureStars })
    })

    await page.goto('/stars')
    await expect(page.getByRole('heading', { name: '星标项目', level: 1 })).toBeVisible()
    await expect(page.getByText('共 6 个星标项目')).toBeVisible()
    await expect(page.locator('.star-card')).toHaveCount(6)

    // 确认无横向溢出
    await page.evaluate(() => document.fonts.ready)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    if (width === 1440 || width === 390) {
      await page.screenshot({ path: `.cache/stars/all-${width}.png` })
    }

    // 手机端默认收起筛选面板，需点「筛选」展开
    if (width <= 680) {
      const toggle = page.getByRole('button', { name: '筛选' })
      await expect(toggle).toHaveAttribute('aria-expanded', 'false')
      await toggle.click()
      await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    }

    // 语言筛选 + 搜索
    await page.getByRole('group', { name: '按开发语言筛选' }).getByRole('button', { name: /TypeScript/ }).click()
    await expect(page.locator('.star-card')).toHaveCount(2)
    await page.getByRole('searchbox', { name: '搜索星标项目' }).fill('google scripts')
    await expect(page.locator('.star-card')).toHaveCount(1)
    await expect(page.locator('.star-card-name').first()).toHaveText('zx')

    // 双入口直达：仓库链接 + 官网链接
    const repoPopup = context.waitForEvent('page')
    await page.getByRole('link', { name: /打开 GitHub 仓库 google\/zx/ }).click()
    const repoTab = await repoPopup
    await repoTab.waitForURL('https://github.com/google/zx')
    await repoTab.close()

    const homePopup = context.waitForEvent('page')
    await page.getByRole('link', { name: /打开 zx 官网/ }).click()
    const homeTab = await homePopup
    await homeTab.waitForURL('https://google.github.io/zx/')
    await homeTab.close()

    await page.getByRole('button', { name: '清空筛选' }).click()
    await expect(page.locator('.star-card')).toHaveCount(6)

    // 切换到「按公司聚合」视图
    await page.getByRole('button', { name: /按公司聚合/ }).click()
    await expect(page.locator('.company-card')).toHaveCount(2)
    await expect(page.locator('.company-card-name').first()).toHaveText('Google')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    if (width === 1440 || width === 390) {
      await page.screenshot({ path: `.cache/stars/companies-${width}.png` })
    }

    // 点公司卡内的预览项目直达 GitHub 仓库
    const previewPopup = context.waitForEvent('page')
    await page.getByRole('link', { name: /打开 GitHub 仓库 google-research\/harness2/ }).click()
    const previewTab = await previewPopup
    await previewTab.waitForURL('https://github.com/google-research/harness2')
    await previewTab.close()

    // 点 Google 公司卡片进入 Google 聚合详情页
    await page.getByRole('button', { name: '查看 Google 的全部 4 个星标项目' }).click()
    await expect(page.getByRole('heading', { name: 'Google', level: 2 })).toBeVisible()
    await expect(page.locator('.star-card')).toHaveCount(4)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    if (width === 1440 || width === 390) {
      await page.screenshot({ path: `.cache/stars/company-google-${width}.png` })
    }

    // 公司详情内搜索 + 返回公司列表
    await page.getByRole('searchbox', { name: '搜索 Google 旗下项目' }).fill('guava')
    await expect(page.locator('.star-card')).toHaveCount(1)
    await page.getByRole('button', { name: '返回公司列表' }).click()
    await expect(page.locator('.company-card')).toHaveCount(2)

    // 手动刷新触发 ?refresh=1 并展示降级提示
    await page.getByRole('button', { name: '刷新同步' }).click()
    expect(refreshHits).toBe(1)
    await expect(page.getByText(/GitHub 接口请求额度已达上限/)).toBeVisible()
  })
}

test('星标接口报错时展示清晰错误态并支持重试恢复', async ({ page }) => {
  let attempts = 0
  await page.route('**/api/stars*', route => {
    attempts++
    if (attempts === 1) {
      return route.fulfill({
        status: 502,
        json: { error: { code: 'STARS_UNAVAILABLE', message: 'GitHub 数据源暂时不可用，请稍后刷新' } },
      })
    }
    return route.fulfill({ json: fixtureStars })
  })

  await page.goto('/stars')
  await expect(page.getByRole('alert')).toContainText('GitHub 数据源暂时不可用')
  await page.getByRole('button', { name: '重新加载' }).click()
  await expect(page.locator('.star-card')).toHaveCount(6)
})
