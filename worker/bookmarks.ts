import { z } from 'zod'
import { ApiError } from './upstream'
import { readBoundedBody } from './read-body'

const text = z
  .string()
  .trim()
  .normalize()
  .refine((s) => !/[\p{Cc}\p{Cs}]/u.test(s))
export const bookmarkFields = {
  url: z
    .string()
    .trim()
    .max(2048)
    .refine((s) => !/[\p{Cc}\p{Cs}]/u.test(s)),
  title: text.max(255),
  tags: z
    .array(
      text
        .min(1)
        .max(32)
        .refine((s) => !/[,，]/u.test(s)),
    )
    .max(20),
}
export const bookmarkTarget = { id: z.uuid(), revision: z.uuid() }
const command = z.strictObject({
  requestId: z.uuid(),
  change: z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('create'), ...bookmarkFields }),
    z.strictObject({ action: z.literal('edit'), ...bookmarkTarget, ...bookmarkFields }),
    z.strictObject({ action: z.literal('delete'), ...bookmarkTarget }),
  ]),
})

async function parse(request: Request) {
  let body: unknown
  try {
    if (!request.body || request.headers.get('Content-Type')?.split(';')[0].trim() !== 'application/json') throw Error()
    body = JSON.parse(await readBoundedBody(request.body, 32768, 5000))
  } catch {
    throw new ApiError('INVALID_BODY', '请核对书签内容', 400)
  }
  return body
}

function validateChange(body: unknown) {
  const parsed = command.safeParse(body)
  if (!parsed.success)
    throw new ApiError('INVALID_BOOKMARK', '请核对网址、名称和标签（最多 20 个，每个最多 32 字）', 400)
  const { requestId, change } = parsed.data
  if (change.action !== 'delete') {
    const url = URL.parse(change.url)
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.href.length > 2048)
      throw new ApiError('INVALID_URL', '请输入不含账号密码的 HTTP 或 HTTPS 网址，最长 2048 个字符', 400)
    change.url = url.href
    change.title ||= url.hostname.slice(0, 255)
    change.tags = [...new Set(change.tags)]
  }
  return { p_request: requestId, p_change: change }
}

export async function bookmarks(env: Partial<CloudflareEnv>, owner: string, request?: Request) {
  return runBookmarks(env, owner, request ? validateChange(await parse(request)) : undefined)
}

export function saveBookmark(env: Partial<CloudflareEnv>, owner: string, body: unknown) {
  return runBookmarks(env, owner, validateChange(body))
}

async function runBookmarks(env: Partial<CloudflareEnv>, owner: string, change?: ReturnType<typeof validateChange>) {
  const url = URL.parse(env.SUPABASE_URL ?? '')
  const key = env.SUPABASE_SECRET_KEY
  if (url?.protocol !== 'https:' || url.username || url.password || !key)
    throw new ApiError('BOOKMARKS_CONFIG', '书签服务未配置', 503)
  try {
    const name = change ? 'bookmarks_commit' : 'bookmarks_list'
    const response = await fetch(new URL('/rest/v1/rpc/' + name, url.origin), {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(12000),
      headers: {
        apikey: key,
        'Content-Type': 'application/json',
        ...(key.startsWith('eyJ') ? { Authorization: 'Bearer ' + key } : {}),
      },
      body: JSON.stringify({ p_owner: owner, ...change }),
    })
    if (!response.ok || !response.body) throw Error()
    const result = JSON.parse(await readBoundedBody(response.body, 16_000_000, 12000))
    if (!change && Array.isArray(result)) return result
    if (change && result === 'ok') return { saved: true }
    if (result === 'duplicate') throw new ApiError('DUPLICATE', '这个网址已收藏，请编辑已有书签。', 409)
    if (result === 'conflict') throw new ApiError('CONFLICT', '书签已变化，请刷新页面后核对。', 409)
    throw Error()
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError('BOOKMARKS_UNAVAILABLE', '暂时无法核对书签', 502)
  }
}
