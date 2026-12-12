import { createRemoteJWKSet, customFetch, errors, jwtVerify } from 'jose'
import { z } from 'zod'
import { requestOriginError } from '../src/shared/request-origin-error'
import { ApiError } from './upstream'
import { traceUpstreamFailure, traceUpstreamStatus, upstreamFailureType } from './trace'

export type AuthEnv = Partial<CloudflareEnv>
export type Identity = { id: string; email: string }
export const ownerHeader = 'X-LifeSpace-Owner'
export const ownerMappingsKey = 'ACCESS_EMAIL_OWNER_MAPPINGS'
const unavailable = () => new ApiError('AUTH_UNAVAILABLE', '认证服务暂时不可用，请稍后重试', 503)
const invalid = () => new ApiError('AUTH_INVALID', '登录已失效，请重新登录', 401)
const denied = () => new ApiError('AUTH_DENIED', '此账户暂未获准访问', 403)
const uuid = z.uuid().refine(value => value === value.toLowerCase())
const issuerSchema = z.string().regex(/^https:\/\/[a-z0-9][a-z0-9-]*\.cloudflareaccess\.com$/)
const mappingSchema = z.array(z.strictObject({ email: z.email().refine(value => value === value.toLowerCase()), ownerId: uuid }))
const claimsSchema = z.object({
  iss: issuerSchema, aud: z.tuple([z.string()]), type: z.literal('app'), sub: uuid, email: z.email(),
  iat: z.number().int().nonnegative(), exp: z.number().int().positive(), nbf: z.number().int().nonnegative().optional(),
  common_name: z.never().optional(),
})

function accessConfig(env: AuthEnv) {
  const issuer = issuerSchema.safeParse(env.ACCESS_ISSUER)
  const audience = env.ACCESS_AUD
  if (!issuer.success || !audience || !/^[0-9a-f]{64}$/.test(audience)) throw unavailable()
  return { issuer: issuer.data, audience }
}

async function ownerFor(env: AuthEnv, email: string): Promise<string> {
  if (!env.AUTH_KV) throw unavailable()
  let mappings: z.infer<typeof mappingSchema>
  try {
    const raw = await env.AUTH_KV.get(ownerMappingsKey)
    if (raw === null) throw unavailable()
    mappings = mappingSchema.parse(JSON.parse(raw))
    // Only administrator-provisioned email bindings; never look up an owner from Auth or create a binding on login.
    if (new Set(mappings.map(entry => entry.email)).size !== mappings.length ||
      new Set(mappings.map(entry => entry.ownerId)).size !== mappings.length) throw unavailable()
  } catch { throw unavailable() }
  const entry = mappings.find(mapping => mapping.email === email)
  if (!entry) throw denied()
  return entry.ownerId
}

export async function verifyIdentity(env: AuthEnv, assertion: string | undefined): Promise<Identity> {
  if (!assertion) throw new ApiError('AUTH_REQUIRED', '请先登录', 401)
  if (assertion.length > 16384 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(assertion)) throw invalid()
  const { issuer, audience } = accessConfig(env)
  // Fetch from the configured team only, never a URL supplied by the token.
  // A request-local resolver avoids sharing a Worker fetch across request contexts.
  const keys = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`), { timeoutDuration: 5000, [customFetch]: async (url, init) => {
    try {
      const response = await fetch(url, init)
      if (!response.ok) traceUpstreamStatus(response.status)
      return response
    } catch (error) { traceUpstreamFailure(upstreamFailureType(error)); throw error }
  } })
  let payload: unknown
  try {
    const verified = await jwtVerify(assertion, keys, { issuer, audience, algorithms: ['RS256'], requiredClaims: ['iat', 'exp', 'sub'] })
    // RFC 7519 §5.1 defines typ as optional. If present it must be JWT;
    // the signed Access payload type=app remains mandatory below.
    if (!verified.protectedHeader.kid || (verified.protectedHeader.typ !== undefined && verified.protectedHeader.typ !== 'JWT')) throw invalid()
    payload = verified.payload
  } catch (error) {
    if (error instanceof ApiError) throw error
    if (error instanceof errors.JWTClaimValidationFailed || error instanceof errors.JWTExpired ||
      error instanceof errors.JWTInvalid || error instanceof errors.JWSInvalid || error instanceof errors.JWSSignatureVerificationFailed ||
      error instanceof errors.JOSEAlgNotAllowed || error instanceof errors.JWKSNoMatchingKey) throw invalid()
    if (error instanceof errors.JWKSTimeout) traceUpstreamFailure('timeout')
    else if (error instanceof errors.JWKSInvalid || error instanceof SyntaxError || (error instanceof errors.JOSEError && error.cause instanceof SyntaxError)) traceUpstreamFailure('invalid-response')
    throw unavailable()
  }
  const parsed = claimsSchema.safeParse(payload)
  const now = Math.floor(Date.now() / 1000)
  if (!parsed.success || parsed.data.aud[0] !== audience || parsed.data.iat > now ||
    parsed.data.exp <= parsed.data.iat || (parsed.data.nbf !== undefined && parsed.data.nbf >= parsed.data.exp)) throw invalid()
  const email = parsed.data.email.toLowerCase()
  return { id: await ownerFor(env, email), email }
}

export function verifyTargetOrigin(env: AuthEnv, request: Request): string {
  const configured = env.ACCESS_APP_ORIGIN
  let origin: URL
  try {
    origin = new URL(configured ?? '')
    if (origin.origin !== configured || (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)))) throw unavailable()
  } catch { throw unavailable() }
  if (new URL(request.url).origin !== origin.origin) throw denied()
  return origin.origin
}

// Cookie-authenticated browser requests must remain same-origin. MCP clients
// are not browsers and may omit Origin; browser-originated MCP is still checked.
export function verifyRequestBoundary(env: AuthEnv, request: Request, identity: Identity, mcp: boolean, me: boolean) {
  const origin = verifyTargetOrigin(env, request)
  const suppliedOrigin = request.headers.get('Origin')
  const site = request.headers.get('Sec-Fetch-Site')
  const requiresOrigin = !mcp && !['GET', 'HEAD'].includes(request.method)
  const invalidOrigin = suppliedOrigin !== origin && (requiresOrigin || suppliedOrigin !== null)
  if (invalidOrigin || (site !== null && site !== 'same-origin')) {
    throw mcp ? denied() : new ApiError(requestOriginError.code, requestOriginError.message, 403)
  }
  // Existing route parsers still require JSON and preserve their business-specific errors.
  if (!me && !mcp && request.headers.get(ownerHeader) !== identity.id) {
    throw new ApiError('AUTH_IDENTITY_CHANGED', '账户已变化，请重新验证后重新操作', 401)
  }
}
