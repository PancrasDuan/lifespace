import { test, expect } from 'vitest'
import { aggregate, summary, flatten, periods, deviceName } from '../../src/token/aggregate'
import { fixture } from '../fixtures/token'

test('Beijing date boundaries, prior equal periods and all-time comparison', () => {
  const raw = fixture()
  raw.serverTime = '2026-12-25T16:00:00Z'
  expect(periods.map((p) => aggregate(raw, p, {}).days.length)).toEqual([1, 7, 30, 90, 360, 61])
  expect(aggregate(raw, '全部', {}).prior).toBeNull()
  const seven = aggregate(raw, '近 7 天', {})
  expect(seven.prior?.days).toBe(7)
  expect(seven.current.days).toBe(6)
  expect(seven.calendar.at(-1)?.date).toBe('2026-12-26')
  expect(seven.longest).toBe(6)
})
test('filters never allocate device time to a model', () => {
  const raw = fixture()
  const data = aggregate(raw, '近 30 天', { device_id: 'machine-0' })
  const selected = aggregate(raw, '近 30 天', {
    device_id: 'machine-0',
    client: 'Codex',
    providerId: 'OpenAI',
    modelId: 'gpt-1',
  })
  expect(selected.current.rows).toHaveLength(15)
  expect(selected.work).toBe(data.work)
  expect(selected.longest).toBe(1)
  expect(selected.weekdays.reduce<number>((a, b) => a + (b ?? 0), 0)).toBe(data.work)
  expect(selected.peak).toHaveLength(3)
  expect(selected.concurrency).toBe(16)
  expect(deviceName({ ...raw.devices[0], device_name: ' ' })).toBe('machine-')
  const missing = aggregate({ ...raw, dailyActivity: [] }, '今天', {})
  expect(missing.work).toBeNull()
  expect(missing.weekdays).toEqual(Array(7).fill(null))
  raw.dailyActivity[0].active_time_ms = 0
  expect(aggregate(raw, '今天', {}).weekdays).toEqual([null, null, null, null, 0, null, null])
})
test('unknown prices, zero messages, five buckets, mixed currencies', () => {
  const raw = fixture()
  const model = raw.dailyClients[0].models[0]
  model.tokens = { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, reasoning: 5 }
  model.costProvenance = { kind: 'providerReported' }
  model.messages = 3
  model.cost = 1
  const [a, b, c] = flatten(raw)
  expect(a.total).toBe(15)
  expect(a.priced).toBe(true)
  const s = summary([a, { ...b, priced: false, messages: 0 }])
  expect(s.total).toBe(15 + b.total)
  expect(s.priced).toBe(15)
  expect(s.unit).toBe(1e6 / 15)
  expect(s.average).toBe(5)
  expect(summary([{ ...a, priced: false, messages: 0 }])).toMatchObject({ cost: null, average: null, unit: null })
  expect(summary([a, { ...c, currency: 'EUR' }])).toMatchObject({ mixed: true, cost: null, unit: null })
  expect(aggregate(raw, '今天', { client: 'Hermes Agent' }).current.cost).toBeNull()
  expect(aggregate(raw, '今天', { client: 'missing' }).current.rows).toEqual([])
})
