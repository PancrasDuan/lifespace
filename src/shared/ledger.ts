import { z } from 'zod'

export const ledgerCategories = {
  expense: [
    ['transport', '交通'], ['accommodation', '住宿'], ['dining', '餐饮'], ['shopping', '购物'],
    ['gift_expense', '人情支出'], ['top_up', '充值'], ['subscription', '订阅'], ['investment', '投资理财'], ['other_expense', '其他'],
  ],
  income: [['salary', '工资'], ['part_time', '兼职'], ['investment', '投资理财'], ['gift_income', '人情收入'], ['secondhand_sale', '二手转卖'], ['other_income', '其他收入']],
} as const
export const ledgerLimits = { amountCents: 99_999_999_999, accountName: 50, project: 50, note: 500, pageSize: 30 } as const
export const ledgerStatusLabels = { completed: '已完成', 'partial-refund': '部分退款', 'full-refund': '全部退款' } as const
export const ledgerDirectionSchema = z.enum(['expense', 'income'], { error: '请选择收入或支出。' })
export const ledgerCategorySchema = z.enum([...ledgerCategories.expense, ...ledgerCategories.income].map(([code]) => code), { error: '请选择有效的交易分类。' })

// These are storage/JSON representation limits, not product policy. A change to
// the ordinary category list or product limits must not invalidate stored facts.
export const ledgerStorage = { amountCents: Number.MAX_SAFE_INTEGER, accountNameBytes: 2048, projectBytes: 2048, noteBytes: 16_384, categoryBytes: 256 } as const
const boundedText = (bytes: number) => z.string().refine(value => !value.includes('\0') && new TextEncoder().encode(value).length <= bytes)
const storedCategory = boundedText(ledgerStorage.categoryBytes).refine(value => value.length > 0 && value === value.trim())
const storedAccountName = z.string().trim().pipe(boundedText(ledgerStorage.accountNameBytes)).refine(value => value.length > 0)
const projectText = z.string().trim().pipe(boundedText(ledgerStorage.projectBytes))
const storedProject = projectText.refine(value => value.length > 0)
const project = projectText.refine(value => [...value].length <= ledgerLimits.project, `项目名称最多 ${ledgerLimits.project} 个字符。`)
const storedNote = z.string().trim().pipe(boundedText(ledgerStorage.noteBytes))
const accountName = z.string().trim().refine(value => [...value].length >= 1 && [...value].length <= ledgerLimits.accountName, `交易账户不能为空，且最多 ${ledgerLimits.accountName} 个字符。`)
const note = z.string().trim().refine(value => [...value].length <= ledgerLimits.note, `交易备注最多 ${ledgerLimits.note} 个字符。`)
export const ledgerStoredBalanceSchema = z.number().int().min(-ledgerStorage.amountCents).max(ledgerStorage.amountCents)
const storedAmount = ledgerStoredBalanceSchema.refine(value => value !== 0, '金额不能为零。')
const amountCents = z.number().int().min(-ledgerLimits.amountCents).max(ledgerLimits.amountCents).refine(value => value !== 0, '金额不能为零。')
const utcTime = z.iso.datetime().refine(value => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.000)?Z$/.test(value) && !value.startsWith('0000-') && Date.parse(value) % 1000 === 0, '交易时间须精确到秒。')
const revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
export const ledgerProjectsSchema = z.strictObject({ projects: z.array(storedProject), version: revision })
export const ledgerSetProjectSchema = z.strictObject({ project, version: revision })
const balanceCents = z.number().int().min(-ledgerLimits.amountCents).max(ledgerLimits.amountCents)
export const accountTypes = {
  debit_card: '储蓄卡', credit_card: '信用卡', wallet: '电子钱包', stored_value: '储值卡',
  consumer_credit: '消费信贷', cash: '现金', other: '其他',
} as const
export type AccountType = keyof typeof accountTypes
export const accountTypeSchema = z.enum(Object.keys(accountTypes) as AccountType[], { error: '请选择账户类型。' })
export function balanceRule(type: AccountType) {
  if (type === 'consumer_credit') return 'nonpositive'
  if (type === 'credit_card' || type === 'other') return 'signed'
  return 'nonnegative'
}
const withExpectedBalance = (value: { balanceCents?: number; expectedBalanceCents?: number }) =>
  (value.balanceCents !== undefined) === (value.expectedBalanceCents !== undefined)
export const ledgerAccountCreateInputSchema = z.strictObject({ requestId: z.uuid(), name: storedAccountName, accountType: accountTypeSchema.optional(), balanceCents: ledgerStoredBalanceSchema })
export const ledgerAccountUpdateInputSchema = z.strictObject({ requestId: z.uuid(), name: storedAccountName.optional(), accountType: accountTypeSchema.optional(), balanceCents: ledgerStoredBalanceSchema.optional(), expectedBalanceCents: ledgerStoredBalanceSchema.optional() })
  .refine(withExpectedBalance, '修正余额时请提供原余额。')
export const ledgerAccountCreateSchema = z.strictObject({ requestId: z.uuid(), name: accountName, accountType: accountTypeSchema, balanceCents })
export const ledgerAccountUpdateSchema = z.strictObject({ requestId: z.uuid(), name: accountName.optional(), accountType: accountTypeSchema.optional(), balanceCents: balanceCents.optional(), expectedBalanceCents: ledgerStoredBalanceSchema.optional() })
  .refine(withExpectedBalance, '修正余额时请提供原余额。')
export const ledgerAccountSchema = z.strictObject({ id: z.uuid(), name: storedAccountName, accountType: accountTypeSchema, balanceCents: ledgerStoredBalanceSchema, createdAt: z.iso.datetime(), updatedAt: z.iso.datetime() })
export const ledgerAccountsSchema = z.strictObject({ accounts: z.array(ledgerAccountSchema), version: revision })
export const ledgerAccountReceiptSchema = z.strictObject({ accountId: z.uuid(), version: revision })
const transactionFields = { direction: ledgerDirectionSchema, amountCents: storedAmount, occurredAt: utcTime, accountId: z.uuid({ error: '请选择交易账户。' }) }
const ordinaryCategory = storedCategory.refine(value => value !== 'transfer_in' && value !== 'transfer_out', '请选择有效的交易分类。')
const validSign = (value: { direction: 'expense' | 'income'; amountCents: number }) => (value.direction === 'expense') === (value.amountCents < 0)
export const ledgerCreateInputSchema = z.strictObject({ requestId: z.uuid(), ...transactionFields, amountCents: storedAmount, categoryCode: ordinaryCategory, project: projectText.transform(value => value || undefined).optional(), note: storedNote })
  .refine(validSign, { message: '金额符号与收支类型不符。', path: ['amountCents'] })
export const ledgerCreateSchema = z.strictObject({ requestId: z.uuid(), ...transactionFields, amountCents, categoryCode: ledgerCategorySchema, project: project.transform(value => value || undefined).optional(), note }).superRefine((value, ctx) => {
  if (!validSign(value)) ctx.addIssue({ code: 'custom', message: '金额符号与收支类型不符。', path: ['amountCents'] })
  if (!ledgerCategories[value.direction].some(([code]) => code === value.categoryCode)) ctx.addIssue({ code: 'custom', message: '请选择与收支类型对应的交易分类。', path: ['categoryCode'] })
})
export const ledgerRefundInputSchema = z.strictObject({ requestId: z.uuid(), amountCents: storedAmount.refine(value => value > 0, '退款金额必须为正数。'), occurredAt: utcTime, note: storedNote })
export const ledgerRefundSchema = z.strictObject({ requestId: z.uuid(), amountCents: amountCents.refine(value => value > 0, '退款金额必须为正数。'), occurredAt: utcTime, note })
const transferFields = { confirmedBalanceCents: ledgerStoredBalanceSchema.optional(), requestId: z.uuid(), fromAccountId: z.uuid({ error: '请选择转出账户。' }), toAccountId: z.uuid({ error: '请选择转入账户。' }), occurredAt: utcTime }
const distinctAccounts = (value: { fromAccountId: string; toAccountId: string }) => value.fromAccountId.toLowerCase() !== value.toAccountId.toLowerCase()
export const ledgerTransferInputSchema = z.strictObject({ ...transferFields, amountCents: storedAmount.refine(value => value > 0, '转账金额必须为正数。'), note: storedNote.default('') })
  .refine(distinctAccounts, '转出与转入账户不能相同。')
export const ledgerTransferSchema = z.strictObject({ ...transferFields, amountCents: amountCents.refine(value => value > 0, '转账金额必须为正数。'), note: note.default('') })
  .refine(distinctAccounts, '转出与转入账户不能相同。')
export const ledgerTransferReceiptSchema = z.strictObject({ transferId: z.uuid(), outEntryId: z.uuid(), inEntryId: z.uuid(), version: revision, deleted: z.boolean() })
export const ledgerEntrySchema = z.strictObject({
  id: z.uuid(), ...transactionFields, amountCents: storedAmount, categoryCode: storedCategory, project: storedProject.optional(), note: storedNote, accountName: storedAccountName, transferId: z.uuid().nullable(), parentEntryId: z.uuid().nullable(), createdAt: z.iso.datetime(),
  status: z.enum(['completed', 'partial-refund', 'full-refund']),
}).refine(value => validSign(value) && (value.transferId !== null
  ? value.project === undefined && value.parentEntryId === null && value.categoryCode === (value.direction === 'expense' ? 'transfer_out' : 'transfer_in')
  : value.categoryCode !== 'transfer_out' && value.categoryCode !== 'transfer_in' && (value.parentEntryId === null || value.direction === 'income')), '流水结构无效。')
export const ledgerPageSchema = z.strictObject({ netCents: ledgerStoredBalanceSchema.optional(), items: z.array(ledgerEntrySchema).max(30), total: revision, page: z.number().int().min(1), pageSize: z.literal(30), version: revision })
const refundLinkSchema = z.strictObject({ id: z.uuid(), amountCents: storedAmount, occurredAt: utcTime })
export const ledgerDetailSchema = z.strictObject({ entry: ledgerEntrySchema, parentEntry: ledgerEntrySchema.nullable(), transferEntry: ledgerEntrySchema.nullable(), refunds: z.array(refundLinkSchema).max(30), refundCount: revision, refundedCents: revision, refundPage: revision.min(1), refundPageSize: z.literal(30), version: revision })
export const ledgerReceiptSchema = z.strictObject({ entryId: z.uuid(), version: revision, deleted: z.boolean() })
export const ledgerDeleteSchema = z.strictObject({ scope: z.string().regex(/^[a-f0-9]{64}$/) })
export const ledgerDeletePreviewSchema = z.strictObject({ entry: ledgerEntrySchema, transferEntry: ledgerEntrySchema.nullable(), refundCount: revision, scope: ledgerDeleteSchema.shape.scope, version: revision })
export const ledgerDateSchema = z.iso.date().refine(value => !value.startsWith('0000-'), '日期无效')
const queryRevision = z.string().regex(/^(0|[1-9]\d*)$/).pipe(z.coerce.number<string>().int().min(0).max(Number.MAX_SAFE_INTEGER))
const ledgerListFields = {
  project: storedProject.optional(),
  startDate: ledgerDateSchema.optional(),
  endDate: ledgerDateSchema.optional(),
  accountId: z.uuid().optional(),
}
const validLedgerDateRange = (value: { startDate?: string; endDate?: string }) =>
  (!value.startDate && !value.endDate) || (!!value.startDate && !!value.endDate && value.startDate <= value.endDate)
export const ledgerDetailQuerySchema = z.strictObject({ refundPage: queryRevision.pipe(revision.min(1)).default(1), version: queryRevision.optional() })
export const ledgerQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  ...ledgerListFields,
  version: queryRevision.optional(),
}).refine(validLedgerDateRange, '日期范围无效')
export const ledgerListInputSchema = z.strictObject({
  page: z.number().int().min(1).max(1_000_000).default(1),
  ...ledgerListFields,
  version: revision.optional(),
}).refine(validLedgerDateRange, '日期范围无效')
export const ledgerDetailInputSchema = z.strictObject({
  id: z.uuid(),
  refundPage: revision.min(1).default(1),
  version: revision.optional(),
})
export const ledgerErrors = {
  INVALID_ACCOUNT: [400, '账户输入无效，请检查名称与余额'],
  ACCOUNT_NAME_TAKEN: [409, '已有同名账户，请使用其他名称'],
  ACCOUNT_NOT_FOUND: [404, '交易账户不存在或不属于本人'],
  BALANCE_CHANGED: [409, '余额已变化，请核对最新余额后再次保存'],
  NEGATIVE_BALANCE: [409, '该账户余额不能为负，请核对余额和交易金额'],
  POSITIVE_BALANCE: [409, '消费信贷余额不能为正，请核对待还金额'],
  OVERPAYMENT: [409, '转入后将产生溢缴款，请核对最新余额并确认超额还款'],
  BALANCE_LIMIT: [409, '操作后的账户余额超出允许范围，未保存本次变更'],
  INVALID_ENTRY: [400, '流水输入无效，请检查金额、账户、分类与交易时间'],
  INVALID_QUERY: [400, '日期或分页参数无效'],
  LIST_CHANGED: [409, '列表已更新，已返回第一页'],
  FUTURE_TIME: [400, '交易时间不能晚于当前北京时间'],
  REQUEST_ID_REUSED: [409, '请求编号已用于不同内容，请重新提交'],
  NOT_FOUND: [404, '流水不存在或不属于当前账户'],
  REFUND_PARENT_INVALID: [409, '只能为本人未删除的普通支出登记退款'],
  REFUND_LIMIT: [409, '退款金额超过剩余可退额度，请查看最新流水'],
  REFUND_TIME: [400, '退款时间不能早于父支出'],
  DELETE_SCOPE_CHANGED: [409, '关联流水范围已变化，请核对最新影响后再次确认删除'],
  DELETE_UNKNOWN: [503, '删除结果未确认，请重试删除或查看最新流水'],
  LEDGER_UNAVAILABLE: [503, '暂时无法读取账单，请稍后重试'],
  SAVE_UNKNOWN: [503, '保存结果未确认，请沿用原请求重试或刷新查看流水'],
} as const
export type LedgerProjects = z.infer<typeof ledgerProjectsSchema>
export type LedgerSetProject = z.infer<typeof ledgerSetProjectSchema>
export type LedgerEntry = z.infer<typeof ledgerEntrySchema>
export type LedgerCreate = z.infer<typeof ledgerCreateSchema>
export type LedgerRefund = z.infer<typeof ledgerRefundSchema>
export type LedgerTransfer = z.infer<typeof ledgerTransferSchema>
export type LedgerPage = z.infer<typeof ledgerPageSchema>
export type LedgerReceipt = z.infer<typeof ledgerReceiptSchema>
export type LedgerDeletePreview = z.infer<typeof ledgerDeletePreviewSchema>
export type LedgerAccount = z.infer<typeof ledgerAccountSchema>
export type LedgerAccountCreate = z.infer<typeof ledgerAccountCreateSchema>
export type LedgerAccountUpdate = z.infer<typeof ledgerAccountUpdateSchema>
export function categoryLabel(code: string) { return code === 'transfer_out' ? '转出' : code === 'transfer_in' ? '转入' : [...ledgerCategories.expense, ...ledgerCategories.income].find(([value]) => value === code)?.[1] ?? code }
