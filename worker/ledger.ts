import { z } from 'zod'
import type { Context } from 'hono'
import type { AuthEnv, Identity } from './auth'
import { ApiError } from './upstream'
import { readBoundedBody } from './read-body'
import { traceUpstreamFailure, traceUpstreamStatus, upstreamFailureType } from './trace'
import { ledgerProjectsSchema, ledgerSetProjectSchema, ledgerStoredBalanceSchema, ledgerTransferSchema, ledgerTransferReceiptSchema, ledgerAccountCreateSchema, ledgerAccountUpdateSchema, ledgerAccountReceiptSchema, ledgerAccountsSchema, ledgerCreateSchema, ledgerDeletePreviewSchema, ledgerDeleteSchema, ledgerDetailInputSchema, ledgerDetailQuerySchema, ledgerDetailSchema, ledgerErrors, ledgerListInputSchema, ledgerPageSchema, ledgerQuerySchema, ledgerReceiptSchema, ledgerRefundSchema, ledgerAccountCreateInputSchema, ledgerAccountUpdateInputSchema, ledgerCreateInputSchema, ledgerRefundInputSchema, ledgerTransferInputSchema } from '../src/shared/ledger'
import { projectFactsSchema, accountCreateFactsSchema, accountUpdateFactsSchema, entryFactsSchema, refundFactsSchema, transferFactsSchema, deleteFactsSchema, accountCreateDecision, accountUpdateDecision, entryDecision, refundDecision, transferDecision, deleteDecision } from './ledger-policy'

type LedgerContext = Context<{ Bindings: AuthEnv; Variables: { identity: Identity } }>
function failure(code: keyof typeof ledgerErrors, message?: string) {
  const [status, text] = ledgerErrors[code]
  return new ApiError(code, message ?? text, status)
}
export async function listLedgerAccounts(c: LedgerContext) {
  return c.json(await readLedgerAccounts(c, c.req.query()))
}
export async function readLedgerAccounts(c: LedgerContext, input: unknown = {}) {
  if (!z.strictObject({}).safeParse(input).success) throw failure('INVALID_QUERY')
  return rpc(c, 'ledger_accounts_list', {}, ledgerAccountsSchema, false, '暂时无法读取账户，请稍后重试')
}
export async function createLedgerAccount(c: LedgerContext) {
  if (Object.keys(c.req.query()).length) throw failure('INVALID_QUERY')
  const { value, rejected } = actionInput(await readInput(c, 4096, 'INVALID_ACCOUNT'), ledgerAccountCreateInputSchema, ledgerAccountCreateSchema, 'INVALID_ACCOUNT')
  return c.json(await executeAction(c, 'ledger_account_create', { p_input: value }, ledgerAccountReceiptSchema, accountCreateFactsSchema, facts => accountCreateDecision(value, facts), rejected, '保存结果未确认，请沿用原请求重试或刷新查看账户'))
}
export async function updateLedgerAccount(c: LedgerContext) {
  const id = z.uuid().safeParse(c.req.param('id'))
  if (!id.success) throw failure('ACCOUNT_NOT_FOUND')
  if (Object.keys(c.req.query()).length) throw failure('INVALID_QUERY')
  const { value, rejected } = actionInput(await readInput(c, 4096, 'INVALID_ACCOUNT'), ledgerAccountUpdateInputSchema, ledgerAccountUpdateSchema, 'INVALID_ACCOUNT')
  return c.json(await executeAction(c, 'ledger_account_update', { p_id: id.data, p_input: value }, ledgerAccountReceiptSchema, accountUpdateFactsSchema, facts => accountUpdateDecision(value, facts), rejected, '保存结果未确认，请沿用原请求重试或刷新查看账户'))
}
async function readInput(c: LedgerContext, maxBytes: number, invalid: 'INVALID_ENTRY' | 'INVALID_ACCOUNT' = 'INVALID_ENTRY'): Promise<unknown> {
  if (!/^application\/json(?:;|$)/i.test(c.req.header('Content-Type') ?? '')) throw failure(invalid)
  try {
    if (!c.req.raw.body) throw new Error()
    return JSON.parse(await readBoundedBody(c.req.raw.body, maxBytes, 5_000))
  } catch { throw failure(invalid) }
}
async function rpc<T>(c: LedgerContext, name: string, params: Record<string, unknown>, schema: z.ZodType<T>, writing: boolean | 'delete' = false, fallbackMessage?: string): Promise<T> {
  const fallback = writing === 'delete' ? 'DELETE_UNKNOWN' : writing ? 'SAVE_UNKNOWN' : 'LEDGER_UNAVAILABLE'
  const { SUPABASE_URL: base, SUPABASE_SECRET_KEY: key } = c.env
  if (!base || !key) throw failure(fallback, fallbackMessage)
  let response: Response | undefined
  let fetched = false
  try {
    const url = new URL(`/rest/v1/rpc/${name}`, base)
    if (url.protocol !== 'https:' || url.username || url.password) throw failure(fallback, fallbackMessage)
    const headers = new Headers({ apikey: key, 'Content-Type': 'application/json' })
    if (key.startsWith('eyJ')) headers.set('Authorization', `Bearer ${key}`)
    fetched = true
    response = await fetch(url, { method: 'POST', headers, redirect: 'manual', signal: AbortSignal.timeout(10_000), body: JSON.stringify({ ...params, p_owner: c.get('identity').id }) })
    if (!response.body) {
      if (response.ok) traceUpstreamFailure('invalid-response')
      else traceUpstreamStatus(response.status)
      throw failure(fallback, fallbackMessage)
    }
    const value: unknown = JSON.parse(await readBoundedBody(response.body, 1_048_576, 10_000))
    if (!response.ok) {
      const parsed = z.object({ message: z.string(), code: z.string().optional() }).safeParse(value)
      if (writing && typeof params.p_version === 'number' && response.status === 400 && parsed.success && parsed.data.code === 'P0001' && parsed.data.message === 'LEDGER_VERSION_CHANGED') throw new ApiError('LEDGER_VERSION_CHANGED', '账单事实版本已变化', 409)
      if (parsed.success && Object.hasOwn(ledgerErrors, parsed.data.message)) throw failure(parsed.data.message as keyof typeof ledgerErrors)
      traceUpstreamStatus(response.status)
      throw failure(fallback, fallbackMessage)
    }
    const parsed = schema.safeParse(value)
    if (!parsed.success) { traceUpstreamFailure('invalid-response'); throw failure(fallback, fallbackMessage) }
    return parsed.data
  } catch (error) {
    if (error instanceof ApiError) throw error
    if (response && !response.ok) traceUpstreamStatus(response.status)
    else if (fetched) traceUpstreamFailure(upstreamFailureType(error))
    throw failure(fallback, fallbackMessage)
  }
}
// Structural parsing permits replay of a genuine historical request after future
// product policy changes. An input disallowed by today's policy may only replay
// an exact existing receipt; it never goes through a new commit.
function actionInput<T>(input: unknown, structure: z.ZodType<T>, policy: z.ZodType, invalid: 'INVALID_ENTRY' | 'INVALID_ACCOUNT') {
  const allowed = policy.safeParse(input)
  const normalized = structure.safeParse(input)
  if (!normalized.success) throw failure(invalid, !allowed.success ? allowed.error.issues[0]?.message : normalized.error.issues[0]?.message)
  const value = normalized.data
  const rejected = !allowed.success ? failure(invalid, allowed.error.issues[0]?.message)
    : typeof value === 'object' && value !== null && 'occurredAt' in value && typeof value.occurredAt === 'string' && Date.parse(value.occurredAt) > Date.now()
      ? failure('FUTURE_TIME') : undefined
  return { value, rejected }
}
type LedgerAction = 'ledger_account_create' | 'ledger_account_update' | 'ledger_create' | 'ledger_refund' | 'ledger_transfer' | 'ledger_delete'
// No retry of uncertain writes. Only a definite version rejection permits a
// fresh snapshot and decision, always with the unchanged normalized request.
async function executeAction<R, F extends { version: number }>(c: LedgerContext, name: LedgerAction, params: Record<string, unknown>, receipt: z.ZodType<R>, facts: z.ZodType<F>,
  decide: (value: F) => keyof typeof ledgerErrors | undefined, rejected?: ApiError, message?: string): Promise<R> {
  const writing = name === 'ledger_delete' ? 'delete' : true
  // The existing 61-concurrent-write regression must be able to settle even
  // if each competing write advances the same owner version once.
  for (let attempt = 0; attempt < 64; attempt++) {
    let prepared: R | F
    try {
      prepared = await rpc(c, name, { ...params, p_version: null }, z.union([receipt, facts]), writing, message)
    } catch (error) {
      // Preserve invalid-new-request precedence over an unrelated existing ID.
      if (rejected && error instanceof ApiError && error.code === 'REQUEST_ID_REUSED') throw rejected
      throw error
    }
    const settled = receipt.safeParse(prepared)
    if (settled.success) return settled.data
    if (rejected) throw rejected
    const snapshot = facts.parse(prepared)
    const denied = decide(snapshot)
    if (denied) throw failure(denied)
    try {
      return await rpc(c, name, { ...params, p_version: snapshot.version }, receipt, writing, message)
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== 'LEDGER_VERSION_CHANGED') throw error
    }
  }
  throw failure(writing === 'delete' ? 'DELETE_UNKNOWN' : 'SAVE_UNKNOWN', message)
}
export async function listLedgerProjects(c: LedgerContext) {
  if (Object.keys(c.req.query()).length) throw failure('INVALID_QUERY')
  return c.json(await rpc(c, 'ledger_projects', {}, ledgerProjectsSchema))
}
export async function setLedgerProject(c: LedgerContext) {
  const id = z.uuid().safeParse(c.req.param('id'))
  if (!id.success) throw failure('NOT_FOUND')
  if (Object.keys(c.req.query()).length) throw failure('INVALID_QUERY')
  const input = ledgerSetProjectSchema.safeParse(await readInput(c, 4096))
  if (!input.success) throw failure('INVALID_ENTRY', '请提供有效版本和项目名称')
  const params = { p_id: id.data, p_project: input.data.project || null }
  // The caller's version must stay fixed, even if a competing write wins after prepare.
  const facts = await rpc(c, 'ledger_set_project', { ...params, p_version: null }, projectFactsSchema)
  if (facts.version !== input.data.version) throw failure('LIST_CHANGED', '账单已更新，请刷新详情后再修改项目')
  if (!facts.entry || facts.entry.parentEntryId || facts.entry.transferId) throw failure('NOT_FOUND', '未找到可修改项目的普通流水')
  const receipt = ledgerReceiptSchema.extend({ deleted: z.literal(false) })
  try {
    return c.json(await rpc(c, 'ledger_set_project', { ...params, p_version: input.data.version }, receipt, true, '项目保存结果未确认，请刷新查看流水'))
  } catch (error) {
    if (error instanceof ApiError && error.code === 'LEDGER_VERSION_CHANGED') throw failure('LIST_CHANGED', '账单已更新，请刷新详情后再修改项目')
    throw error
  }
}
export async function listLedger(c: LedgerContext) {
  if (Object.values(c.req.queries()).some(values => values.length !== 1)) throw failure('INVALID_QUERY')
  const query = ledgerQuerySchema.safeParse(c.req.query())
  if (!query.success) throw failure('INVALID_QUERY')
  return c.json(await readLedgerList(c, query.data))
}
export async function readLedgerList(c: LedgerContext, input: unknown) {
  const query = ledgerListInputSchema.safeParse(input)
  if (!query.success) throw failure('INVALID_QUERY')
  const params = { p_page: query.data.page, p_start_date: query.data.startDate ?? null, p_end_date: query.data.endDate ?? null, p_version: query.data.version ?? null }
  if (query.data.project) {
    return rpc(c, 'ledger_list_by_project', { ...params, p_project: query.data.project, p_account_id: query.data.accountId ?? null }, ledgerPageSchema.extend({ netCents: ledgerStoredBalanceSchema }))
  }
  return rpc(c, query.data.accountId ? 'ledger_list_by_account' : 'ledger_list', query.data.accountId ? { ...params, p_account_id: query.data.accountId } : params, ledgerPageSchema)
}
export async function detailLedger(c: LedgerContext) {
  const id = z.uuid().safeParse(c.req.param('id'))
  if (!id.success) throw failure('NOT_FOUND')
  if (Object.values(c.req.queries()).some(values => values.length !== 1)) throw failure('INVALID_QUERY')
  const query = ledgerDetailQuerySchema.safeParse(c.req.query())
  if (!query.success) throw failure('INVALID_QUERY')
  return c.json(await readLedgerDetail(c, { id: id.data, ...query.data }))
}
export async function readLedgerDetail(c: LedgerContext, input: unknown) {
  const id = z.uuid().safeParse((input as { id?: unknown } | null)?.id)
  if (!id.success) throw failure('NOT_FOUND')
  const value = ledgerDetailInputSchema.safeParse(input)
  if (!value.success) throw failure('INVALID_QUERY')
  return rpc(c, 'ledger_detail', { p_id: value.data.id, p_refund_page: value.data.refundPage, p_version: value.data.version ?? null }, ledgerDetailSchema)
}
export async function createLedger(c: LedgerContext) {
  return c.json(await createLedgerEntry(c, await readInput(c, 16_384)))
}
export async function createLedgerEntry(c: LedgerContext, input: unknown) {
  const { value, rejected } = actionInput(input, ledgerCreateInputSchema, ledgerCreateSchema, 'INVALID_ENTRY')
  return executeAction(c, 'ledger_create', { p_input: value }, ledgerReceiptSchema, entryFactsSchema, facts => entryDecision(value, facts), rejected)
}
export async function createLedgerTransfer(c: LedgerContext) {
  if (Object.keys(c.req.query()).length) throw failure('INVALID_QUERY')
  const { value, rejected } = actionInput(await readInput(c, 16_384), ledgerTransferInputSchema, ledgerTransferSchema, 'INVALID_ENTRY')
  // Confirmation protects the decision only. Transfer receipts identify the original financial action.
  const { confirmedBalanceCents, ...transfer } = value
  return c.json(await executeAction(c, 'ledger_transfer', { p_input: transfer }, ledgerTransferReceiptSchema, transferFactsSchema, facts => transferDecision({ ...transfer, confirmedBalanceCents }, facts), rejected))
}
export async function refundLedger(c: LedgerContext) {
  const parent = refundParentId(c.req.param('id'))
  if (Object.keys(c.req.query()).length) throw failure('INVALID_QUERY')
  return c.json(await createLedgerRefund(c, parent, await readInput(c, 16_384)))
}
function refundParentId(input: unknown) {
  const parent = z.uuid().safeParse(input)
  if (!parent.success) throw failure('NOT_FOUND')
  return parent.data
}
export async function createLedgerRefund(c: LedgerContext, id: unknown, input: unknown) {
  const parent = refundParentId(id)
  const { value, rejected } = actionInput(input, ledgerRefundInputSchema, ledgerRefundSchema, 'INVALID_ENTRY')
  return executeAction(c, 'ledger_refund', { p_parent: parent, p_input: value }, ledgerReceiptSchema, refundFactsSchema, facts => refundDecision(value, facts), rejected)
}

export async function previewLedgerDelete(c: LedgerContext) {
  const id = z.uuid().safeParse(c.req.param('id'))
  if (!id.success) throw failure('NOT_FOUND')
  if (Object.keys(c.req.query()).length) throw failure('INVALID_QUERY')
  return c.json(await rpc(c, 'ledger_delete_preview', { p_id: id.data }, ledgerDeletePreviewSchema))
}
export async function deleteLedger(c: LedgerContext) {
  const id = z.uuid().safeParse(c.req.param('id'))
  if (!id.success) throw failure('NOT_FOUND')
  if (Object.keys(c.req.query()).length) throw failure('INVALID_QUERY')
  const value = ledgerDeleteSchema.safeParse(await readInput(c, 1024))
  if (!value.success) throw failure('INVALID_ENTRY')
  return c.json(await executeAction(c, 'ledger_delete', { p_id: id.data, p_scope: value.data.scope }, ledgerReceiptSchema, deleteFactsSchema, facts => deleteDecision(value.data.scope, facts)))
}
