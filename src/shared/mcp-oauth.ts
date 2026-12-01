import { z } from 'zod'

export const mcpScopes = ['ledger:accounts:read', 'ledger:entries:read', 'ledger:entries:create', 'ledger:refunds:create', 'adventure:read', 'adventure:planning:write', 'adventure:completion:write'] as const
export const defaultMcpScope = 'ledger:accounts:read' satisfies typeof mcpScopes[number]

// Storage capacity is independent of the currently published business scopes.
export const mcpScopeCapacity = 32
export const mcpScopeNameSchema = z.string().regex(/^[a-z][a-z0-9:_-]{0,63}$/)
export const mcpScopeHistorySchema = z.array(mcpScopeNameSchema).min(1).max(mcpScopeCapacity)
export const mcpScopeSelectionSchema = z.array(z.enum(mcpScopes).refine(scope => mcpScopeNameSchema.safeParse(scope).success)).max(mcpScopeCapacity)
export const mcpTokenScopesSchema = mcpScopeSelectionSchema.refine(scopes => new Set(scopes).size === scopes.length)
export const mcpGrantScopesSchema = mcpTokenScopesSchema.refine(scopes => scopes.length > 0)

export function sameMcpScopeSet(left: readonly string[], right: readonly string[]) {
  return left.length === right.length && left.every(scope => right.includes(scope)) && right.every(scope => left.includes(scope))
}

export const mcpScopeLabels: Record<typeof mcpScopes[number], { name: string; description: string }> = {
  'ledger:accounts:read': { name: '读取交易账户', description: '查看你的全部交易账户及余额。' },
  'ledger:entries:read': { name: '读取账单流水', description: '查看你的账单流水列表、单笔详情、退款关联和转账对侧。' },
  'ledger:entries:create': { name: '新建收支流水', description: '为你登记收入或支出。' },
  'ledger:refunds:create': { name: '登记退款', description: '为已有支出追加退款收入。' },
  'adventure:read': { name: '读取人生冒险', description: '查看目标、一次性任务、周期任务与相关进度。' },
  'adventure:planning:write': { name: '新建与编辑人生冒险', description: '创建和编辑目标、一次性任务及周期父任务。' },
  'adventure:completion:write': { name: '登记人生冒险完成', description: '确认一次性任务完成，登记一次真实周期行动。' },
}
