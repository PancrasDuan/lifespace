import { useEffect, useRef, useState } from 'react'
import { UserRound, LogOut } from 'lucide-react'

export function AccountMenu({ email, disabled = false, allowLogout = Boolean(email) }: { email?: string; disabled?: boolean; allowLogout?: boolean }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false) }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { setOpen(false); trigger.current?.focus() } }
    document.addEventListener('pointerdown', outside); document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape) }
  }, [open])
  function logout() {
    if (busy || !allowLogout) return
    setBusy(true)
    window.dispatchEvent(new CustomEvent('lifespace-auth-rejected', { detail: 401 }))
    window.location.assign('/cdn-cgi/access/logout')
  }
  return <div className="auth-account" ref={root}><button ref={trigger} className="auth-avatar" disabled={disabled} aria-label="账户菜单" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}><UserRound size={20} /></button>
    {open && <div className="auth-account-menu" role="menu" aria-label="账户">
      <p>{email ?? 'Access 会话'}</p><button role="menuitem" disabled={!allowLogout || busy} onClick={logout}><LogOut size={16} />{busy ? '正在退出…' : '退出登录'}</button>{allowLogout && <p>退出 Access 可能影响其他应用会话。</p>}

    </div>}
  </div>
}
