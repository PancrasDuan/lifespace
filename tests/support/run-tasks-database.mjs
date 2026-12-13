import { spawn, execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import pg from 'pg'

async function port() {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  await new Promise((resolve) => server.close(resolve))
  return port
}
const bookmarks = process.argv.includes('--bookmarks')
const dir = await mkdtemp(join(tmpdir(), 'lifespace-tasks-'))
const dbPort = await port(),
  host = '127.0.0.1'
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('PG')))
const run = (cmd, ...args) => execFileSync(join(env.POSTGRES_BIN || '', cmd), ['-D', dir, ...args], { env, stdio: 'inherit' })
let rest, started
const db = new pg.Client({ host, port: dbPort, user: 'postgres', database: 'postgres', ssl: false })
try {
  run('initdb', '-U', 'postgres', '-A', 'trust', '--no-locale', '--encoding=UTF8')
  run('pg_ctl', '-l', join(dir, 'pg.log'), '-o', `-h ${host} -p ${dbPort} -c unix_socket_directories=''`, '-w', 'start')
  started = true
  await db.connect()
  assert.match((await db.query('show server_version')).rows[0].server_version, /^17\./)
  await db.query('create role anon; create role authenticated; create role service_role bypassrls')
  await db.query(await readFile(bookmarks ? 'db/bookmarks/create.sql' : 'db/tasks/create.sql', 'utf8'))
  if (!bookmarks) await db.query(await readFile('tests/database/tasks.sql', 'utf8'))
  const rpcPort = await port(),
    origin = `http://${host}:${rpcPort}`
  rest = spawn(env.POSTGREST_BIN || 'postgrest', [], {
    cwd: dir,
    stdio: 'inherit',
    env: {
      ...env,
      PGRST_DB_URI: `postgres://postgres@${host}:${dbPort}/postgres`,
      PGRST_DB_ANON_ROLE: 'service_role',
      PGRST_SERVER_HOST: host,
      PGRST_SERVER_PORT: String(rpcPort),
      PGRST_LOG_LEVEL: 'crit',
    },
  })
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(origin)
        .then((r) => r.ok)
        .catch(() => false)
    )
      break
    await delay(50)
  }
  const child = spawn(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', bookmarks ? 'tests/api/bookmarks-database.test.ts' : 'tests/api/task-space-database.test.ts'], {
    stdio: 'inherit',
    env: { ...env, [bookmarks ? 'BOOKMARKS_LOCAL_RPC' : 'TASKS_LOCAL_RPC']: origin },
  })
  assert.equal((await once(child, 'exit'))[0], 0)
} finally {
  if (rest && rest.exitCode === null) rest.kill()
  await db.end()
  if (started) run('pg_ctl', '-m', 'fast', '-w', 'stop')
  await rm(dir, { recursive: true, force: true })
}
