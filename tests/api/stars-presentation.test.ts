import { expect, test } from 'vitest'
import type { StarRepo } from '../../src/shared/stars-contracts'
import {
  appIconPalette,
  appMonogram,
  buildFacets,
  filterAndSortStars,
  filterCompanies,
  formatStarCount,
  groupByCompany,
  otherLanguageKey,
  resolveCompany,
} from '../../src/stars/repo-presentation'

const sampleRepos: StarRepo[] = [
  {
    id: 1,
    name: 'zx',
    fullName: 'google/zx',
    owner: 'google',
    ownerType: 'Organization',
    description: 'A tool for writing better scripts',
    htmlUrl: 'https://github.com/google/zx',
    homepage: 'https://google.github.io/zx/',
    language: 'JavaScript',
    topics: ['cli', 'scripts'],
    stargazersCount: 44100,
    archived: false,
    starredAt: '2026-12-24T10:00:00Z',
    pushedAt: '2026-12-20T10:00:00Z',
  },
  {
    id: 2,
    name: 'harness2',
    fullName: 'google-research/harness2',
    owner: 'google-research',
    ownerType: 'Organization',
    description: 'Research harness',
    htmlUrl: 'https://github.com/google-research/harness2',
    homepage: null,
    language: 'Python',
    topics: ['ai'],
    stargazersCount: 5200,
    archived: false,
    starredAt: '2026-12-25T09:00:00Z',
    pushedAt: '2026-12-25T10:00:00Z',
  },
  {
    id: 3,
    name: 'gemini-cli',
    fullName: 'google-gemini/gemini-cli',
    owner: 'google-gemini',
    ownerType: 'Organization',
    description: 'Gemini CLI',
    htmlUrl: 'https://github.com/google-gemini/gemini-cli',
    homepage: 'https://ai.google.dev/',
    language: 'TypeScript',
    topics: ['ai', 'cli'],
    stargazersCount: 68000,
    archived: false,
    starredAt: '2026-12-25T10:00:00Z',
    pushedAt: '2026-12-24T10:00:00Z',
  },
  {
    id: 4,
    name: 'arthas',
    fullName: 'alibaba/arthas',
    owner: 'alibaba',
    ownerType: 'Organization',
    description: 'Java Diagnostic Tool',
    htmlUrl: 'https://github.com/alibaba/arthas',
    homepage: null,
    language: 'Java',
    topics: ['java'],
    stargazersCount: 36000,
    archived: false,
    starredAt: '2026-12-22T10:00:00Z',
    pushedAt: '2026-12-21T10:00:00Z',
  },
  {
    id: 5,
    name: 'ai-agent-handbook',
    fullName: 'aliyun/ai-agent-handbook',
    owner: 'aliyun',
    ownerType: 'Organization',
    description: 'Aliyun AI handbook',
    htmlUrl: 'https://github.com/aliyun/ai-agent-handbook',
    homepage: null,
    language: null,
    topics: ['ai'],
    stargazersCount: 1500,
    archived: false,
    starredAt: '2026-12-23T10:00:00Z',
    pushedAt: '2026-12-23T10:00:00Z',
  },
  {
    id: 6,
    name: 'autoscraper',
    fullName: 'alirezamika/autoscraper',
    owner: 'alirezamika',
    ownerType: 'User',
    description: 'Smart scraper',
    htmlUrl: 'https://github.com/alirezamika/autoscraper',
    homepage: null,
    language: 'Python',
    topics: ['scraping'],
    stargazersCount: 6100,
    archived: false,
    starredAt: '2026-12-20T10:00:00Z',
    pushedAt: '2026-12-19T10:00:00Z',
  },
]

test('按仓库名生成独立项目字母徽章与稳定配色，同作者不同项目可明确区分', () => {
  expect(appMonogram('zx')).toBe('ZX')
  expect(appMonogram('guava')).toBe('GU')
  expect(appMonogram('shadcn-ui')).toBe('SU')
  expect(appMonogram('next.js')).toBe('NJ')
  expect(appMonogram('antigravityCli')).toBe('AC')
  expect(appMonogram('星标工具')).toBe('星')

  expect(appIconPalette('google/zx')).toEqual(appIconPalette('GOOGLE/ZX'))
  expect(appMonogram('zx')).not.toBe(appMonogram('guava'))
  expect(appIconPalette('google/zx')).not.toEqual(appIconPalette('google/guava'))
})

test('精确白名单归并常见大厂多组织，不误归并相似前缀的个人账号', () => {
  expect(resolveCompany(sampleRepos[0])).toMatchObject({ id: 'company:google', name: 'Google', isMergedBrand: true })
  expect(resolveCompany(sampleRepos[1])).toMatchObject({ id: 'company:google', name: 'Google', isMergedBrand: true })
  expect(resolveCompany(sampleRepos[3])).toMatchObject({ id: 'company:alibaba', name: 'Alibaba', isMergedBrand: true })
  expect(resolveCompany(sampleRepos[4])).toMatchObject({ id: 'company:alibaba', name: 'Alibaba', isMergedBrand: true })
  // alirezamika 绝不能误归并到 Alibaba
  expect(resolveCompany(sampleRepos[5])).toMatchObject({
    id: 'owner:alirezamika',
    name: 'alirezamika',
    kind: 'User',
    isMergedBrand: false,
  })

  const groups = groupByCompany(sampleRepos)
  expect(groups.map(group => [group.name, group.repos.length])).toEqual([
    ['Google', 3],
    ['Alibaba', 2],
    ['alirezamika', 1],
  ])
  expect(groups[0].owners.map(owner => owner.name)).toEqual(['google', 'google-gemini', 'google-research'])
  expect(groups[0].multiRepoOwnersCount).toBe(0)

  expect(filterCompanies(groups, { query: '', onlyMulti: true }).map(group => group.name)).toEqual([
    'Google',
    'Alibaba',
  ])
  expect(filterCompanies(groups, { query: 'gemini', onlyMulti: true }).map(group => group.name)).toEqual(['Google'])
  expect(filterCompanies(groups, { query: 'scraper', onlyMulti: false }).map(group => group.name)).toEqual([
    'alirezamika',
  ])
})

test('多关键词搜索、语言筛选（含其他语言）、Topic 筛选与三种排序规则正确工作', () => {
  const facets = buildFacets(sampleRepos)
  // 语言计数之和精确等于总项目数（包含未标注语言的「其他」分面）
  expect(facets.languages.reduce((sum, item) => sum + item.count, 0)).toBe(sampleRepos.length)
  expect(facets.languages.at(-1)).toEqual({ name: otherLanguageKey, label: '其他', count: 1 })

  expect(
    filterAndSortStars(sampleRepos, {
      query: '',
      language: otherLanguageKey,
      topLanguageNames: facets.topLanguageNames,
      topic: null,
      sort: 'starred',
    }).map(item => item.name),
  ).toEqual(['ai-agent-handbook'])

  expect(
    filterAndSortStars(sampleRepos, {
      query: 'google scripts',
      language: null,
      topic: null,
      sort: 'starred',
    }).map(item => item.name),
  ).toEqual(['zx'])

  expect(
    filterAndSortStars(sampleRepos, {
      query: '',
      language: null,
      topic: null,
      sort: 'stars',
    }).map(item => item.name),
  ).toEqual(['gemini-cli', 'zx', 'arthas', 'autoscraper', 'harness2', 'ai-agent-handbook'])

  expect(
    filterAndSortStars(sampleRepos, {
      query: '',
      language: null,
      topic: null,
      sort: 'updated',
    }).map(item => item.name)[0],
  ).toBe('harness2')

  expect(formatStarCount(980)).toBe('980')
  expect(formatStarCount(1200)).toBe('1.2k')
  expect(formatStarCount(44000)).toBe('44k')
  expect(formatStarCount(125400)).toBe('125k')
})
