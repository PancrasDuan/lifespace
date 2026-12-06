import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { test, expect, installLegacyBrowserAuth } from './authenticated-test'
import { isAdventureWrite } from '../support/adventure-actions'
import { planningDatabase } from '../support/planning-database'
import { openCutoverDatabase } from '../support/old-cutover-pg.mjs'
import { openRecordActions } from './adventure-record-helpers'
import { planningReceiptSchema } from '../../src/shared/adventure-planning'
import { authEnv, testAccessHeaders, testJwks, isTestJwks } from '../support/auth-kv'

const oldRoot = process.env.OLD_ADVENTURE_DIST
const port = Number(process.env.OLD_CUTOVER_PG_PORT)
const rpc = process.env.ADVENTURE_LOCAL_RPC_URL
const scenario = process.env.OLD_CUTOVER_SCENARIO ?? 'task'
const firstOwner = '00000000-0000-4000-8000-000000000001'
const secondOwner = '00000000-0000-4000-8000-000000000002'
const env = authEnv({ SUPABASE_URL: 'https://planning-local-test.supabase.co', SUPABASE_SECRET_KEY: 'sb_secret_local-test-only', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_local-test-only' }, [firstOwner, secondOwner])
const legacyEnv = { ...env, AUTH_KV: { get: async (key: string) => key === 'AUTH_ALLOWED_EMAILS' ? 'handoff@example.invalid' : null } }
const encode = (value: unknown) => btoa(JSON.stringify(value)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_')
const token = (owner: string) => `Bearer ${encode({ alg: 'HS256' })}.${encode({ sub: owner, session_id: owner, exp: 4102444800 })}.local-test`

async function pending(page: import('@playwright/test').Page, owner: string) {
  return page.evaluate(async owner => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('lifespace-adventure-pending-v1', 1)
      r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error)
    })
    const value = await new Promise<unknown>((resolve, reject) => {
      const r = db.transaction('commands', 'readonly').objectStore('commands').get(owner)
      r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error)
    })
    db.close(); return value
  }, owner)
}

test('过渡版持久封套跨关闭与迁移由新构建只读接续，并隔离账户', async ({ page, context }) => {
  test.setTimeout(90000)
  test.skip(!oldRoot || !port || !process.env.OLD_CUTOVER_MARKER || !rpc, '需要专用临时旧库和两端构建')
  if (!oldRoot || !port || !process.env.OLD_CUTOVER_MARKER || !rpc || new URL(rpc).hostname !== '127.0.0.1') throw new Error('requires isolated runner')
  await installLegacyBrowserAuth(context)
  const { default: oldWorker } = await import(/* @vite-ignore */ pathToFileURL(join(oldRoot, 'dist/lifespace/index.js')).href)
  const { default: newWorker } = await import(/* @vite-ignore */ pathToFileURL(join(process.cwd(), 'dist/lifespace/index.js')).href)
  const database = planningDatabase('handoff@example.invalid')
  database.install()
  const installedFetch = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    if (new URL(input instanceof Request ? input.url : input).pathname === '/auth/v1/user') {
      const payload = new Headers(init?.headers).get('Authorization')?.split('.')[1]
      return Response.json({ id: payload ? JSON.parse(atob(payload)).sub : firstOwner, email: 'handoff@example.invalid', email_confirmed_at: '2026-10-20', is_anonymous: false })
    }
    return installedFetch(input, init)
  }
  const sql = await openCutoverDatabase(port)
  const marker = await sql.query('select id from cutover_test.marker')
  if (marker.rows.length !== 1 || marker.rows[0].id !== process.env.OLD_CUTOVER_MARKER) throw new Error('isolated cluster marker mismatch')
  let phase: 'legacy' | 'maintenance' | 'current' = 'legacy', activeOwner = firstOwner, lose = true
  let lookupFault: 'unknown' | 'conflict' | 'unsafe' | 'bad-cache' | 'auth' | 'delay' | undefined
  let resumeLookup = () => {}
  const oldEnvelopes: unknown[] = [], newCommands: unknown[] = [], lookups: unknown[] = []
  try {
    if (scenario === 'edit' || scenario === 'reorder') {
      let version = 0
      const seed = async (command: object) => {
        const result = await sql.query('select public.adventure_planning_command($1,$2,$3,$4::jsonb) result', [firstOwner, `seed-command-${version}`, version, JSON.stringify(command)])
        version++
        return planningReceiptSchema.parse(result.rows[0].result).result.entityId
      }
      const destination = scenario === 'reorder' ? await seed({ type: 'createMainline', name: '接续主线' }) : ''
      await seed({ type: 'createGoal', destination, title: '待编辑目标', standards: ['完成'] })
      if (scenario === 'reorder') await seed({ type: 'createGoal', destination, title: '待排序目标', standards: ['完成'] })
    }
    await context.route('**/api/auth/me', route => route.fulfill({ json: { user: { id: activeOwner, email: 'demo@example.com' } } }))
    await context.route('**/adventure**', async (route, request) => {
      if (new URL(request.url()).pathname !== '/adventure') return route.fallback()
      await route.fulfill({ path: join(phase === 'legacy' ? oldRoot : process.cwd(), 'dist/client/index.html'), contentType: 'text/html' })
    })
    await context.route('**/assets/**', async route => {
      const name = new URL(route.request().url()).pathname.split('/').pop()!
      if (!/^[\w.-]+$/.test(name)) throw new Error('unexpected asset name')
      await route.fulfill({ path: join(phase === 'legacy' ? oldRoot : process.cwd(), 'dist/client/assets', name) })
    })
    await context.route('**/api/adventure**', async route => {
      const request = route.request(), url = new URL(request.url())
      const body = request.method() === 'GET' ? undefined : request.postDataJSON()
      if (phase === 'maintenance') return route.fulfill({ status: 503, headers: { 'Cache-Control': 'no-store' }, json: { error: { code: 'MAINTENANCE', message: '维护中，操作结果尚未确认' } } })
      if (phase === 'legacy' && url.pathname === '/api/adventure/commands') oldEnvelopes.push(body)
      if (phase === 'current' && (url.pathname === '/api/adventure/commands' || isAdventureWrite(url.pathname))) newCommands.push(body)
      if (phase === 'current' && url.pathname === '/api/adventure/receipts/lookup') lookups.push(body)
      if (phase === 'current' && url.pathname === '/api/adventure/receipts/lookup' && lookupFault) {
        if (lookupFault === 'delay') {
          await new Promise<void>(resolve => { resumeLookup = resolve })
          try { await route.fulfill({ headers: { 'Cache-Control': 'no-store', 'X-Lifespace-Adventure-Model': 'goal-categories-1' }, json: { requestId: body.requestId, nonce: body.nonce, receipt: { version: 1, result: { entityId: firstOwner, message: '延迟响应' } } } }) } catch { /* browser aborted the old identity's request */ }
          return
        }
        if (lookupFault === 'bad-cache') return route.fulfill({ headers: { 'Cache-Control': 'no-store, extension=', 'X-Lifespace-Adventure-Model': 'goal-categories-1' }, json: { version: 1, result: { entityId: firstOwner, message: '合成响应' } } })
        return route.fulfill({ status: lookupFault === 'unknown' ? 404 : lookupFault === 'auth' ? 403 : 409, json: { error: { code: lookupFault === 'unknown' ? 'RECEIPT_UNKNOWN' : lookupFault === 'unsafe' ? 'REPLAY_UNAVAILABLE' : lookupFault === 'auth' ? 'AUTH_DENIED' : 'REQUEST_ID_REUSED', message: '合成故障' } } })
      }
      const headers = { ...(phase === 'legacy' ? { Authorization: token(activeOwner), 'Content-Type': 'application/json' } : { ...testAccessHeaders(activeOwner), 'X-LifeSpace-Owner': request.headers()['x-lifespace-owner'] ?? '' }), ...(request.headers()['x-adventure-client-version'] ? { 'X-Adventure-Client-Version': request.headers()['x-adventure-client-version'] } : {}) }
      const worker = phase === 'legacy' ? oldWorker : newWorker
      const response = await worker.request(url.pathname + url.search, { method: request.method(), headers, body: body === undefined ? undefined : JSON.stringify(body) }, phase === 'legacy' ? legacyEnv : env)
      if (phase === 'legacy' && url.pathname === '/api/adventure/commands' && lose) {
        expect(response.status).toBe(200); lose = false; return route.abort('failed')
      }
      const responseHeaders: Record<string, string> = { 'Content-Type': 'application/json' }
      for (const name of ['cache-control', 'x-lifespace-adventure-model', 'x-lifespace-legacy-retry']) {
        const value = response.headers.get(name); if (value) responseHeaders[name] = value
      }
      await route.fulfill({ status: response.status, headers: responseHeaders, body: await response.text() })
    })
    await page.goto(scenario === 'edit' || scenario === 'reorder' ? '/adventure?view=planning' : '/adventure')
    if (scenario === 'goal') {
      await page.getByRole('button', { name: '新建目标', exact: true }).click()
      await page.getByLabel('目标名称').fill('跨版本待决目标')
      await page.getByRole('textbox', { name: '完成标准 1', exact: true }).fill('完成')
      await page.getByRole('dialog').getByRole('button', { name: '创建目标', exact: true }).click()
    } else if (scenario === 'edit') {
      await page.getByRole('button', { name: '目标：待编辑目标', exact: true }).click()
      await openRecordActions(page.locator('.adventure-proto-goal').first())
      await page.getByRole('region', { name: '目标详情', exact: true }).getByRole('button', { name: '编辑目标', exact: true }).click()
      await page.getByLabel('目标名称').fill('跨版本已编辑目标')
      await page.getByRole('button', { name: '保存目标', exact: true }).click()
    } else if (scenario === 'reorder') {
      const card = page.getByRole('article', { name: '目标卡：待排序目标', exact: true })
      await openRecordActions(card)
      await card.getByRole('button', { name: '上移目标 待排序目标', exact: true }).click()
    } else {
      await page.getByRole('button', { name: '新建行动', exact: true }).click()
      await page.getByLabel('任务名称', { exact: true }).fill('跨版本待决行动')
      await page.getByRole('button', { name: '创建任务', exact: true }).click()
    }
    await expect(page.getByRole('button', { name: '安全重试同一次操作' })).toBeVisible()
    expect(oldEnvelopes).toHaveLength(1)
    expect(await pending(page, firstOwner)).toEqual(oldEnvelopes[0])
    const before = await sql.query('select revision,total_xp from public.adventure_accounts where owner_id=$1', [firstOwner])
    expect(before.rows[0]).toMatchObject({ revision: scenario === 'edit' ? '2' : scenario === 'reorder' ? '4' : '1', total_xp: '0' })
    await page.evaluate(other => localStorage.setItem('test-auth-owner', other), secondOwner)
    await page.close()
    phase = 'maintenance'
    await sql.query(await readFile('db/adventure/migrations/20261111000000_goal_categories.sql', 'utf8'))
    await sql.query(await readFile('db/adventure/migrations/20261115082114_recurring_tasks.sql', 'utf8'))
    await sql.query(await readFile('db/adventure/migrations/20261130090000_adventure_write_actions.sql', 'utf8'))
    phase = 'current'; activeOwner = secondOwner
    const other = await context.newPage()
    await other.goto('/adventure')
    await expect(other.getByRole('button', { name: '新建目标', exact: true })).toBeEnabled()
    await expect(other.getByRole('button', { name: '确认上次操作结果' })).toHaveCount(0)
    expect(await pending(other, firstOwner)).toEqual(oldEnvelopes[0])
    await other.evaluate(owner => localStorage.setItem('test-auth-owner', owner), firstOwner)
    await other.close(); activeOwner = firstOwner
    let current = await context.newPage()
    await current.goto('/adventure')
    await expect(current.getByText(/有一项操作的结果尚未确认/)).toBeVisible()
    await expect(current.getByRole('button', { name: '新建目标', exact: true })).toBeDisabled()
    const contender = await context.newPage()
    await contender.goto('/adventure')
    await expect(contender.getByRole('button', { name: '确认上次操作结果' })).toBeVisible()
    await contender.evaluate(owner => {
      const state = window as Window & { lockHeld?: boolean; releaseLock?: () => void }
      void navigator.locks.request(`lifespace-adventure-command:${owner}`, async () => {
        state.lockHeld = true
        await new Promise<void>(resolve => { state.releaseLock = resolve })
      })
    }, firstOwner)
    await expect.poll(() => contender.evaluate(() => (window as Window & { lockHeld?: boolean }).lockHeld)).toBe(true)
    await current.getByRole('button', { name: '确认上次操作结果' }).click()
    await expect(current.getByText(/另一页面正在处理操作/)).toBeVisible()
    expect(lookups).toEqual([])
    expect(await pending(current, firstOwner)).toEqual(oldEnvelopes[0])
    await contender.evaluate(() => (window as Window & { releaseLock?: () => void }).releaseLock?.())
    await contender.close()
    lookupFault = 'delay'
    await current.getByRole('button', { name: '确认上次操作结果' }).click()
    await expect.poll(() => lookups.length).toBe(1)
    activeOwner = secondOwner
    await current.evaluate(owner => {
      localStorage.setItem('test-auth-owner', owner)
      window.dispatchEvent(new Event('lifespace-auth-session-changed'))
    }, secondOwner)
    await expect(current.locator('.adventure-page')).toHaveCount(0)
    resumeLookup()
    expect(await pending(current, firstOwner)).toEqual(oldEnvelopes[0])
    expect(newCommands).toEqual([])
    await current.close()
    current = await context.newPage()
    await current.goto('/adventure')
    await expect(current.getByRole('button', { name: '新建目标', exact: true })).toBeEnabled()
    expect(await pending(current, firstOwner)).toEqual(oldEnvelopes[0])
    await current.evaluate(owner => localStorage.setItem('test-auth-owner', owner), firstOwner)
    await current.close(); activeOwner = firstOwner
    current = await context.newPage()
    await current.goto('/adventure')
    await expect(current.getByRole('button', { name: '确认上次操作结果' })).toBeVisible()
    // Inject response failures at the synthetic proxy; none is evidence about
    // production routes or the real identity provider.
    for (const fault of ['unknown', 'conflict', 'unsafe', 'bad-cache', 'auth'] as const) {
      lookupFault = fault
      const previous = lookups.length
      await current.getByRole('button', { name: '确认上次操作结果' }).click()
      await expect.poll(() => lookups.length).toBe(previous + 1)
      if (fault === 'auth') {
        await expect(current.locator('.adventure-page')).toHaveCount(0)
        expect(await pending(current, firstOwner)).toEqual(oldEnvelopes[0])
        await current.close()
        current = await context.newPage()
        await current.goto('/adventure')
      } else {
        await expect(current.getByText(/操作结果尚未确认，请稍后再次确认/)).toBeVisible()
        expect(await pending(current, firstOwner)).toEqual(oldEnvelopes[0])
      }
      await expect(current.getByRole('button', { name: '新建目标', exact: true })).toBeDisabled()
      expect(newCommands).toEqual([])
    }
    lookupFault = undefined
    // Only the authentic Worker and isolated database can resolve the receipt.
    await current.getByRole('button', { name: '确认上次操作结果' }).click()
    await expect.poll(async () => lookups.length).toBe(7)
    for (const lookup of lookups) expect(lookup).toEqual({ ...Object(oldEnvelopes[0]), nonce: expect.stringMatching(/^[0-9a-f]{64}$/) })
    expect(new Set(lookups.map(value => (value as { nonce: string }).nonce)).size).toBe(lookups.length)
    await expect.poll(() => pending(current, firstOwner)).toBeUndefined()
    expect(newCommands).toEqual([])
    expect((await sql.query('select revision,total_xp from public.adventure_accounts where owner_id=$1', [firstOwner])).rows).toEqual(before.rows)
    const count = scenario === 'goal'
      ? await sql.query("select count(*)::int n from public.adventure_goals where owner_id=$1 and title='跨版本待决目标'", [firstOwner])
      : scenario === 'edit'
        ? await sql.query("select count(*)::int n from public.adventure_goals where owner_id=$1 and title='跨版本已编辑目标'", [firstOwner])
        : scenario === 'reorder'
          ? await sql.query("select count(*)::int n from public.adventure_goals where owner_id=$1 and title='待排序目标'", [firstOwner])
      : await sql.query("select count(*)::int n from public.adventure_tasks where owner_id=$1 and title='跨版本待决行动'", [firstOwner])
    expect(count.rows[0].n).toBe(1)
    await current.close()
  } finally {
    database.restore(); await sql.end()
  }
})
