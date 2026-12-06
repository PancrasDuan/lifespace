import app from '../../worker/index'
import { authEnv, testAccessHeaders, testJwks, isTestJwks } from '../support/auth-kv'

// Exercise production authentication with a synthetic issuer key and explicit owner mapping.
export default {
  async request(input: string | URL | Request, init: RequestInit = {}, env: Partial<CloudflareEnv> = {}) {
    const upstream = globalThis.fetch
    globalThis.fetch = async (url, options) => isTestJwks(url) ? testJwks() : upstream(url, options)
    try {
      const headers = new Headers(init.headers)
      for (const [key, value] of Object.entries(testAccessHeaders())) headers.set(key, value)
      return await app.request(input, { ...init, headers }, { ...authEnv(env), ...(env.AUTH_KV ? { AUTH_KV: env.AUTH_KV } : {}) })
    } finally { globalThis.fetch = upstream }
  },
}
