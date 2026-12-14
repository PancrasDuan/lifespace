import { z } from 'zod'
import { bookmarkFields, bookmarkTarget, bookmarks, saveBookmark } from './bookmarks'
import { ApiError } from './upstream'

const requestId = z.uuid()
const query = z.strictObject({
  keyword: z.string().trim().normalize().min(1).optional(),
  tag: z.string().trim().normalize().min(1).max(32).optional(),
})
const schemas = {
  list_bookmarks: query,
  create_bookmark: z.strictObject({
    requestId,
    url: bookmarkFields.url,
    title: bookmarkFields.title.default(''),
    tags: bookmarkFields.tags.default([]),
  }),
  update_bookmark: z.strictObject({ requestId, ...bookmarkTarget, ...bookmarkFields }),
  delete_bookmark: z.strictObject({ requestId, ...bookmarkTarget }),
}
export type BookmarkToolName = keyof typeof schemas

const retry = '每次写入使用唯一 requestId，结果未知时仅用原编号与原参数重试。'
const select = '先查询当前书签，多个候选时让用户选择。版本冲突时重新查询并核对。'
const descriptions: Record<BookmarkToolName, string> = {
  list_bookmarks: '按新增时间倒序查询本人收藏。keyword 忽略大小写匹配名称、网址或标签，tag 精确匹配单个标签，两者同时满足。',
  create_bookmark: '按用户明确要求收藏 HTTP(S) 网址，名称留空取域名，标签默认空数组。' + retry,
  update_bookmark: '按用户明确要求完整替换网址、名称和标签，保留未要求修改的字段原值。' + select + retry,
  delete_bookmark: '删除本人一条收藏。' + select + '展示名称和网址，等待用户明确确认后再删除。' + retry,
}
export const bookmarkTools = (Object.keys(schemas) as BookmarkToolName[]).map(name => ({
  name,
  description: descriptions[name],
  inputSchema: z.toJSONSchema(schemas[name], { io: 'input' }),
  annotations: { readOnlyHint: name === 'list_bookmarks', destructiveHint: name === 'update_bookmark' || name === 'delete_bookmark' },
}))

export async function callBookmarkTool(env: Partial<CloudflareEnv>, owner: string, name: BookmarkToolName, input: unknown) {
  if (name === 'list_bookmarks') {
    const parsed = query.safeParse(input)
    if (!parsed.success) throw new ApiError('INVALID_QUERY', '请核对搜索词和标签', 400)
    const { keyword, tag } = parsed.data
    const term = keyword?.toLowerCase()
    const links = await bookmarks(env, owner)
    if (!Array.isArray(links)) throw new ApiError('BOOKMARKS_UNAVAILABLE', '暂时无法核对书签', 502)
    return { items: links.filter(({ title, url, tags }) =>
      (!tag || tags.includes(tag)) && (!term || [title, url, ...tags].some(value => value.toLowerCase().includes(term))),
    ) }
  }
  const parsed = schemas[name].safeParse(input)
  if (!parsed.success) throw new ApiError('INVALID_BOOKMARK', '请核对收藏参数', 400)
  const { requestId, ...fields } = parsed.data
  const action = { create_bookmark: 'create', update_bookmark: 'edit', delete_bookmark: 'delete' }[name]
  return saveBookmark(env, owner, { requestId, change: { action, ...fields } })
}
