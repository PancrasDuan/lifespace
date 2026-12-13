import { z } from 'zod'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowUpRight, Bookmark, Pencil, Plus, Trash2, X } from 'lucide-react'
import { AppLayout } from '../app/AppLayout'
import { useVerifiedIdentity } from '../auth/identity'
import { authorizedFetch, authorizedMutation } from '../auth/request'
import './bookmarks.css'

type Link = { id: string; revision: string; title: string; url: string; tags: string[] }
type Editor = { action: 'create'; link?: undefined } | { action: 'edit' | 'delete'; link: Link }
const path = '/api/bookmarks'

function BookmarkDialog({ editor, close, saved }: { editor: Editor; close: () => void; saved: () => void }) {
  const { ownerId, signal } = useVerifiedIdentity()
  const dialog = useRef<HTMLDialogElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [pending, setPending] = useState('')
  const { action, link } = editor
  const deleting = action === 'delete'
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    node.querySelector('input')?.focus()
    return () => node.close()
  }, [])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const data = new FormData(event.currentTarget)
    const body =
      pending ||
      JSON.stringify({
        requestId: crypto.randomUUID(),
        change: {
          action,
          id: link?.id,
          revision: link?.revision,
          ...(!deleting && {
            url: data.get('url'),
            title: data.get('title'),
            tags: String(data.get('tags'))
              .split(/[,，]/)
              .map((tag) => tag.trim())
              .filter(Boolean),
          }),
        },
      })
    setBusy(true)
    setError('')
    try {
      const response = await authorizedMutation(path, body, signal, ownerId)
      const result = await response.json()
      if (response.ok && z.object({ saved: z.literal(true) }).safeParse(result).success) return saved()
      if (response.status !== 400 && response.status !== 409) throw Error()
      setPending('')
      setError(z.object({ error: z.object({ message: z.string() }) }).parse(result).error.message)
    } catch {
      setPending(body)
      setError('未能确认保存结果。可重试原请求，或刷新页面核对。')
    } finally {
      setBusy(false)
    }
  }

  const heading = deleting ? '删除书签' : link ? '编辑书签' : '新增书签'
  return (
    <dialog
      ref={dialog}
      aria-labelledby="bookmark-heading"
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
    >
      <form onSubmit={submit}>
        <header>
          <h2 id="bookmark-heading">{heading}</h2>
          <button type="button" aria-label="关闭" disabled={busy} onClick={close}>
            <X size={20} />
          </button>
        </header>
        {deleting ? (
          <>
            <p>确定删除「{link.title}」吗？删除后无法恢复。</p>
            <bdi>{link.url}</bdi>
          </>
        ) : (
          <>
            <label>
              网址
              <input
                name="url"
                type="url"
                required
                placeholder="https://example.com"
                maxLength={2048}
                defaultValue={link?.url}
                readOnly={busy || !!pending}
              />
            </label>
            <label>
              名称
              <input
                name="title"
                placeholder="留空使用域名"
                maxLength={255}
                defaultValue={link?.title}
                readOnly={busy || !!pending}
              />
            </label>
            <label>
              标签
              <input
                name="tags"
                placeholder="用逗号分隔，如 设计，工具"
                defaultValue={link?.tags.join('，')}
                readOnly={busy || !!pending}
              />
            </label>
          </>
        )}
        {error && <div role="alert">{error}</div>}
        <footer>
          <button type="button" disabled={busy} onClick={close}>
            取消
          </button>
          <button className={deleting ? 'danger' : 'primary'} disabled={busy}>
            {busy ? '处理中…' : pending ? '重试原请求' : deleting ? '确认删除' : '保存'}
          </button>
        </footer>
      </form>
    </dialog>
  )
}

export function Bookmarks() {
  const { ownerId, signal } = useVerifiedIdentity()
  const [links, setLinks] = useState<Link[]>()
  const [failed, setFailed] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [tag, setTag] = useState('')
  const [editor, setEditor] = useState<Editor>()
  useEffect(() => {
    const controller = new AbortController()
    const combined = AbortSignal.any([signal, controller.signal])
    authorizedFetch(path, combined, ownerId)
      .then(async (response) => {
        const list = z
          .array(
            z.object({
              id: z.uuid(),
              revision: z.uuid(),
              url: z.url({ protocol: /^(https?)$/ }),
              title: z.string(),
              tags: z.array(z.string()),
            }),
          )
          .parse(await response.json())
        if (!response.ok) throw Error()
        if (!combined.aborted) setLinks(list)
      })
      .catch(() => {
        if (!combined.aborted) setFailed(true)
      })
    return () => controller.abort()
  }, [ownerId, signal, refresh])

  function reload() {
    setEditor(undefined)
    setLinks(undefined)
    setFailed(false)
    setTag('')
    setRefresh((value) => value + 1)
  }
  const tags = [...new Set(links?.flatMap((item) => item.tags))]
  return (
    <AppLayout page="bookmarks" className="bookmarks-page">
      <header>
        <h1 id="page-title" tabIndex={-1}>
          书签
        </h1>
        <button className="primary" disabled={!links} onClick={() => setEditor({ action: 'create' })}>
          <Plus size={19} />
          新增书签
        </button>
      </header>
      {failed ? (
        <div role="alert">
          加载书签失败。<button onClick={reload}>重试</button>
        </div>
      ) : !links ? (
        <p role="status">正在加载书签…</p>
      ) : !links.length ? (
        <section className="empty">
          <Bookmark size={32} />
          <h2>还没有书签</h2>
          <p>添加常用网址，给它打上标签，方便下次查找。</p>
        </section>
      ) : (
        <>
          {tags.length > 0 && (
            <div className="filters" role="group" aria-label="按标签筛选">
              {['', ...tags].map((value) => (
                <button key={value} aria-pressed={value === tag} onClick={() => setTag(value)}>
                  {value || '全部'}
                  {!value && ' · ' + links.length}
                </button>
              ))}
            </div>
          )}
          <ul>
            {links
              .filter((item) => !tag || item.tags.includes(tag))
              .map((item) => (
                <li key={item.id}>
                  <a href={item.url} target="_blank" rel="noopener noreferrer">
                    <strong>
                      {item.title}
                      <ArrowUpRight size={17} aria-hidden="true" />
                    </strong>
                    <span>{item.url}</span>
                  </a>
                  <div className="actions">
                    <button aria-label={'编辑 ' + item.title} onClick={() => setEditor({ action: 'edit', link: item })}>
                      <Pencil size={17} />
                    </button>
                    <button
                      aria-label={'删除 ' + item.title}
                      onClick={() => setEditor({ action: 'delete', link: item })}
                    >
                      <Trash2 size={17} />
                    </button>
                  </div>
                  {!!item.tags.length && (
                    <div className="labels">
                      {item.tags.map((value) => (
                        <button key={value} onClick={() => setTag(value)}>
                          {value}
                        </button>
                      ))}
                    </div>
                  )}
                </li>
              ))}
          </ul>
        </>
      )}
      {editor && <BookmarkDialog editor={editor} close={() => setEditor(undefined)} saved={reload} />}
    </AppLayout>
  )
}
