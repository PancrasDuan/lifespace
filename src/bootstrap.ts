// Retire only the old application authentication storage; preserve business
// pending commands and unrelated browser preferences.
try {
  const key = 'sb-zvdcjzjfhkjasikchceo-auth-token'
  for (const item of [key, `${key}-code-verifier`, `${key}-user`]) localStorage.removeItem(item)
  for (const item of ['lifespace.auth.recovery', 'lifespace.auth.resetPending']) sessionStorage.removeItem(item)
} catch { /* Browser storage may be unavailable. Access owns the new cookie. */ }
void import('./main')
