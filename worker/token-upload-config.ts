import { ApiError } from './upstream'
import type { AuthEnv } from './auth'

// This key is a collector transport setting, not a browser login configuration.
export function tokenUploadConfig(env: AuthEnv) {
  const url = env.SUPABASE_URL
  const key = env.SUPABASE_PUBLISHABLE_KEY
  const unavailable = () => new ApiError('TOKEN_UNAVAILABLE', 'Token 服务暂时不可用', 503)
  if (!url || !key?.startsWith('sb_publishable_')) throw unavailable()
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/' || parsed.port) throw unavailable()
  } catch { throw unavailable() }
  return { url, publishableKey: key }
}
