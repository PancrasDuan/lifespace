import { createHash, timingSafeEqual } from 'node:crypto'
import type { Context } from 'hono'
import { z } from 'zod'
import { verifyTargetOrigin, type AuthEnv } from './auth'
import { BodyLimitError, readBoundedBody } from './read-body'
import { tokenRpc } from './token-usage'
import { ApiError } from './upstream'

type SubmitContext = Pick<Context<{ Bindings: AuthEnv }>, 'env' | 'req' | 'json'>
const username = 'lifespace'
const digest = (value: string) => createHash('sha256').update(value).digest()
function authorize(c: SubmitContext) {
  const origin = verifyTargetOrigin(c.env, c.req.raw)
  const supplied = c.req.header('Origin')
  if (supplied !== undefined && supplied !== origin) throw new ApiError('AUTH_DENIED', '来源无效', 403)
  const secret = c.env.TOKSCALE_SUBMIT_TOKEN
  if (!secret?.trim()) throw new ApiError('TOKEN_UNAVAILABLE', '上传服务未配置', 503)
  const bearer = /^Bearer (\S+)$/i.exec(c.req.header('Authorization') ?? '')
  if (!bearer || !timingSafeEqual(digest(bearer[1]), digest(secret))) {
    throw new ApiError('AUTH_INVALID', '上传凭据无效', 401)
  }
}

export function tokscaleLogin(c: SubmitContext) {
  authorize(c)
  return c.json({ valid: true, user: { id: username, username }, username })
}

const count = z.int().nonnegative()
const label = z.string().max(256).regex(/\S/).refine(value => !value.includes('\0'))
const date = z.iso.date().refine(value => !value.startsWith('0000'))
// Guard numbers in retained upstream extensions before JSON serialization.
function safeNumbers(value: unknown): boolean {
  if (typeof value === 'number') return Math.abs(value) <= Number.MAX_SAFE_INTEGER
  return value === null || typeof value !== 'object' || Object.values(value).every(safeNumbers)
}
const model = z.looseObject({
  client: label, modelId: label, providerId: z.string().optional(),
  tokens: z.looseObject({ input: count, output: count, cacheRead: count, cacheWrite: count, reasoning: count }),
  cost: z.number().nonnegative().max(Number.MAX_SAFE_INTEGER), messages: count.optional(),
  costProvenance: z.unknown().optional(),
}).refine(safeNumbers)
const submission = z.object({
  meta: z.object({
    generatedAt: z.string().optional(), version: z.string().optional(),
    dateRange: z.object({ start: date, end: date }).optional(),
  }),
  device: z.object({ id: label, name: z.string().optional() }),
  timeMetrics: z.looseObject({
    totalActiveTimeMs: count.optional(), longestContinuousMs: count.optional(),
    maxConcurrentSessions: count.optional(), sessionCount: count.optional(),
  }).refine(safeNumbers).optional(),
  contributions: z.array(z.object({ date, activeTimeMs: count.optional(), clients: z.array(model) })),
})
const invalid = () => new ApiError('TOKEN_INVALID', '上传格式无效', 400)

export async function tokscaleSubmit(c: SubmitContext) {
  authorize(c)
  if (!/^application\/json(?:\s*;|$)/i.test(c.req.header('Content-Type') ?? '')) {
    throw new ApiError('TOKEN_INVALID', '需要 application/json', 415)
  }
  let value: z.infer<typeof submission>
  try {
    value = submission.parse(JSON.parse(await readBoundedBody(c.req.raw.body!, 10 * 1024 * 1024, 10000, { fatal: true })))
  } catch (error) {
    if (error instanceof BodyLimitError) throw new ApiError('TOKEN_INVALID', '上传超过 10 MiB', 413)
    throw invalid()
  }

  const { meta, device, timeMetrics, contributions } = value
  const dates = contributions.map(day => day.date).sort()
  if (new Set(dates).size !== dates.length) throw invalid()
  const clients = new Set<string>()
  const dailyClients = []
  let totalTokens = 0, totalCost = 0, activeDays = 0
  for (const day of contributions) {
    const groups = new Map<string, typeof day.clients>()
    if (day.clients.length || day.activeTimeMs) activeDays++
    for (const row of day.clients) {
      const { input, output, cacheRead, cacheWrite, reasoning } = row.tokens
      totalTokens += input + output + cacheRead + cacheWrite + reasoning
      totalCost += row.cost
      clients.add(row.client)
      const models = groups.get(row.client) ?? []
      models.push(row)
      groups.set(row.client, models)
    }
    for (const [client, models] of groups) dailyClients.push({ date: day.date, client, models })
  }
  if (!Number.isSafeInteger(totalTokens) || totalCost > Number.MAX_SAFE_INTEGER) throw invalid()
  await tokenRpc(c, 'tokscale_submit_upsert', {
    p_device_id: device.id, p_device_name: device.name ?? null,
    p_cli_version: meta.version ?? null, p_time_metrics: timeMetrics ?? null,
    p_clients: dailyClients,
    p_activity: contributions.map(day => ({ date: day.date, active_time_ms: day.activeTimeMs ?? null })),
  }, z.literal(true))

  const dateRange = meta.dateRange ?? { start: dates[0] ?? '', end: dates.at(-1) ?? '' }
  return c.json({
    success: true, submissionId: crypto.randomUUID(), username, mode: 'upsert',
    metrics: { totalTokens, totalCost, dateRange, activeDays, clients: [...clients] },
  })
}
