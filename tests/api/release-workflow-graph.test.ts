import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

interface WorkflowTransition {
  kind: string
  when: string
  next: string
}

interface WorkflowNode {
  stage: number | string
  name: string
  executor: string
  actions: string[]
  completion: string[]
  transitions: WorkflowTransition[]
}

interface ReleaseWorkflowGraph {
  name: string
  version: number
  reference: string
  start: string
  rules: string[]
  nodes: Record<string, WorkflowNode>
  dynamic_targets: Record<string, string>
}

const repoRoot = fileURLToPath(new URL('../../', import.meta.url))
const agentsPath = resolve(repoRoot, 'AGENTS.md')
const skillPath = resolve(repoRoot, '.agents/skills/lifespace-workflow/SKILL.md')
const graphPath = resolve(repoRoot, '.agents/skills/lifespace-workflow/release-6-stages.json')

function countLines(content: string): number {
  return content.trimEnd().split(/\r?\n/).length
}

function collectReachable(startIds: Iterable<string>, nextOf: (id: string) => Iterable<string>): Set<string> {
  const visited = new Set<string>(startIds)
  const queue = [...visited]
  while (queue.length > 0) {
    const current = queue.shift()!
    for (const next of nextOf(current)) {
      if (!visited.has(next)) {
        visited.add(next)
        queue.push(next)
      }
    }
  }
  return visited
}

function extractHeadingSlugs(markdown: string): Set<string> {
  const slugs = new Set<string>()
  for (const line of markdown.split(/\r?\n/)) {
    const match = line.match(/^#{1,6}\s+(.+?)\s*#*\s*$/)
    if (!match) continue
    const slug = match[1]
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]+/gu, '')
      .replace(/\s+/g, '-')
    if (slug) slugs.add(slug)
  }
  return slugs
}

describe('LifeSpace 极简工作流与六阶段发布图', () => {
  it('AGENTS.md 保持精简并指向项目级 Skill 与六阶段发布图', () => {
    expect(existsSync(agentsPath)).toBe(true)
    const content = readFileSync(agentsPath, 'utf8')
    expect(countLines(content)).toBeLessThanOrEqual(30)
    expect(content).toContain('.agents/skills/lifespace-workflow/SKILL.md')
    expect(content).toContain('.agents/skills/lifespace-workflow/release-6-stages.json')
  })

  it('lifespace-workflow SKILL.md 符合行数上限与 frontmatter 规范', () => {
    expect(existsSync(skillPath)).toBe(true)
    const content = readFileSync(skillPath, 'utf8')
    expect(countLines(content)).toBeLessThanOrEqual(150)

    const frontmatter = content.match(/^---\r?\n([\s\S]*?)\r?\n---/)
    expect(frontmatter?.[1]).toBeTruthy()
    expect(frontmatter?.[1]).toMatch(/^name:\s*lifespace-workflow\s*$/m)
    expect(frontmatter?.[1]).toMatch(/^description:\s*\S+/m)
  })

  it('release-6-stages.json 结构合法、六阶段齐全、全节点前向/反向可达', () => {
    expect(existsSync(graphPath)).toBe(true)
    const graph = JSON.parse(readFileSync(graphPath, 'utf8')) as ReleaseWorkflowGraph

    expect(existsSync(resolve(repoRoot, graph.reference))).toBe(true)
    expect(Array.isArray(graph.rules) && graph.rules.length).toBeGreaterThan(0)
    expect(graph.dynamic_targets && typeof graph.dynamic_targets === 'object').toBe(true)

    const dynamicIds = new Set(Object.keys(graph.dynamic_targets))
    expect(dynamicIds.size).toBeGreaterThan(0)
    expect(graph.nodes[graph.start]).toBeDefined()

    const nodeIds = new Set(Object.keys(graph.nodes))
    const allowedKinds = new Set(['success', 'failure', 'decision', 'cancel'])
    const numericStages = new Set<number>()
    const usedDynamicTargets = new Set<string>()
    const terminalNodeIds: string[] = []
    const reverseEdges = new Map<string, string[]>()
    let maxNumericStage = 0

    for (const nodeId of nodeIds) reverseEdges.set(nodeId, [])

    for (const [nodeId, node] of Object.entries(graph.nodes)) {
      if (typeof node.stage === 'number') {
        numericStages.add(node.stage)
        maxNumericStage = Math.max(maxNumericStage, node.stage)
      }
      expect(node.name.trim().length).toBeGreaterThan(0)
      expect(node.executor.trim().length).toBeGreaterThan(0)
      expect(Array.isArray(node.actions) && node.actions.length).toBeGreaterThan(0)
      expect(Array.isArray(node.completion) && node.completion.length).toBeGreaterThan(0)
      expect(Array.isArray(node.transitions)).toBe(true)

      if (node.transitions.length === 0) terminalNodeIds.push(nodeId)

      for (const edge of node.transitions) {
        expect(allowedKinds.has(edge.kind)).toBe(true)
        expect(edge.when.trim().length).toBeGreaterThan(0)
        expect(edge.next).not.toBe(nodeId)
        expect(nodeIds.has(edge.next) || dynamicIds.has(edge.next)).toBe(true)
        if (dynamicIds.has(edge.next)) usedDynamicTargets.add(edge.next)
        if (nodeIds.has(edge.next)) reverseEdges.get(edge.next)!.push(nodeId)
      }
    }

    expect([1, 2, 3, 4, 5, 6].every(stage => numericStages.has(stage))).toBe(true)
    expect(terminalNodeIds.length).toBeGreaterThan(0)
    expect(usedDynamicTargets).toEqual(dynamicIds)
    expect(graph.nodes.closeout?.transitions.length).toBe(0)
    expect(graph.nodes.closeout?.stage).toBe(maxNumericStage)

    const forwardVisited = collectReachable([graph.start], id =>
      graph.nodes[id].transitions.map(edge => edge.next).filter(next => nodeIds.has(next)),
    )
    expect(forwardVisited.size).toBe(nodeIds.size)

    const backwardVisited = collectReachable(terminalNodeIds, id => reverseEdges.get(id) ?? [])
    expect(backwardVisited.size).toBe(nodeIds.size)
  })

  it('规范文档及兼容指针中的相对 Markdown 链接与锚点均有效', () => {
    const docsAgentsDir = resolve(repoRoot, 'docs/agents')
    const markdownFiles = [
      agentsPath,
      skillPath,
      resolve(repoRoot, 'docs/db-worker-boundary-governance.md'),
      ...readdirSync(docsAgentsDir)
        .filter(name => name.endsWith('.md'))
        .map(name => resolve(docsAgentsDir, name)),
    ]

    for (const filePath of markdownFiles) {
      const content = readFileSync(filePath, 'utf8')
      for (const match of content.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
        const rawTarget = match[1].trim()
        if (/^https?:\/\//.test(rawTarget) || rawTarget.startsWith('#')) continue

        const hashIndex = rawTarget.indexOf('#')
        const relPath = hashIndex >= 0 ? rawTarget.slice(0, hashIndex) : rawTarget
        const anchor = hashIndex >= 0 ? rawTarget.slice(hashIndex + 1).trim().toLowerCase() : ''
        const resolvedPath = resolve(dirname(filePath), relPath)

        expect(existsSync(resolvedPath), `Broken link ${rawTarget} in ${filePath}`).toBe(true)
        if (anchor) {
          const headings = extractHeadingSlugs(readFileSync(resolvedPath, 'utf8'))
          expect(headings.has(anchor), `Missing anchor #${anchor} in ${resolvedPath} (from ${filePath})`).toBe(true)
        }
      }
    }
  })
})
