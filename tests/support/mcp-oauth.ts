import { vi } from 'vitest'
import { createOAuthFixture } from './mcp-oauth-fixture'
export { OAuthTestKv, oauthOwner, oauthOther, oauthIssuer, oauthRedirect } from './mcp-oauth-fixture'

export const oauthFixture = (databaseUrl?: string) => createOAuthFixture(databaseUrl, (name, value) => {
  vi.stubGlobal(name, name === 'fetch' && typeof value === 'function' ? vi.fn(value) : value)
})
