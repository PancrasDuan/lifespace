import { tokscaleLogin, tokscaleSubmit } from './tokscale-submit'
import { callBookmarkTool } from './bookmark-mcp'
import { bookmarks } from './bookmarks'
import { taskSpace } from './task-space/index'
import { Hono, type Context } from 'hono'
import { startTokenRegistration, claimTokenRegistration, inspectTokenRegistration, decideTokenRegistration, disableTokenDevice, queryTokenDashboard, queryTokenDevices, summarizeTokenDashboard } from './token-usage'
import { listLedgerProjects, setLedgerProject, listLedger, detailLedger, createLedger, createLedgerEntry, createLedgerRefund, createLedgerTransfer, refundLedger, previewLedgerDelete, deleteLedger, listLedgerAccounts, readLedgerAccounts, readLedgerList, readLedgerDetail, createLedgerAccount, updateLedgerAccount } from './ledger'
import { readRecurringList, readRecurringParent, readRecurringChildren, readRecurringChild, readDateTaskList, readTaskList, readRewardSource, readGrowth, readTaskHistory, readMigrationOptions, readPlanning, previewPlanning, writePlanningAction, lookupPlanningReceipt, oldClientUnavailable } from './adventure/planning'
import { adventureActions } from '../src/shared/adventure-actions'
import { adventureClientVersion, adventureClientVersionHeader, planningCompatibility } from '../src/shared/adventure-client-version'
import { readHoroscope } from './horoscope'
import { readTasks } from './tasks'
import { ApiError, apiErrorBody } from './upstream'
import { searchLocations } from './weather'
import { readWeatherDetail, readAirQuality } from './weather-detail'
import { readDomainCard } from './domain-card'
import { newsSources } from '../src/shared/news-sources'
import { readNews } from './news'
import { readAiStatus } from './ai-status'
import { verifyIdentity, verifyRequestBoundary, verifyTargetOrigin, type AuthEnv, type Identity } from './auth'
import { handleAgentMcp } from './agent-mcp'
import { beginTrace, traceErrorCode, traceIdentity, withRootSpan } from './trace'
const app = new Hono<{ Bindings: AuthEnv; Variables: { identity: Identity } }>()
app.use('*', async (c, next) => {
  await next()
  if (c.req.path.startsWith('/api/') || c.req.path.startsWith('/oauth/') || c.req.path.startsWith('/.well-known/') || c.req.path.startsWith('/auth/')) {
    c.res = new Response(c.res.body, c.res)
    c.res.headers.set('Cache-Control', 'no-store')
    c.res.headers.set('Referrer-Policy', 'no-referrer')
  }
})
app.use('/api/*', async (c, next) => {
  c.header('Cache-Control', 'no-store')
  await withRootSpan(beginTrace(c), () => next())
})
const retired = (c: Context) => c.json({ error: { code: 'NOT_FOUND', message: '接口不存在' } }, 404)
app.all('/api/auth/config', retired)
app.all('/api/auth/hooks/before-user-created', retired)
app.all('/api/oauth/*', retired)
// A fixed failure before authentication keeps an old client's unknown envelope
// pending. No request body, identity, receipt or business data is accessed.
const adventureWritePaths = new Set(Object.values(adventureActions).map(action => action.path))
app.use('/api/*', async (c, next) => {
  if (c.req.method === 'POST' && (c.req.path === '/api/adventure/commands'
    || (adventureWritePaths.has(c.req.path) && c.req.header(adventureClientVersionHeader) !== adventureClientVersion))) throw oldClientUnavailable()
  await next()
})
// Retired before all identity middleware: stale configuration or credentials
// must never reactivate this endpoint or fall back to browser authentication.
app.all('/api/agent/legacy/mcp', c => c.json({ error: { code: 'NOT_FOUND', message: '接口不存在' } }, 404))
app.post('/api/token/registrations/start', c => {
  verifyTargetOrigin(c.env, c.req.raw)
  return startTokenRegistration(c)
})
app.post('/api/token/registrations/claim', c => {
  verifyTargetOrigin(c.env, c.req.raw)
  return claimTokenRegistration(c)
})
app.get('/api/auth/token', (c, next) => c.req.method === 'GET' ? tokscaleLogin(c) : next())
app.post('/api/submit', tokscaleSubmit)
app.use('/api/*', async (c, next) => {
  const identity = await verifyIdentity(c.env, c.req.header('Cf-Access-Jwt-Assertion'))
  verifyRequestBoundary(c.env, c.req.raw, identity, c.req.path === '/api/agent/mcp', c.req.path === '/api/auth/me' && c.req.method === 'GET')
  traceIdentity(identity.id, c.req.path)
  c.set('identity', identity)
  await next()
})
app.all('/api/agent/mcp', async c => {
  const response = await handleAgentMcp(c.req.raw, {
    bookmark: (name, input) => callBookmarkTool(c.env, c.get('identity').id, name, input),
    listAccounts: input => readLedgerAccounts(c, input),
    listEntries: input => readLedgerList(c, input),
    getEntry: input => readLedgerDetail(c, input),
    createEntry: input => createLedgerEntry(c, input),
    refundEntry: (id, input) => createLedgerRefund(c, id, input),
  })
  response.headers.set('Cache-Control', 'no-store')
  return response
})
app.get('/api/auth/me', c => c.json({ user: c.get('identity') }))
app.post('/api/token/registrations/inspect', inspectTokenRegistration)
app.post('/api/token/registrations/decide', decideTokenRegistration)
app.post('/api/token/devices/disable', disableTokenDevice)
app.get('/api/token/devices', queryTokenDevices)
app.get('/api/token/usage', queryTokenDashboard)
app.get('/api/token/summary', summarizeTokenDashboard)
app.get('/api/horoscope', async c => c.json(await readHoroscope(c.env, new URL(c.req.url).searchParams)))
app.get('/api/ledger/projects', listLedgerProjects)
app.patch('/api/ledger/entries/:id/project', setLedgerProject)
app.get('/api/ledger/entries', listLedger)
app.get('/api/ledger/accounts', listLedgerAccounts)
app.post('/api/ledger/accounts', createLedgerAccount)
app.patch('/api/ledger/accounts/:id', updateLedgerAccount)
app.get('/api/ledger/entries/:id', detailLedger)
app.post('/api/ledger/entries', createLedger)
app.post('/api/ledger/transfers', createLedgerTransfer)
app.post('/api/ledger/entries/:id/refunds', refundLedger)
app.get('/api/ledger/entries/:id/delete-preview', previewLedgerDelete)
app.post('/api/ledger/entries/:id/delete', deleteLedger)
app.get('/api/adventure', readPlanning)
app.post('/api/adventure/tasks/list', readTaskList)
app.post('/api/adventure/recurring/list', readRecurringList)
app.post('/api/adventure/recurring/detail', readRecurringParent)
app.post('/api/adventure/recurring/children', readRecurringChildren)
app.post('/api/adventure/recurring/child', readRecurringChild)
app.post('/api/adventure/date-tasks/list', readDateTaskList)
app.get('/api/adventure/migration-options', readMigrationOptions)
app.get('/api/adventure/task-history', readTaskHistory)
app.get('/api/adventure/growth', readGrowth)
app.get('/api/adventure/reward-source', readRewardSource)
app.get('/api/adventure/compatibility', c => c.json(planningCompatibility))
app.post('/api/adventure/legacy-retry', () => { throw oldClientUnavailable() })
app.post('/api/adventure/preview', previewPlanning)
app.post('/api/adventure/receipts/lookup', lookupPlanningReceipt)
for (const action of Object.values(adventureActions)) {
  app.post(action.path, c => writePlanningAction(c, action))
}
app.get('/api/bookmarks', async c => c.json(await bookmarks(c.env, c.get('identity').id)))
app.post('/api/bookmarks', async c => c.json(await bookmarks(c.env, c.get('identity').id, c.req.raw)))
app.get('/api/tasks/today', async c => c.json(await readTasks(c.env, c.req.query('timeZone'))))
app.get('/api/tasks', async c => c.json(await taskSpace(c.env, c.get('identity').id, c.req.raw)))
app.post('/api/tasks/:action', async c => c.json(await taskSpace(c.env, c.get('identity').id, c.req.raw, c.req.param('action'))))
app.get('/api/domains', async c => c.json(await readDomainCard(c.env)))
app.get('/api/ai-status', async c => c.json(await readAiStatus()))
app.get('/api/news/sources', c => c.json({ sources: newsSources }))
app.get('/api/news/source', async c => c.json(await readNews(c.env, c.req.query('id'))))
app.get('/api/weather/detail', async c => c.json(await readWeatherDetail(c.req.query('latitude'), c.req.query('longitude'), c.req.query('timeZone'))))
app.get('/api/weather/air-quality', async c => c.json(await readAirQuality(c.req.query('latitude'), c.req.query('longitude'), c.req.query('timeZone'))))
app.get('/api/weather/locations', async c => c.json(await searchLocations(c.req.query('q'))))
app.onError((error, c) => {
  traceErrorCode(error instanceof ApiError ? error.code : 'INTERNAL_ERROR', c.req.path, c)
  if (error instanceof ApiError) {
    if (error.status === 429) c.header('Retry-After', '60')
    return c.json(apiErrorBody(error), error.status)
  }
  console.error(JSON.stringify({ event: 'api_error', code: 'INTERNAL_ERROR' }))
  return c.json(apiErrorBody(error), 500)
})
app.notFound(c => {
  if (c.req.path.startsWith('/oauth/') || c.req.path.startsWith('/.well-known/') || c.req.path.startsWith('/auth/')) return c.json({ error: { code: 'NOT_FOUND', message: '接口不存在' } }, 404)
  if (!c.req.path.startsWith('/api/')) return c.env.ASSETS ? c.env.ASSETS.fetch(c.req.raw) : c.text('页面不存在', 404)
  traceErrorCode('NOT_FOUND', c.req.path, c)
  return c.json({ error: { code: 'NOT_FOUND', message: '接口不存在' } }, 404)
})
export default app
