import { z } from 'zod'
import type { Context } from 'hono'
import type { AuthEnv, Identity } from './auth'
import { ApiError } from './upstream'
import { readBoundedBody } from './read-body'

type TokenContext = Context<{ Bindings: AuthEnv; Variables: { identity: Identity } }>
const failure = () => new ApiError('TOKEN_UNAVAILABLE', 'Token 服务暂时不可用', 503)

export async function tokenRpc<T>(c: { env: AuthEnv }, name: string, params: object, schema: z.ZodType<T>): Promise<T> {
  const { SUPABASE_URL: base, SUPABASE_SECRET_KEY: key } = c.env
  if (!base || !key) throw failure()
  try {
    const url = new URL(`/rest/v1/rpc/${name}`, base)
    if (url.protocol !== 'https:' || url.username || url.password) throw failure()
    const headers = new Headers({ apikey: key, 'Content-Type': 'application/json' })
    if (key.startsWith('eyJ')) headers.set('Authorization', `Bearer ${key}`)
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(params),
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
    })
    if (!response.body) throw failure()
    const value: unknown = JSON.parse(
      await readBoundedBody(response.body, name === 'tokscale_dashboard_read' ? 32 * 1024 * 1024 : 8_388_608, 10000),
    )
    if (!response.ok) throw failure()
    return schema.parse(value)
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw failure()
  }
}

const count = z.int().nonnegative()
const timestamp = z.iso.datetime({ offset: true })
const id = z.string().regex(/\S/)
const daily = { device_id: id, date: z.iso.date() }
export const dashboardSchema = z.object({
  serverTime: timestamp,
  devices: z.array(
    z.object({
      device_id: id,
      device_name: z.string().nullable(),
      cli_version: z.string().nullable(),
      last_submitted_at: timestamp,
      last_time_metrics: z
        .object({
          sessionCount: count.optional(),
          maxConcurrentSessions: count.optional(),
          longestContinuousMs: count.optional(),
        })
        .nullable(),
    }),
  ),
  dailyClients: z.array(
    z.object({
      ...daily,
      client: id,
      models: z
        .array(
          z.object({
            modelId: id,
            providerId: z.string().optional(),
            messages: count.optional(),
            tokens: z.object({ input: count, output: count, cacheRead: count, cacheWrite: count, reasoning: count }),
            cost: z.number().nonnegative(),
            costProvenance: z.unknown().optional(),
            currency: z.unknown().optional(),
          }),
        )
        .min(1),
    }),
  ),
  dailyActivity: z.array(z.object({ ...daily, active_time_ms: count.nullable() })),
})

export async function readTokenDashboard(c: TokenContext) {
  return c.json(await tokenRpc(c, 'tokscale_dashboard_read', {}, dashboardSchema))
}
