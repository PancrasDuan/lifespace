import { expect, test } from 'vitest'
import { Miniflare, Response as RuntimeResponse, convertV4MiniflareOptions } from 'miniflare'
import { createHash, randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { isDeepStrictEqual } from 'node:util'
import { join } from 'node:path'
import { readFile, readdir } from 'node:fs/promises'
// @ts-expect-error pg is only used by the isolated Node database harness.
import pg from 'pg'
import { mcpScopes } from '../../src/shared/mcp-oauth'

// Run only through tests/support/run-mcp-scope-governance.mjs, which creates
// the three isolated builds and a fresh local database with synthetic users.
const work = process.env.MCP_SCOPE_TEST_WORK
test.skipIf(!work)('真实旧版同意、治理迁移、测试专用新 scope 与回退共享同一数据库和 KV', async () => {
  const issuer = 'https://scope-runtime.example.invalid'
  const resource = issuer + '/api/agent/mcp'
  const owner = process.env.MCP_SCOPE_TEST_OWNER!
  const rpc = new URL(process.env.MCP_SCOPE_TEST_RPC!)
  expect(rpc.hostname).toBe('127.0.0.1')
  const futureNames = JSON.parse(process.env.MCP_SCOPE_TEST_NAMES!) as string[]
  expect(futureNames).toHaveLength(25)
  const selected = [...mcpScopes, ...futureNames]
  expect(selected).toHaveLength(32)
  const user = { id: owner, email: 'scope-runtime@example.invalid', email_confirmed_at: '2026-01-01T00:00:00Z', is_anonymous: false }
  const env = { MCP_OAUTH_ISSUER: issuer, MCP_OAUTH_DCR_ENABLED: 'true', SUPABASE_URL: 'https://scope-auth.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_scope-test-only', SUPABASE_SECRET_KEY: 'sb_secret_scope-test-only' }
  const db = new pg.Client({ host: '127.0.0.1', port: Number(process.env.MCP_SCOPE_TEST_PG_PORT), user: 'postgres', database: 'postgres', password: '', ssl: false })
  await db.connect()
  const facts = async (connection = db) => (await connection.query('select to_jsonb(g) as fact from public.agent_oauth_grants g order by id')).rows as { fact: Record<string, unknown> }[]
  // A first-enable check scans all history for collisions, and checks every
  // active grant against the old canonical set (D1 already enforces shape).
  const firstEnable = async (connection = db) => (await connection.query(`select
    count(*) filter(where scopes && $1::text[])::int collisions,
    count(*) filter(where revoked_at is null and expires_at > statement_timestamp()
      and (not (scopes <@ $2::text[]) or cardinality(scopes) <>
        (select count(distinct s) from unnest(scopes) s)))::int invalid
    from public.agent_oauth_grants`, [futureNames, mcpScopes])).rows[0]
  const restoreGate = async (connection: typeof db, expected: Awaited<ReturnType<typeof facts>>) => {
    const invalid = (await connection.query(`select count(*)::int invalid
      from public.agent_oauth_grants where revoked_at is null and expires_at > statement_timestamp()
      and (not (scopes <@ $1::text[]) or cardinality(scopes) <>
        (select count(distinct s) from unnest(scopes) s))`, [selected])).rows[0].invalid
    return invalid === 0 && isDeepStrictEqual(await facts(connection), expected)
  }
  const structure = async (connection: typeof db) => (await connection.query(`select jsonb_build_object(
    'columns',(select jsonb_agg(jsonb_build_array(attname,atttypid::regtype::text,attnotnull,attacl::text,pg_get_expr(d.adbin,d.adrelid)) order by attnum)
      from pg_attribute a left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum where attrelid='public.agent_oauth_grants'::regclass and attnum>0 and not attisdropped),
    'constraints',(select jsonb_agg(jsonb_build_array(conname,pg_get_constraintdef(oid),convalidated) order by conname)
      from pg_constraint where conrelid='public.agent_oauth_grants'::regclass and conname<>'agent_oauth_grants_scopes_check'),
    'acl',(select jsonb_build_array(coalesce(relacl,acldefault('r',relowner))::text,relrowsecurity,relforcerowsecurity)
      from pg_class where oid='public.agent_oauth_grants'::regclass),
    'policies',(select coalesce(jsonb_agg(to_jsonb(p) order by policyname),'[]') from pg_policies p where schemaname='public' and tablename='agent_oauth_grants'),
    'indexes',(select jsonb_agg(indexdef order by indexname) from pg_indexes where schemaname='public' and tablename='agent_oauth_grants'),
    'functions',(select jsonb_agg(jsonb_build_array(p.oid::regprocedure::text,pg_get_functiondef(p.oid),proacl::text) order by proname)
      from pg_proc p where pronamespace='public'::regnamespace and proname like 'agent_oauth_%')
  ) result`)).rows[0].result
  const options = async (variant: string) => {
    const build = join(work!, variant, 'dist')
    const worker = join(build, 'lifespace')
    const files = await readdir(worker, { recursive: true })
    const modules = ['index.js', ...files.filter(path => path.endsWith('.js') && path !== 'index.js')].map(path => ({ type: 'ESModule' as const, path: join(worker, path) }))
    return convertV4MiniflareOptions({ workers: [{
      name: 'lifespace-scope-runtime-test', modules, modulesRoot: worker,
      compatibilityDate: '2026-10-01', compatibilityFlags: ['nodejs_compat', 'global_fetch_strictly_public'],
      bindings: env, kvNamespaces: ['AUTH_KV', 'OAUTH_KV', 'HOROSCOPE_KV'],
      assets: { directory: join(build, 'client'), binding: 'ASSETS', run_worker_first: ['/api/*', '/oauth/*', '/.well-known/*'], routerConfig: { has_user_worker: true }, assetConfig: { not_found_handling: 'single-page-application' } },
      outboundService: async request => {
        const url = new URL(request.url)
        if (url.origin !== env.SUPABASE_URL) throw new Error('only the synthetic Auth and isolated RPC upstream are allowed')
        if (url.pathname === '/auth/v1/user' || url.pathname === '/auth/v1/admin/users/' + owner) return new RuntimeResponse(JSON.stringify(user), { headers: { 'Content-Type': 'application/json' } })
        if (!url.pathname.startsWith('/rest/v1/rpc/agent_oauth_')) throw new Error('scope test does not execute business writes')
        const response = await fetch(new URL(url.pathname.replace('/rest/v1', ''), rpc), {
          method: request.method, headers: Object.fromEntries(request.headers), body: await request.text(),
        })
        return new RuntimeResponse(await response.arrayBuffer(), { status: response.status, headers: Object.fromEntries(response.headers) })
      },
    }] })
  }
  const runtime = new Miniflare(await options('baseline'))
  try {
    await (await runtime.getKVNamespace('AUTH_KV')).put('AUTH_ALLOWED_EMAILS', user.email)
    const request = (path: string, init?: Parameters<Miniflare['dispatchFetch']>[1]) => runtime.dispatchFetch(new URL(path, issuer).href, init)
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
    const session = `${encode({ alg: 'HS256' })}.${encode({ sub: owner, session_id: owner, exp: 4102444800 })}.scope-runtime-test`
    const browser = (path: string, body?: object, cookie = '') => request(path, { method: body ? 'POST' : 'GET',
      headers: { Origin: issuer, Authorization: `Bearer ${session}`, 'Content-Type': 'application/json', Cookie: cookie },
      body: body ? JSON.stringify(body) : undefined })
    const exchange = (params: Record<string, string>) => request('/oauth/token', { method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params) })
    const redirectUri = 'http://127.0.0.1:19234/callback'
    const registration = await request('/oauth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_name: 'Scope runtime synthetic client', redirect_uris: [redirectUri], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }) })
    expect(registration.status).toBe(201)
    const { client_id: clientId } = await registration.json() as { client_id: string }
    type Credentials = { access_token: string; refresh_token: string; scope: string }
    const consent = async (scopes: readonly string[]) => {
      const verifier = randomBytes(32).toString('base64url')
      const query = '?' + new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code',
        resource, scope: scopes.join(' '), code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') })
      const start = await browser('/api/oauth/consent/start', { query })
      expect(start.status).toBe(200)
      const { handle } = await start.json() as { handle: string }
      const cookie = start.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
      const approved = await browser('/api/oauth/consent/finish', { handle, decision: 'approve', scopes }, cookie)
      expect(approved.status).toBe(200)
      const { redirectTo } = await approved.json() as { redirectTo: string }
      const result = await exchange({ grant_type: 'authorization_code', client_id: clientId,
        code: new URL(redirectTo).searchParams.get('code')!, code_verifier: verifier, redirect_uri: redirectUri, scope: scopes.join(' ') })
      expect(result.status).toBe(200)
      return await result.json() as Credentials
    }
    const refresh = (credentials: Credentials, scope?: string) => exchange({ grant_type: 'refresh_token',
      refresh_token: credentials.refresh_token, client_id: clientId, ...(scope !== undefined ? { scope } : {}) })
    const mcp = (credentials: Credentials) => request('/api/agent/mcp', { method: 'POST', headers: { Origin: issuer,
      Authorization: `Bearer ${credentials.access_token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })
    const list = async () => {
      const response = await browser('/api/oauth/grants')
      expect(response.status).toBe(200)
      return (await response.json() as { grants: { id: string; scopes: string[]; scopeState?: string; revokedAt: string | null }[] }).grants
    }
    const meta = async () => (await (await request('/.well-known/oauth-authorization-server')).json() as { scopes_supported: string[] }).scopes_supported

    expect(await meta()).toEqual(mcpScopes)
    const old = await consent(mcpScopes.slice(0, 2))
    expect((await mcp(old)).status).toBe(200)
    const before = await facts()
    const oldId = (await list())[0].id
    // W0 itself issues the narrowed credential; do not substitute a W1 token
    // for an already valid legacy connection.
    const narrowed = await refresh(old, mcpScopes[0])
    expect(narrowed.status).toBe(200)
    const narrow = await narrowed.json() as Credentials
    expect(narrow.scope).toBe(mcpScopes[0])
    expect((await mcp(narrow)).status).toBe(200)
    expect(await facts()).toEqual(before)
    // Restore a real synthetic D0 backup before applying D1. No backup of
    // production records is involved; the restored database is isolated too.
    const dump = join(work!, 'agent-d0.dump')
    const pgBin = (name: string) => process.env.MCP_SCOPE_TEST_PG_BIN ? join(process.env.MCP_SCOPE_TEST_PG_BIN, name) : name
    const pgArgs = ['-h', '127.0.0.1', '-p', process.env.MCP_SCOPE_TEST_PG_PORT!, '-U', 'postgres']
    execFileSync(pgBin('pg_dump'), [...pgArgs, '-Fc', '-f', dump, 'postgres'])
    await db.query('create database scope_restore')
    execFileSync(pgBin('pg_restore'), [...pgArgs, '--exit-on-error', '-d', 'scope_restore', dump])
    const restored = new pg.Client({ host: '127.0.0.1', port: Number(process.env.MCP_SCOPE_TEST_PG_PORT), user: 'postgres', database: 'scope_restore', password: '', ssl: false })
    await restored.connect()
    const migration = await readFile('db/agent/migrations/20261202000000_mcp_scope_structure.sql', 'utf8')
    const beforeSchema = await structure(db)
    try {
      expect(await facts(restored)).toEqual(before)
      expect(await structure(restored)).toEqual(beforeSchema)
      await restored.query(migration)
      expect(await facts(restored)).toEqual(before)
      expect(await structure(restored)).toEqual(beforeSchema)
      expect(await firstEnable(restored)).toEqual({ collisions: 0, invalid: 0 })
      // Only normal test fixtures in the separate disposable restore: a
      // revoked candidate-name history still blocks the name; an active
      // noncanonical duplicate also blocks the full-set check.
      const fixture = async (scopes: string[]) => {
        const id = crypto.randomUUID()
        await restored.query('select public.agent_oauth_grant_create($1,$2,$3,$4,$5,$6,$7)',
          [id, owner, clientId, 'Synthetic history', resource, scopes, createHash('sha256').update(id).digest('hex')])
        return id
      }
      const collisionId = await fixture([futureNames[0]])
      await restored.query('select public.agent_oauth_grant_revoke($1,$2)', [collisionId, owner])
      expect(await firstEnable(restored)).toEqual({ collisions: 1, invalid: 0 })
      await fixture([mcpScopes[0], mcpScopes[0]])
      expect(await firstEnable(restored)).toEqual({ collisions: 1, invalid: 1 })
      await fixture(['synthetic:unregistered'])
      expect(await firstEnable(restored)).toEqual({ collisions: 1, invalid: 2 })
    } finally { await restored.end() }
    // Stopped-traffic D0 -> D1, then W1. No mixed-version requests and no
    // changes to grants or KV during the switch.
    await db.query(migration)
    expect(await facts()).toEqual(before)
    expect(await structure(db)).toEqual(beforeSchema)
    await runtime.setOptions(await options('candidate'))
    expect(await meta()).toEqual(mcpScopes)
    expect((await mcp(narrow)).status).toBe(200)
    expect((await list())[0]).toMatchObject({ id: oldId, scopeState: 'recognized' })
    const narrowedAgain = await refresh(narrow, mcpScopes[0])
    expect(narrowedAgain.status).toBe(200)
    const continuedNarrow = await narrowedAgain.json() as Credentials
    expect(continuedNarrow.scope).toBe(mcpScopes[0])
    expect(await facts()).toEqual(before)
    // Test the first-enable gate under a stopped, disposable write environment.
    expect(await firstEnable()).toEqual({ collisions: 0, invalid: 0 })
    await runtime.setOptions(await options('test-only'))
    expect(await meta()).toEqual(selected)
    const oldAgain = await refresh(continuedNarrow)
    expect(oldAgain.status).toBe(200)
    const continued = await oldAgain.json() as Credentials
    expect(continued.scope).toBe(mcpScopes.slice(0, 2).join(' '))
    // A new explicit consent on the same D1 schema accepts 32 entries within
    // the provider URL/body budgets; test-only names map to no real tool.
    const future = await consent(selected)
    expect(future.scope.split(' ')).toEqual(selected)
    expect((await mcp(future)).status).toBe(200)
    const futureId = (await list()).find(grant => grant.scopes.length === 32)!.id
    const all = await refresh(future, selected.join(' '))
    expect(all.status).toBe(200)
    const latest = await all.json() as Credentials
    expect(latest.scope.split(' ')).toEqual(selected)
    const limitedResponse = await refresh(latest, mcpScopes[0])
    expect(limitedResponse.status).toBe(200)
    const limited = await limitedResponse.json() as Credentials
    // Capture the complete approved provenance and lifecycle state before
    // this isolated compatibility/revocation exercise. Keep the old backup
    // for a restore-gate comparison only, never serve OAuth from it.
    const approved = await facts()
    const preRevokeDump = join(work!, 'agent-before-revoke.dump')
    execFileSync(pgBin('pg_dump'), [...pgArgs, '-Fc', '-f', preRevokeDump, 'postgres'])
    // Return to W1 without changing rows or granting partial permissions.
    await runtime.setOptions(await options('candidate'))
    expect((await mcp(continued)).status).toBe(200)
    expect((await mcp(latest)).status).toBe(401)
    expect((await mcp(limited)).status).toBe(503)
    const denied = await refresh(limited)
    expect(denied.status).toBe(503)
    expect((await list()).find(grant => grant.id === futureId)).toMatchObject({ scopeState: 'unsupported', scopes: selected, revokedAt: null })
    expect(await facts()).toEqual(approved)
    expect((await browser('/api/oauth/grants/revoke', { id: futureId })).status).toBe(200)
    expect((await list()).find(grant => grant.id === futureId)?.revokedAt).not.toBeNull()
    const afterRevocation = await facts()
    const revocation = afterRevocation.find(row => row.fact.id === futureId)?.fact.revoked_at
    expect(typeof revocation).toBe('string')
    // Full record comparison includes consent hash, owner, client, resource,
    // original scopes, timestamps, provider binding and one-use marker.
    const expected = approved.map(row => row.fact.id === futureId ? { fact: { ...row.fact, revoked_at: revocation } } : row)
    expect(afterRevocation).toEqual(expected)
    await db.query('create database scope_before_revoke')
    execFileSync(pgBin('pg_restore'), [...pgArgs, '--exit-on-error', '-d', 'scope_before_revoke', preRevokeDump])
    const stale = new pg.Client({ host: '127.0.0.1', port: Number(process.env.MCP_SCOPE_TEST_PG_PORT), user: 'postgres', database: 'scope_before_revoke', password: '', ssl: false })
    await stale.connect()
    try {
      expect(await facts(stale)).toEqual(approved)
      // Restoration is refused before any Worker switch: the source contains
      // an authorization lifecycle predating the committed revocation.
      expect(await restoreGate(stale, expected)).toBe(false)
      // A separate well-shaped synthetic source not in the captured
      // provenance must also fail exact reconciliation, even if names match.
      expect(await restoreGate(stale, approved)).toBe(true)
      const extraId = crypto.randomUUID()
      await stale.query('select public.agent_oauth_grant_create($1,$2,$3,$4,$5,$6,$7)',
        [extraId, owner, clientId, 'Synthetic provenance fixture', resource, [mcpScopes[0]], createHash('sha256').update(extraId).digest('hex')])
      expect(await restoreGate(stale, approved)).toBe(false)
    } finally { await stale.end() }
    // The actual database passes exact source/lifecycle reconciliation first.
    expect(await restoreGate(db, expected)).toBe(true)
    await runtime.setOptions(await options('test-only'))
    expect((await mcp(limited)).status).toBe(401)
    expect((await mcp(continued)).status).toBe(200)
  } finally { await runtime.dispose(); await db.end() }
}, 60000)
