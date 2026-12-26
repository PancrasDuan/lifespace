import { z } from 'zod'

export const starsFreshMs = 60 * 60 * 1000
export const starsRetentionMs = 24 * 60 * 60 * 1000

const httpUrlSchema = z.string().url().refine(value => {
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password
  } catch {
    return false
  }
})

const githubRepoUrlSchema = z.string().url().refine(value => {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.hostname === 'github.com' && !url.username && !url.password && !url.port
  } catch {
    return false
  }
})

export const starRepoSchema = z.object({
  id: z.number().int().positive(),
  name: z.string().min(1),
  fullName: z.string().min(1),
  owner: z.string().min(1),
  ownerType: z.enum(['Organization', 'User']),
  description: z.string().nullable(),
  htmlUrl: githubRepoUrlSchema,
  homepage: httpUrlSchema.nullable(),
  language: z.string().nullable(),
  topics: z.array(z.string()),
  stargazersCount: z.number().int().nonnegative(),
  archived: z.boolean(),
  starredAt: z.string().nullable(),
  pushedAt: z.string().nullable(),
})

export const starsWarningSchema = z.object({
  code: z.string().min(1),
  message: z.string().min(1),
})

export const starsResultSchema = z.object({
  username: z.string().min(1),
  fetchedAt: z.string().min(1),
  cacheHit: z.boolean(),
  stale: z.boolean(),
  truncated: z.boolean(),
  warning: starsWarningSchema.nullable(),
  items: z.array(starRepoSchema),
})

export type StarRepo = z.infer<typeof starRepoSchema>
export type StarsWarning = z.infer<typeof starsWarningSchema>
export type StarsResult = z.infer<typeof starsResultSchema>
