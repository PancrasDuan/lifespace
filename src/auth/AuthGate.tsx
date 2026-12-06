import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Clock, Sun, Leaf } from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { z } from 'zod'
import './auth.css'
import { AccountMenu } from './AccountMenu'
import { VerifiedIdentityContext } from './identity'
import { accessFetch, setVerifiedOwner } from './request'
import { HomeSkeleton } from './HomeSkeleton'
import { usePageTitle } from '../app/usePageTitle'

const identitySchema = z.object({ user: z.object({ id: z.uuid(), email: z.email() }) })
type GateState = { kind: 'checking' | 'login' | 'unavailable' | 'denied' }
  | { kind: 'allowed'; id: string; email: string; signal: AbortSignal }

export function AuthGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<GateState>({ kind: 'checking' })
  const [rechecking, setRechecking] = useState(false)
  const queries = useQueryClient()
  const verified = useRef<{ ownerId: string; controller: AbortController } | undefined>(undefined)
  // Dialogs and toasts can live in body portals or the native top layer.
  // Hide all private rendering before paint without closing the user's draft.
  useLayoutEffect(() => {
    const root = document.documentElement
    if (state.kind !== 'allowed' || !rechecking) return
    root.setAttribute('data-lifespace-auth-rechecking', '')
    // Inert/visibility do not suspend document-level dismissal listeners or
    // the native dialog's cancel action. Preserve drafts until verification.
    const suspend = (event: Event) => {
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    const interactions = ['keydown', 'keyup', 'pointerdown', 'pointerup', 'click', 'cancel', 'submit', 'beforeinput']
    for (const type of interactions) window.addEventListener(type, suspend, true)
    return () => {
      root.removeAttribute('data-lifespace-auth-rechecking')
      for (const type of interactions) window.removeEventListener(type, suspend, true)
    }
  }, [state.kind, rechecking])
  useEffect(() => {
    let disposed = false
    let generation = 0
    let request: AbortController | undefined
    const clear = () => {
      verified.current?.controller.abort()
      verified.current = undefined
      setVerifiedOwner(undefined)
      queries.clear()
    }
    const check = async () => {
      if (disposed || request) return
      setRechecking(Boolean(verified.current))
      const current = ++generation
      const controller = new AbortController()
      request = controller
      const active = () => !disposed && current === generation && !controller.signal.aborted
      try {
        const response = await accessFetch('/api/auth/me', { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]) })
        if (!active()) return
        const body = response.ok ? identitySchema.safeParse(await response.json()) : undefined
        if (!active()) return
        if (!body?.success) {
          clear()
          setState({ kind: response.status === 401 || response.type === 'opaqueredirect' || response.redirected ? 'login' : response.status === 403 ? 'denied' : 'unavailable' })
          return
        }
        const { id, email } = body.data.user
        if (verified.current?.ownerId !== id) {
          clear()
          verified.current = { ownerId: id, controller: new AbortController() }
        }
        setVerifiedOwner({ id, signal: verified.current!.controller.signal })
        setState({ kind: 'allowed', id, email, signal: verified.current!.controller.signal })
      } catch {
        if (active()) { clear(); setState({ kind: 'unavailable' }) }
      } finally {
        if (request === controller) { request = undefined; setRechecking(false) }
      }
    }
    const cancel = () => { generation++; request?.abort(); request = undefined }
    const recheck = () => {
      if (document.visibilityState === 'visible') {
        // A later focus can follow another account's session change. A prior
        // in-flight check must not authorize the visible page on its result.
        if (request && verified.current) cancel()
        void check()
      } else {
        cancel()
        if (verified.current) setRechecking(true)
      }
    }
    const changed = () => { cancel(); clear(); setState({ kind: 'checking' }); void check() }
    const rejected = (event: Event) => {
      cancel(); clear(); setRechecking(false)
      const status = (event as CustomEvent<number>).detail
      setState({ kind: status === 401 ? 'login' : status === 403 ? 'denied' : 'unavailable' })
    }
    const pageHide = (event: PageTransitionEvent) => {
      if (event.persisted) { cancel(); clear(); setState({ kind: 'checking' }) }
    }
    const pageShow = (event: PageTransitionEvent) => { if (event.persisted) changed() }
    void check()
    window.addEventListener('focus', recheck)
    document.addEventListener('visibilitychange', recheck)
    window.addEventListener('pageshow', pageShow)
    window.addEventListener('pagehide', pageHide)
    window.addEventListener('lifespace-auth-session-changed', changed)
    window.addEventListener('lifespace-auth-rejected', rejected)
    return () => {
      disposed = true; cancel(); clear()
      window.removeEventListener('focus', recheck)
      document.removeEventListener('visibilitychange', recheck)
      window.removeEventListener('pageshow', pageShow)
      window.removeEventListener('pagehide', pageHide)
      window.removeEventListener('lifespace-auth-session-changed', changed)
      window.removeEventListener('lifespace-auth-rejected', rejected)
    }
  }, [queries])
  if (state.kind === 'checking' || (state.kind === 'allowed' && state.signal.aborted)) return <HomeSkeleton />
  if (state.kind === 'allowed') return <VerifiedIdentityContext value={{ ownerId: state.id, email: state.email, signal: state.signal }}>
    {/* Keep same-owner form state mounted while withholding old private UI from
        display and interaction until the fresh identity check succeeds. */}
    <div hidden={rechecking} inert={rechecking} style={{ display: rechecking ? 'none' : 'contents' }}>
      <Fragment key={state.id}>{children}</Fragment>
    </div>
    {rechecking && <div id="lifespace-auth-status" className="auth-screen auth-center" role="status">正在确认访问资格，请稍候。</div>}
  </VerifiedIdentityContext>
  return <>
    <AuthLayout title={state.kind === 'denied' ? '访问受限' : state.kind === 'login' ? '重新登录' : '连接暂不可用'}>
      <div className="auth-center">
        <h1 id="page-title" tabIndex={-1}>{state.kind === 'denied' ? '暂时无法进入' : state.kind === 'login' ? '请重新登录' : '暂时无法连接'}</h1>
        <p role="status">{state.kind === 'denied' ? '此账户尚未获准访问 LifeSpace，请联系维护者。' : state.kind === 'login' ? '登录已失效，请重新通过邮箱验证码登录。' : '认证服务暂时不可用，请稍后重试。'}</p>
        <button className="auth-primary" onClick={() => window.location.reload()}>{state.kind === 'login' ? '继续登录' : '重试'}</button>
      </div>
    </AuthLayout>
    <AccountMenu allowLogout={state.kind === 'denied'} />
  </>
}

export function AuthLayout({ children, title = '登录' }: { children: ReactNode; title?: string }) {
  usePageTitle(title)
  return (
    <main className="auth-screen">
      <a className="skip-link" href="#page-title">跳到主要内容</a>
      <div className="auth-columns">
        <section className="auth-story">
          <div className="auth-wordmark">
            Life<span>Space</span>.
          </div>
          <p className="auth-caption">把今天放在眼前</p>
          <h2>
            每天的小事，
            <br />
            都有归处。
          </h2>
          <p>
            时间、天气、信息与待办。
            <br />
            把日常放在一起，让今天更从容。
          </p>
          <div className="auth-tiles">
            <div>
              <Clock />
              留一点时间给自己
            </div>
            <div>
              <Sun />
              打开今天的好天气
            </div>
            <div>
              <Leaf />
              让日常慢慢有序
            </div>
          </div>
          <p className="auth-footer">LifeSpace · 你的每日工作台</p>
        </section>
        <section className="auth-card">{children}</section>
      </div>
    </main>
  )
}
