import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import pg from 'pg'

// Three actual builds, one disposable PG17 database and one workerd KV state.
// Source comes exclusively from fixed commits, never from working-tree files.
const root = resolve(import.meta.dirname, '../..')
const baseline = '86ea818e98c9b061762e01868963dce2d7bce763'
const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
assert.equal(git(['status', '--porcelain', '--untracked-files=all']), '', 'commit the fixed candidate before running this evidence')
const candidateSha = git(['rev-parse', 'HEAD'])
const work = await mkdtemp(join(tmpdir(), 'lifespace-mcp-scope-'))
const env = { PATH: process.env.PATH, HOME: work, XDG_CONFIG_HOME: work, XDG_CACHE_HOME: work,
  ...(process.env.LD_LIBRARY_PATH ? { LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH } : {}) }
const run = (command, args, cwd = root, extra = {}) => execFileSync(command, args,
  { cwd, env: { ...env, ...extra }, stdio: 'inherit' })
const bin = name => process.env.POSTGRES_BIN ? join(process.env.POSTGRES_BIN, name) : name
const freePort = async () => {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  await new Promise(resolve => server.close(resolve))
  return port
}
const baselineSource = join(work, 'baseline'), candidate = join(work, 'candidate'), future = join(work, 'test-only')
const builds = [baselineSource, candidate, future]
let db, rest, started = false
const data = join(work, 'pg')
try {
  for (const directory of builds) await mkdir(directory)
  const archive = join(work, 'baseline.tar')
  for (const [commit, directory] of [[baseline, baselineSource], [candidateSha, candidate]]) {
    run('git', ['archive', '-o', archive, commit, '--', 'src', 'worker', 'public', 'scripts', 'build-plugins',
      'index.html', 'package.json', 'package-lock.json', 'vite.config.ts', 'wrangler.jsonc', 'tsconfig.json', 'worker-configuration.d.ts',
      ...(directory === candidate ? ['tests', 'db/agent/migrations', 'vitest.config.ts', 'playwright.config.ts'] : [])])
    run('tar', ['-xf', archive, '-C', directory])
    await rm(archive)
  }
  await cp(candidate, future, { recursive: true })
  const testNames = Array.from({ length: 25 }, (_, i) => 'synthetic:' + String(i).padStart(2, '0') + 'x'.repeat(52))
  const shared = join(future, 'src/shared/mcp-oauth.ts')
  const source = await readFile(shared, 'utf8')
  const labels = testNames.map(name => `  '${name}': { name: 'Synthetic test only', description: 'Never publish' },`).join('\n')
  const extended = source.replace('] as const', `, ${testNames.map(name => JSON.stringify(name)).join(', ')}] as const`)
    .replace(/\n}\s*$/, `\n${labels}\n}\n`)
  assert.notEqual(source, extended)
  await writeFile(shared, extended)
  console.log('Fixed source commits:', baseline, candidateSha, 'test-only registry SHA-256:', createHash('sha256').update(extended).digest('hex'))
  for (const directory of builds) {
    await symlink(join(root, 'node_modules'), join(directory, 'node_modules'))
    run(process.execPath, ['node_modules/vite/bin/vite.js', 'build'], directory, { WRANGLER_LOG_PATH: join(directory, 'wrangler.log') })
    const dist = join(directory, 'dist')
    const hash = createHash('sha256')
    for (const path of (await readdir(dist, { recursive: true, withFileTypes: true }))
      .filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name).slice(dist.length + 1)).sort()) {
      hash.update(path).update('\0').update(createHash('sha256').update(await readFile(join(dist, path))).digest())
    }
    console.log('Artifact SHA-256:', directory.split('/').at(-1), hash.digest('hex'))
  }
  const pgPort = await freePort()
  run(bin('initdb'), ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale', '--encoding=UTF8'])
  run(bin('pg_ctl'), ['-D', data, '-l', join(work, 'postgres.log'), '-o', `-h 127.0.0.1 -p ${pgPort} -c unix_socket_directories=''`, '-w', 'start'])
  started = true
  db = new pg.Client({ host: '127.0.0.1', port: pgPort, user: 'postgres', database: 'postgres', password: '', ssl: false })
  await db.connect()
  assert.match((await db.query('show server_version')).rows[0].server_version, /^17\./)
  await db.query('create role anon; create role authenticated; create role service_role bypassrls; grant usage on schema public to service_role; create schema auth; create table auth.users(id uuid primary key)')
  const agent = join(candidate, 'db/agent/migrations')
  for (const file of ['20261106031343_agent_access_bindings.sql', '20261114130000_agent_oauth_grants.sql', '20261115151152_retire_legacy_agent_bindings.sql', '20261117000000_mcp_ledger_entries_read_scope.sql', '20261201000000_mcp_adventure_scopes.sql']) {
    await db.query(await readFile(join(agent, file), 'utf8'))
  }
  const owner = crypto.randomUUID()
  await db.query('insert into auth.users(id) values($1)', [owner])
  const rpcPort = await freePort()
  const uri = `http://127.0.0.1:${rpcPort}`
  rest = spawn(process.env.POSTGREST_BIN || 'postgrest', [], { cwd: work, stdio: ['ignore', 'ignore', 'inherit'],
    env: { ...env, PGRST_DB_URI: `postgres://postgres@127.0.0.1:${pgPort}/postgres`, PGRST_DB_ANON_ROLE: 'service_role',
      PGRST_DB_SCHEMAS: 'public', PGRST_SERVER_HOST: '127.0.0.1', PGRST_SERVER_PORT: String(rpcPort), PGRST_LOG_LEVEL: 'crit' } })
  let ready = false
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(uri, { signal: AbortSignal.timeout(500) })).ok) { ready = true; break } } catch {}
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.ok(ready, 'isolated PostgREST must be ready')
  const report = join(work, 'scope-runtime-results.json')
  run(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', 'tests/api/mcp-scope-governance-runtime.test.ts',
    '--reporter=default', '--reporter=json', '--outputFile.json=' + report], candidate,
    { MCP_SCOPE_TEST_WORK: work, MCP_SCOPE_TEST_PG_PORT: String(pgPort), MCP_SCOPE_TEST_RPC: uri, MCP_SCOPE_TEST_OWNER: owner,
      MCP_SCOPE_TEST_PG_BIN: process.env.POSTGRES_BIN || '',
      MCP_SCOPE_TEST_NAMES: JSON.stringify(testNames) })
  const results = JSON.parse(await readFile(report, 'utf8'))
  assert.equal(results.numPassedTests, 1)
  assert.equal(results.numPendingTests, 0)
  assert.equal(results.numFailedTests, 0)
  if (process.argv.includes('--browser')) {
    const chromium = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
    run(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', 'mcp-oauth.spec.ts', '--timeout=45000',
      '--output=' + join(root, '.cache/mcp-scope-browser-results')], candidate,
      { PLAYWRIGHT_PORT: String(await freePort()), ...(chromium ? { PLAYWRIGHT_CHROMIUM_EXECUTABLE: chromium } : {}) })
  }
} finally {
  if (rest && rest.exitCode === null) { rest.kill('SIGTERM'); await once(rest, 'exit') }
  await db?.end()
  if (started) run(bin('pg_ctl'), ['-D', data, '-m', 'immediate', '-w', 'stop'])
  await rm(work, { recursive: true, force: true })
}
