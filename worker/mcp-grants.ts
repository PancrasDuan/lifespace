import { z } from 'zod'
import { mcpGrantScopesSchema, mcpScopeHistorySchema, sameMcpScopeSet } from '../src/shared/mcp-oauth'
import { publicConfig } from './auth'
import { readBoundedBody } from './read-body'
import { oauthUnavailable, type OAuthEnv } from './mcp-oauth-config'

const boundedText = (min: number, max: number) => z.string().refine(value => {
  const length = Array.from(value).length
  return length >= min && length <= max
})
const timestamp = z.iso.datetime({ offset: true })
const grantHistorySchema = z.object({
  id: z.uuid(), ownerId: z.uuid(), clientId: boundedText(1, 2048), clientName: boundedText(0, 200), resource: boundedText(1, 2048),
  scopes: mcpScopeHistorySchema, createdAt: timestamp, expiresAt: timestamp, revokedAt: timestamp.nullable(),
  providerGrantId: boundedText(1, 128).nullable(),
})
const grantSchema = grantHistorySchema.extend({ scopes: mcpGrantScopesSchema })
const createSchema = grantSchema.pick({ id: true, ownerId: true, clientId: true, clientName: true, resource: true, scopes: true })
const revocationSchema = grantHistorySchema.pick({ id: true, ownerId: true, providerGrantId: true }).extend({ revokedAt: timestamp })
export type McpGrant = z.infer<typeof grantSchema>

async function rpc<T>(env: OAuthEnv, name: string, params: object, schema: z.ZodType<T>): Promise<T> {
  if (!env.SUPABASE_SECRET_KEY) throw oauthUnavailable()
  const base = publicConfig(env).url
  const headers = new Headers({ apikey: env.SUPABASE_SECRET_KEY, 'Content-Type': 'application/json' })
  if (env.SUPABASE_SECRET_KEY.startsWith('eyJ')) headers.set('Authorization', `Bearer ${env.SUPABASE_SECRET_KEY}`)
  try {
    const response = await fetch(`${base}/rest/v1/rpc/${name}`, {
      method: 'POST', headers, body: JSON.stringify(params), redirect: 'manual', signal: AbortSignal.timeout(5000),
    })
    if (!response.ok || !response.body) throw oauthUnavailable()
    return schema.parse(JSON.parse(await readBoundedBody(response.body, 524288, 5000)))
  } catch { throw oauthUnavailable() }
}
export async function createMcpGrant(env: OAuthEnv, input: z.infer<typeof createSchema>, consentHash: string) {
  const parsed = createSchema.safeParse(input)
  if (!parsed.success) throw oauthUnavailable()
  const grant = parsed.data
  const created = await rpc(env, 'agent_oauth_grant_create', { p_id: grant.id, p_owner: grant.ownerId, p_client: grant.clientId, p_name: grant.clientName, p_resource: grant.resource, p_scopes: grant.scopes, p_consent_hash: consentHash }, grantSchema)
  if (created.id !== grant.id || created.ownerId !== grant.ownerId || created.clientId !== grant.clientId ||
    created.clientName !== grant.clientName || created.resource !== grant.resource || created.revokedAt !== null ||
    created.providerGrantId !== null || !sameMcpScopeSet(created.scopes, grant.scopes)) throw oauthUnavailable()
  return created
}
export async function checkMcpGrant(env: OAuthEnv, id: string, ownerId: string, clientId: string, resource: string, providerGrantId?: string, exchangeCode = false) {
  const grant = await rpc(env, 'agent_oauth_grant_check', { p_id: id, p_owner: ownerId, p_client: clientId, p_resource: resource, p_provider_grant: providerGrantId ?? null, p_exchange_code: exchangeCode }, grantSchema.nullable())
  if (grant && (grant.id !== id || grant.ownerId !== ownerId || grant.clientId !== clientId || grant.resource !== resource ||
    grant.revokedAt !== null || (providerGrantId !== undefined && grant.providerGrantId !== providerGrantId))) throw oauthUnavailable()
  return grant
}
export async function listMcpGrants(env: OAuthEnv, ownerId: string, before?: string, beforeId?: string) {
  const grants = await rpc(env, 'agent_oauth_grants_list', { p_owner: ownerId, p_before: before ?? null, p_before_id: beforeId ?? null }, z.array(grantHistorySchema).max(21))
  if (grants.some(grant => grant.ownerId !== ownerId)) throw oauthUnavailable()
  return grants.map(grant => ({ ...grant, scopeState: mcpGrantScopesSchema.safeParse(grant.scopes).success ? 'recognized' as const : 'unsupported' as const }))
}
export async function revokeMcpGrant(env: OAuthEnv, id: string, ownerId: string) {
  const grant = await rpc(env, 'agent_oauth_grant_revoke', { p_id: id, p_owner: ownerId }, revocationSchema.nullable())
  if (grant && (grant.id !== id || grant.ownerId !== ownerId)) throw oauthUnavailable()
  return grant
}
