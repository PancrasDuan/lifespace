import { useId, useState, type FormEvent } from 'react'
import { useVerifiedIdentity } from '../auth/identity'
import { ledgerSetProjectSchema, type LedgerEntry } from '../shared/ledger'
import { saveLedgerProject } from './api'

type ProjectFieldProps = { projects: string[]; value: string; onChange: (value: string) => void; disabled: boolean }

export function ProjectField({ projects, value, onChange, disabled }: ProjectFieldProps) {
  const list = useId()
  return <label className="lp-field lp-project-field">所属项目<span className="lp-optional">选填</span>
    <input aria-label="所属项目" disabled={disabled} list={list} autoComplete="off" placeholder="输入或选择项目" value={value} onChange={event => onChange(event.target.value)} />
    <datalist id={list}>{projects.map(name => <option key={name} value={name} />)}</datalist>
  </label>
}

type ProjectEditorProps = {
  entry: LedgerEntry
  projects: string[]
  value: string
  onChange: (value: string) => void
  version: number
  saved: (revision: number) => void
  reload: () => void
}

export function ProjectEditor({ entry, projects, version, value: project, onChange, saved, reload }: ProjectEditorProps) {
  const identity = useVerifiedIdentity()
  const original = entry.project ?? ''
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const unchanged = project.trim() === original

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (pending || unchanged || identity.signal.aborted) return
    const input = ledgerSetProjectSchema.safeParse({ project, version })
    if (!input.success) {
      setError(input.error.issues[0]?.message)
      return
    }
    setPending(true)
    setError('')
    try {
      const receipt = await saveLedgerProject(identity.ownerId, entry.id, input.data.project, version, identity.signal)
      if (!identity.signal.aborted) saved(receipt.version)
    } catch (cause) {
      if (!identity.signal.aborted) setError(cause instanceof Error ? cause.message : '项目保存结果未确认，请刷新核对。')
    } finally {
      setPending(false)
    }
  }

  return <form className="lp-project-editor" onSubmit={submit}>
    <ProjectField projects={projects} value={project} onChange={onChange} disabled={pending} />
    <button className="lp-secondary" disabled={pending || unchanged}>{pending ? '正在保存…' : '保存项目'}</button>
    {error && <div role="alert" className="lp-form-error">{error} <button className="lp-secondary" type="button" onClick={reload}>刷新详情</button></div>}
  </form>
}
