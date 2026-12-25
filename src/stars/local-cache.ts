import { z } from 'zod'
import { starsResultSchema, starsRetentionMs, type StarsResult } from '../shared/stars-contracts'

const storageKey = 'lifespace:stars:v1'

const envelopeSchema = z.object({
  ownerId: z.string().min(1),
  savedAt: z.number().finite().positive(),
  result: starsResultSchema,
})

export function loadLocalStarsCache(ownerId: string): { result: StarsResult; savedAt: number } | undefined {
  try {
    const raw = window.localStorage.getItem(storageKey)
    if (!raw) return undefined
    const parsed = envelopeSchema.safeParse(JSON.parse(raw))
    if (!parsed.success) {
      window.localStorage.removeItem(storageKey)
      return undefined
    }
    if (parsed.data.ownerId !== ownerId) {
      window.localStorage.removeItem(storageKey)
      return undefined
    }
    const fetchedMs = Date.parse(parsed.data.result.fetchedAt)
    const age = Date.now() - fetchedMs
    if (!Number.isFinite(fetchedMs) || age < 0 || age >= starsRetentionMs) {
      window.localStorage.removeItem(storageKey)
      return undefined
    }
    return {
      result: { ...parsed.data.result, cacheHit: true },
      savedAt: parsed.data.savedAt,
    }
  } catch {
    return undefined
  }
}

export function saveLocalStarsCache(ownerId: string, result: StarsResult): void {
  if (result.stale || result.warning !== null) return
  try {
    window.localStorage.setItem(
      storageKey,
      JSON.stringify({
        ownerId,
        savedAt: Date.now(),
        result: { ...result, cacheHit: false, stale: false, warning: null },
      }),
    )
  } catch {
    /* 浏览器禁用存储或容量不足时忽略，不影响线上读取。 */
  }
}

export function clearLocalStarsCache(): void {
  try {
    window.localStorage.removeItem(storageKey)
  } catch {
    /* 忽略受限存储异常。 */
  }
}
