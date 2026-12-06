import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import type { AuthEnv } from '../../worker/auth'

export const testIssuer = 'https://lifespace-test.cloudflareaccess.com'
export const testAudience = 'a'.repeat(64)
export const testOrigin = 'http://localhost'
export const testOwner = '00000000-0000-4000-8000-000000000001'
export const testCertPath = '/cdn-cgi/access/certs'
const mappingsKey = 'ACCESS_EMAIL_OWNER_MAPPINGS'
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
const jwk = { ...keys.publicKey.export({ format: 'jwk' }), alg: 'RS256', use: 'sig', kid: 'local-fixture-key' }
export const testJwks = () => Response.json({ keys: [jwk] })
export const isTestJwks = (input: string | URL | Request) => String(input instanceof Request ? input.url : input) === testIssuer + testCertPath
export function testSubject(owner: string) {
  const hash = createHash('sha256').update('test-access-subject:' + owner).digest('hex')
  return `${hash.slice(0,8)}-${hash.slice(8,12)}-4${hash.slice(13,16)}-8${hash.slice(17,20)}-${hash.slice(20,32)}`
}
export const testEmail = (owner: string) => owner === testOwner ? 'demo@example.com' : `${owner}@example.invalid`
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
export function testAssertion(owner = testOwner, email = testEmail(owner), claims: Record<string, unknown> = {}, header: Record<string, unknown> = {}) {
  const data = `${encode({ alg: 'RS256', typ: 'JWT', kid: jwk.kid, ...header })}.${encode({ iss: testIssuer, aud: [testAudience], type: 'app', sub: testSubject(owner), email, iat: 1, nbf: 1, exp: 4102444800, ...claims })}`
  return `${data}.${sign('RSA-SHA256', Buffer.from(data), keys.privateKey).toString('base64url')}`
}
export function testAccessHeaders(owner = testOwner, email = testEmail(owner), origin = testOrigin) {
  return { 'Cf-Access-Jwt-Assertion': testAssertion(owner, email), 'X-LifeSpace-Owner': owner, Origin: origin, 'Content-Type': 'application/json' }
}
type TestMapping = string | { email: string; ownerId: string }
export class AuthTestKv {
  value: string | null
  failReads = false
  reads = 0
  constructor(owners: TestMapping[] = [testOwner]) {
    this.value = JSON.stringify(owners.map(owner => typeof owner === 'string' ? { email: testEmail(owner), ownerId: owner } : owner))
  }
  add(ownerId: string, email = testEmail(ownerId)) {
    const entries = JSON.parse(this.value ?? '[]') as { email: string; ownerId: string }[]
    const existing = entries.find(entry => entry.ownerId === ownerId)
    if (existing && existing.email !== email) throw new Error('conflicting synthetic identity')
    if (!existing) this.value = JSON.stringify([...entries, { email, ownerId }])
  }
  async get(key: string) {
    this.reads++
    if (this.failReads) throw new Error('synthetic KV failure')
    return key === mappingsKey ? this.value : null
  }
  binding() { return this as unknown as KVNamespace }
}
export function authEnv<T extends Partial<CloudflareEnv>>(extra: T, owners: TestMapping[] = [testOwner], origin = testOrigin): T & AuthEnv & { AUTH_KV: KVNamespace } {
  return { ACCESS_ISSUER: testIssuer, ACCESS_AUD: testAudience, ACCESS_APP_ORIGIN: origin, ...extra, AUTH_KV: new AuthTestKv(owners).binding() }
}
