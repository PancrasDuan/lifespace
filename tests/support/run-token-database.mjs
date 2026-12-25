import { spawn } from 'node:child_process'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SignJWT } from 'jose'
import pg from 'pg'
import { auditTokenMigrations } from './token-migration-audit.mjs'

// Never accepts a database URL; every run creates and deletes its own local cluster.
const work = await mkdtemp(join(tmpdir(), 'lifespace-token-db-'))
const bin = n => process.env.POSTGRES_BIN ? join(process.env.POSTGRES_BIN, n) : n
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('PG') && !k.startsWith('TOKEN_DB_')))
const freePort = async () => {
  const s = createServer(); s.listen(0, '127.0.0.1'); await once(s, 'listening')
  const port = s.address().port; await new Promise(r => s.close(r)); return port
}
const run = async (cmd, args, options = {}) => {
  const child = spawn(cmd, args, { env, stdio: ['ignore', 'pipe', 'pipe'], ...options })
  let output = ''; child.stdout?.on('data', c => output += c); child.stderr?.on('data', c => output += c)
  const [code] = await once(child, 'exit')
  if (code !== 0) throw new Error(`${cmd} failed (${code}): ${output.slice(-3000)}`)
}
let client, rest, started = false
try {
  const port = await freePort()
  await run(bin('initdb'), ['-D', work, '-U', 'postgres', '-A', 'trust', '--no-locale', '--encoding=UTF8'])
  await run(bin('pg_ctl'), ['-D', work, '-l', join(work, 'postgres.log'), '-o', `-h 127.0.0.1 -p ${port} -c unix_socket_directories=''`, '-w', '-t', '15', 'start'])
  started = true
  const url = `postgresql://postgres@127.0.0.1:${port}/postgres`
  client = new pg.Client({ connectionString: url, ssl: false }); await client.connect()
  const version = (await client.query('show server_version')).rows[0].server_version
  assert.match(version, /^17\./)
  await client.query("create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls; create role authenticator login noinherit; grant anon, authenticated, service_role to authenticator; create schema extensions; grant usage on schema public to anon,authenticated,service_role;")
  const files = (await readdir('db/token/migrations')).filter(f => f.endsWith('.sql')).sort()
  if (!files.length) throw new Error('Missing Token migration')
  for (const file of files) await client.query(await readFile(join('db/token/migrations', file), 'utf8'))
  await auditTokenMigrations(client, url, files, work, bin)
  const jwtSecret = randomBytes(32).toString('hex')
  const restPort = await freePort()
  rest = spawn(process.env.POSTGREST_BIN || 'postgrest', [], { env: { ...env, PGRST_DB_URI: `postgresql://authenticator@127.0.0.1:${port}/postgres`, PGRST_DB_ANON_ROLE: 'anon', PGRST_DB_SCHEMAS: 'public', PGRST_SERVER_HOST: '127.0.0.1', PGRST_SERVER_PORT: String(restPort), PGRST_JWT_SECRET: jwtSecret }, stdio: 'ignore' })
  let restError
  rest.on('error', error => { restError = error })
  const rpcUrl = `http://127.0.0.1:${restPort}`
  const deadline = Date.now() + 15000
  for (;;) {
    if (restError) throw restError
    try { if ((await fetch(rpcUrl, { signal: AbortSignal.timeout(500) })).ok) break } catch {}
    if (Date.now() > deadline || rest.exitCode !== null) throw new Error('PostgREST did not become ready')
    await new Promise(r => setTimeout(r, 100))
  }
  console.log(`Token isolated PostgreSQL ${version}; real PostgREST enabled`)
  const rpc = async (role, method, payload) => {
    const jwt = await new SignJWT({ role }).setProtectedHeader({ alg: 'HS256' }).sign(new TextEncoder().encode(jwtSecret))
    return fetch(rpcUrl + '/rpc/tokscale_' + method, {
      method: 'POST', headers: { Authorization: 'Bearer ' + jwt, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
  }
  const payload = {
    p_device_id: 'test', p_device_name: null, p_cli_version: '1', p_time_metrics: null,
    p_clients: [{ date: '2026-12-01', client: 'a', models: [{ modelId: 'm', cost: 1 }] }],
    p_activity: [{ date: '2026-12-01', active_time_ms: 0 }],
  }
  for (const role of ['anon', 'authenticated']) {
    for (const [method, body] of [['submit_upsert', payload], ['dashboard_read', {}]]) {
      assert([401, 403].includes((await rpc(role, method, body)).status))
    }
  }
  const submit = body => rpc('service_role', 'submit_upsert', body)
  const read = async () => (await rpc('service_role', 'dashboard_read', {})).json()
  assert.equal(await (await submit(payload)).json(), true)
  const first = await read()
  assert.equal(first.devices[0].device_id, 'test')
  assert.deepEqual(first.dailyClients[0].models, payload.p_clients[0].models)
  assert.equal(first.dailyActivity[0].active_time_ms, 0)
  assert(Number.isFinite(Date.parse(first.serverTime)))
  assert.equal(await (await submit(payload)).json(), true)
  assert.deepEqual((await read()).dailyClients, first.dailyClients)
  assert.equal((await submit({ ...payload, p_device_name: 'rollback', p_activity: [{ date: '2026-12-01', active_time_ms: -1 }] })).ok, false)
  assert.equal((await read()).devices[0].device_name, null)
  console.log('PASS: isolated Token RPC round trip, permissions, replay and rollback')
} finally {
  if (rest?.pid && rest.exitCode === null && rest.signalCode === null) { rest.kill('SIGTERM'); await once(rest, 'exit') }
  await client?.end()
  if (started) await run(bin('pg_ctl'), ['-D', work, '-m', 'immediate', '-w', 'stop'])
  await rm(work, { recursive: true, force: true })
}
