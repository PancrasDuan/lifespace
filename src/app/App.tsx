import { PageContent } from './PageContent'
import { usePagePath } from './navigation'
import { AuthGate } from '../auth/AuthGate'
import { useEffect } from 'react'
import { rememberTokenConfirmation } from '../auth/token-confirmation-return'

export function App() {
  const path = usePagePath()
  useEffect(() => { rememberTokenConfirmation() }, [path])
  return (
    <AuthGate>
      <PageContent page={path === '/bookmarks' ? 'bookmarks' : path === '/tasks' ? 'tasks' : path === '/token' || path === '/token/devices/confirm' ? 'token' : path === '/finance' ? 'finance' : path === '/adventure' ? 'adventure' : path === '/news' ? 'news' : 'home'} />
    </AuthGate>
  )
}
