import { z } from 'zod'
import { starsResultSchema, type StarsResult } from '../shared/stars-contracts'
import { authorizedFetch } from '../auth/request'

export class StarsClientError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
  }
}

const failureSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
  }),
})

export async function fetchStars(signal: AbortSignal, refresh = false): Promise<StarsResult> {
  const path = refresh ? '/api/stars?refresh=1' : '/api/stars'
  let response: Response
  try {
    response = await authorizedFetch(path, AbortSignal.any([signal, AbortSignal.timeout(30_000)]))
  } catch (error) {
    if (signal.aborted) throw error
    throw new StarsClientError('NETWORK_UNAVAILABLE', '连接失败或请求超时，请稍后刷新重试')
  }

  let body: unknown
  try {
    body = await response.json()
  } catch {
    throw new StarsClientError('INVALID_RESPONSE', '服务返回了无效内容，请稍后刷新重试')
  }

  if (!response.ok) {
    const failure = failureSchema.safeParse(body)
    if (failure.success) throw new StarsClientError(failure.data.error.code, failure.data.error.message)
    throw new StarsClientError('REQUEST_FAILED', '星标项目获取失败，请稍后刷新重试')
  }

  const decoded = starsResultSchema.safeParse(body)
  if (!decoded.success) {
    throw new StarsClientError('INVALID_RESPONSE', '星标数据格式异常，请稍后刷新重试')
  }
  return decoded.data
}
