import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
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

  it('release-6-stages.json 结构合法、六阶段齐全且全节点可达', () => {
    expect(existsSync(graphPath)).toBe(true)
    const graph = JSON.parse(readFileSync(graphPath, 'utf8')) as ReleaseWorkflowGraph

    expect(existsSync(resolve(repoRoot, graph.reference))).toBe(true)
    expect(Array.isArray(graph.rules) && graph.rules.length).toBeGreaterThan(0)
    expect(Object.keys(graph.dynamic_targets ?? {}).length).toBeGreaterThan(0)
    expect(graph.nodes[graph.start]).toBeDefined()

    const nodeIds = new Set(Object.keys(graph.nodes))
    const dynamicIds = new Set(Object.keys(graph.dynamic_targets))
    const allowedKinds = new Set(['success', 'failure', 'decision', 'cancel'])
    const numericStages = new Set<number>()
    let terminalNodes = 0

    for (const [nodeId, node] of Object.entries(graph.nodes)) {
      if (typeof node.stage === 'number') numericStages.add(node.stage)
      expect(node.name.trim().length).toBeGreaterThan(0)
      expect(node.executor.trim().length).toBeGreaterThan(0)
      expect(Array.isArray(node.actions) && node.actions.length).toBeGreaterThan(0)
      expect(Array.isArray(node.completion) && node.completion.length).toBeGreaterThan(0)
      expect(Array.isArray(node.transitions)).toBe(true)

      if (node.transitions.length === 0) terminalNodes += 1

      for (const edge of node.transitions) {
        expect(allowedKinds.has(edge.kind)).toBe(true)
        expect(edge.when.trim().length).toBeGreaterThan(0)
        expect(edge.next).not.toBe(nodeId)
        expect(nodeIds.has(edge.next) || dynamicIds.has(edge.next)).toBe(true)
      }
    }

    expect([1, 2, 3, 4, 5, 6].every(stage => numericStages.has(stage))).toBe(true)
    expect(terminalNodes).toBeGreaterThan(0)

    const visited = new Set<string>([graph.start])
    const queue = [graph.start]
    while (queue.length > 0) {
      const current = queue.shift()!
      for (const edge of graph.nodes[current].transitions) {
        if (nodeIds.has(edge.next) && !visited.has(edge.next)) {
          visited.add(edge.next)
          queue.push(edge.next)
        }
      }
    }

    expect(visited.size).toBe(nodeIds.size)
  })
})
