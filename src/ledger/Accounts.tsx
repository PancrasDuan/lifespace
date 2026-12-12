import { useEffect, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowDownLeft, ArrowRightLeft, ArrowUpRight, Banknote, CreditCard, Eye, EyeOff,
  Landmark, Pencil, Plus, ReceiptText, Shapes, Ticket, Wallet, type LucideIcon,
} from 'lucide-react'
import { useVerifiedIdentity } from '../auth/identity'
import { accountTypes, balanceRule, type AccountType, type LedgerAccount, ledgerAccountCreateSchema, ledgerAccountUpdateSchema, ledgerLimits } from '../shared/ledger'
import { readLedgerAccounts } from './api'
import { LedgerModal } from './LedgerModal'
import { useAccountSubmission } from './useAccountSubmission'
import './accounts.css'

const accountIcons = {
  debit_card: Landmark,
  credit_card: CreditCard,
  wallet: Wallet,
  stored_value: Ticket,
  consumer_credit: ReceiptText,
  cash: Banknote,
  other: Shapes,
} satisfies Record<AccountType, LucideIcon>

function AccountIcon({ type }: { type: AccountType }) {
  const Icon = accountIcons[type]
  return <span className="la-account-icon" aria-hidden="true"><Icon size={21} strokeWidth={1.8} /></span>
}

const balanceText = (cents: number) => new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(cents / 100)
function balanceInput(value: string) {
  const input = value.trim()
  if (!/^[+-]?\d+(\.\d{0,2})?$/.test(input)) throw new Error('金额格式有问题，请填写有效余额，最多保留两位小数。')
  const negative = input.startsWith('-'), [yuan, fraction = ''] = input.replace(/^[+-]/, '').split('.')
  const cents = BigInt(yuan) * 100n + BigInt(fraction.padEnd(2, '0'))
  if (cents > BigInt(ledgerLimits.amountCents)) {
    const limit = balanceText(ledgerLimits.amountCents)
    throw new Error(`余额须在 −${limit} 至 ${limit} 元之间。`)
  }
  return { cents: Number(negative ? -cents : cents), formatted: `${input.split('.')[0]}.${fraction.padEnd(2, '0')}` }
}

function BalanceVisibilityButton({ hidden, toggle }: { hidden: boolean; toggle: () => void }) {
  return <button type="button" className="la-visibility" aria-label={hidden ? '显示账户余额' : '隐藏账户余额'} onClick={toggle}>{hidden ? <Eye size={16} /> : <EyeOff size={16} />}<span>{hidden ? '显示余额' : '隐藏余额'}</span></button>
}

function BalancePreferenceError() {
  return <p role="alert" className="la-conflict">无法保存余额显示设置，重新打开后可能恢复旧设置。请检查浏览器的网站数据设置。</p>
}

function Overview({ accounts, hidden }: { accounts: LedgerAccount[]; hidden: boolean }) {
  let assets = 0n, debt = 0n
  for (const { balanceCents } of accounts) {
    if (balanceCents > 0) assets += BigInt(balanceCents)
    else debt -= BigInt(balanceCents)
  }
  const totals = { 总资产: assets, 总负债: debt, 净资产: assets - debt }
  return <dl className="la-overview" aria-label="资产概览">{Object.entries(totals).map(([label, cents]) => {
    const absolute = cents < 0n ? -cents : cents
    return <div key={label}><dt>{label}</dt><dd>{hidden ? '••••••' :
      `${cents < 0n ? '−' : ''}¥${(absolute / 100n).toLocaleString('zh-CN')}.${String(absolute % 100n).padStart(2, '0')}`}</dd></div>
  })}</dl>
}

function creditAccount(type: AccountType) {
  return type === 'credit_card' || type === 'consumer_credit'
}

function balanceLabel(account: LedgerAccount, hidden: boolean) {
  if (hidden || !creditAccount(account.accountType)) return '当前余额'
  return account.balanceCents < 0 ? '待还' : account.balanceCents === 0 ? '已结清' : '溢缴款'
}

export function Accounts({ closeKey, onOpen, onTransfer, balancesHidden, toggleBalances, balancePreferenceError }: { closeKey: string | null; onOpen: () => void; onTransfer: (fromAccountId?: string, repayment?: LedgerAccount) => void; balancesHidden: boolean; toggleBalances: () => void; balancePreferenceError: boolean }) {
  const identity = useVerifiedIdentity(), queries = useQueryClient()
  const accounts = useQuery({ queryKey: ['ledger', identity.ownerId, 'accounts'], queryFn: ({ signal }) => readLedgerAccounts(identity.ownerId, AbortSignal.any([signal, identity.signal])), retry: false, staleTime: 0, refetchOnWindowFocus: false })
  const [saved, setSaved] = useState(false)
  const submission = useAccountSubmission(() => {
    setSaved(true)
    void queries.invalidateQueries({ queryKey: ['ledger', identity.ownerId] })
  })
  const { close } = submission
  useEffect(() => { if (closeKey) close() }, [closeKey, close])
  useEffect(() => {
    if (!saved) return
    const timer = window.setTimeout(() => setSaved(false), 4500)
    return () => window.clearTimeout(timer)
  }, [saved])
  const openNew = () => { onOpen(); submission.open() }
  return <section aria-label="交易账户" className="la-accounts">
    <div className="la-section-heading"><h2>交易账户 <span>{accounts.data?.accounts.length ?? '—'}</span></h2><div className="la-heading-actions"><BalanceVisibilityButton hidden={balancesHidden} toggle={toggleBalances} /><button className="lp-secondary" onClick={() => onTransfer()}><ArrowRightLeft size={16} />账户转账</button><button className="lp-primary" onClick={openNew}><Plus size={17} />新增账户</button></div></div>
    {balancePreferenceError && <BalancePreferenceError />}
    {saved && <p role="status" className="la-feedback">账户已保存</p>}
    {submission.unconfirmed.map(session => <div role="alert" className="lp-unknown" key={session.key}><span>{session.message}</span><button className="lp-secondary" disabled={session.pending} onClick={() => { onOpen(); submission.resume(session.key); void submission.submit(session.key) }}>{session.pending ? '正在重试…' : '重试原账户请求'}</button><button className="lp-secondary" onClick={() => void accounts.refetch()}>查看最新账户</button></div>)}
    {accounts.isPending ? <p role="status" className="la-feedback">正在读取账户…</p> : accounts.isError ? <div role="alert" className="la-feedback">账户读取失败，请重试。<button className="lp-secondary" onClick={() => void accounts.refetch()}>重试读取账户</button></div> : accounts.data.accounts.length ? <><Overview accounts={accounts.data.accounts} hidden={balancesHidden} /><div className="la-account-grid">{accounts.data.accounts.map(account => <article className={`la-account-card ${!balancesHidden && Math.abs(account.balanceCents) >= 10_000_000 ? 'la-wide-balance' : ''}`} key={account.id} aria-label={account.name}>
      <div className="la-card-heading"><AccountIcon type={account.accountType} /><h3 title={account.name}>{account.name}</h3><button className="la-edit" aria-label={`修改${account.name}`} onClick={() => { onOpen(); submission.open(account) }}><Pencil size={15} /></button></div>
      <p className="la-balance-label">{accountTypes[account.accountType]} · {balanceLabel(account, balancesHidden)}</p><p className={`la-balance ${!balancesHidden && account.balanceCents < 0 ? 'negative' : ''}`}>{balancesHidden ? <span className="la-balance-mask" aria-label="余额已隐藏">••••••</span> : <><span>¥</span>{balanceText(creditAccount(account.accountType) ? Math.abs(account.balanceCents) : account.balanceCents)}</>}</p>
      <div className="la-actions">
        {creditAccount(account.accountType) && <button className="la-transfer la-repay" aria-label={`向${account.name}还款`} onClick={() => onTransfer(undefined, account)}><ArrowDownLeft size={16} aria-hidden="true" />还款</button>}
        <button className="la-transfer" aria-label={`从${account.name}转账`} onClick={() => onTransfer(account.id)}>转账<ArrowUpRight size={16} aria-hidden="true" /></button>
      </div>
    </article>)}</div></> : <div className="la-empty"><Wallet size={28} strokeWidth={1.5} /><h3>还没有交易账户</h3><p>添加银行卡、零钱或饭卡，并填写当前余额。</p><button className="lp-secondary" onClick={openNew}><Plus size={15} />新增账户</button></div>}
    {submission.form && <LedgerModal title={submission.form.account ? '修改账户' : '新增账户'} close={submission.close}><AccountForm key={submission.form.key} session={submission.form} submit={input => submission.submit(submission.form!.key, input)} cancel={submission.close} balancesHidden={balancesHidden} /></LedgerModal>}
  </section>
}

function AccountForm({ session, submit, cancel, balancesHidden }: { session: NonNullable<ReturnType<typeof useAccountSubmission>['form']>; submit: (read: () => ReturnType<typeof ledgerAccountCreateSchema.parse> | ReturnType<typeof ledgerAccountUpdateSchema.parse>) => Promise<void>; cancel: () => void; balancesHidden: boolean }) {
  const { account, pending, frozen, message, latestBalanceCents } = session
  const [name, setName] = useState(session.command?.input.name ?? account?.name ?? '')
  const [type, setType] = useState<AccountType | ''>(session.command?.input.accountType ?? account?.accountType ?? '')
  const rule = type && balanceRule(type)
  const [balance, setBalance] = useState(((session.command?.input.balanceCents ?? account?.balanceCents ?? 0) / 100).toFixed(2))
  const [balanceError, setBalanceError] = useState('')
  function formatBalance() {
    try {
      const value = balanceInput(balance)
      setBalance(value.formatted); setBalanceError('')
      return value.cents
    } catch (error) {
      setBalanceError(error instanceof Error ? error.message : '金额格式有问题，请检查余额。')
    }
  }
  function save(event: FormEvent) {
    event.preventDefault()
    const cents = formatBalance()
    if (cents === undefined) return
    if (!frozen && !type) return setBalanceError('请选择账户类型。')
    if (!frozen && rule === 'nonnegative' && cents < 0) return setBalanceError('该账户余额不能为负，请同时修正余额。')
    if (!frozen && rule === 'nonpositive' && cents > 0) return setBalanceError('消费信贷余额不能为正，请同时修正余额。')
    void submit(() => {
      const value = !account ? ledgerAccountCreateSchema.safeParse({ requestId: crypto.randomUUID(), name, accountType: type, balanceCents: cents }) : ledgerAccountUpdateSchema.safeParse({
        requestId: crypto.randomUUID(),
        ...(type !== account.accountType ? { accountType: type } : {}),
        ...(name.trim() !== account.name ? { name } : {}),
        ...(cents !== (latestBalanceCents ?? account.balanceCents) ? { balanceCents: cents, expectedBalanceCents: latestBalanceCents ?? account.balanceCents } : {}),
      })
      if (!value.success) throw new Error(value.error.issues[0]?.message)
      return value.data
    })
  }
  return <form className="la-form" onSubmit={save} autoComplete="off" noValidate>
    <label className="lp-field">账户名称<input type="text" name="ledger-account-name" aria-label="账户名称" data-initial-focus autoComplete="off" required disabled={pending || frozen} value={name} placeholder="例如：微信零钱" onChange={event => setName(event.target.value)} /><small>本人账户名称不能重复，最多 {ledgerLimits.accountName} 个字符。</small></label>
    <label className="lp-field">账户类型<select aria-label="账户类型" required disabled={pending || frozen} value={type} onChange={event => { setType(event.target.value as AccountType); setBalanceError('') }}>
      <option value="" disabled>请选择账户类型</option>
      {Object.entries(accountTypes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select></label>
    <label className="lp-field">{account ? '当前余额' : '初始余额'}<span className="la-field-unit">人民币 · 元</span><input type="text" name="ledger-account-balance" className={account && balancesHidden ? 'la-masked-balance' : undefined} autoComplete="off" aria-label={account ? '当前余额' : '初始余额'} aria-describedby={balanceError ? 'la-balance-hint la-account-error' : 'la-balance-hint'} aria-invalid={!!balanceError} inputMode="decimal" required disabled={pending || frozen} value={balance} onChange={event => { setBalance(event.target.value); setBalanceError('') }} onBlur={() => { if (!pending && !frozen) formatBalance() }} /></label>
    <p id="la-balance-hint" className="la-field-hint">{rule === 'nonnegative' ? '余额不能为负。' : rule === 'nonpositive' ? '待还金额填负数，结清填零。' : type === 'credit_card' ? '待还金额填负数，溢缴款填正数。' : '允许零和负数。'}最多两位小数。{account && '手工修正余额不会生成收支流水。'}</p>
    {(balanceError || message) && <p id="la-account-error" role="alert" className="lp-form-error">{balanceError || message}</p>}
    {latestBalanceCents !== undefined && <p role="status" className="la-conflict">最新余额为 {balancesHidden ? '••••••' : `¥${balanceText(latestBalanceCents)}`}。已保留你的输入，请核对后再次保存。</p>}
    <div className="lp-form-actions"><button className="lp-secondary" type="button" onClick={cancel}>取消</button><button className="lp-primary" type="submit" disabled={pending}>{pending ? '正在保存…' : frozen ? '重试原请求' : account ? latestBalanceCents === undefined ? '保存修改' : '核对后保存修改' : '保存账户'}</button></div>
  </form>
}
