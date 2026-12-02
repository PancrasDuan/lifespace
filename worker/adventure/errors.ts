import { ApiError } from '../upstream'

export const planningErrors = {
  PLANNING_DATE_CHANGED: [409, '规划日期已变化，请刷新后重新确认操作'],
  PERIOD_FULL: [400, '本期已满足要求次数'],
  RECURRING_NOT_STARTED: [400, '周期任务尚未开始'],
  RECURRING_ALREADY_STARTED: [400, '周期任务已经开始'],
  RECURRING_START_PAST: [400, '开始日只能是今天或未来'],
  PENDING_RECURRING_TASKS: [400, '请先处理目标下全部未结束的周期任务'],
  PENDING_TASKS: [400, '请先删除未完成任务，或在编辑任务中移到其他进行中目标／独立任务'],
  VERSION_CONFLICT: [409, '数据已更新，请重新读取后确认操作'],
  REQUEST_ID_REUSED: [409, '请求编号已用于其他操作，请重新确认'],
  RECEIPT_UNKNOWN: [404, '无法确认历史结果，请勿重新提交并联系维护人员'],
  REPLAY_UNAVAILABLE: [409, '历史结果无法安全重放，请重新读取后确认'],
  SAME_DESTINATION: [400, '当前归属无需迁移'],
  NOT_FOUND: [404, '内容不存在或不属于当前账户'],
  READ_ONLY: [400, '内容已进入终态，只能查看'],
  RESCHEDULE_PAST: [400, '只能改到服务端今天或未来，不能补写过去完成'],
  SAME_DATE: [400, '新日期与当前执行日期相同，无需改期'],
  DATE_LOCKED: [400, '仅能取消实际完成日为今天的完成记录'],
  TASK_NOT_PENDING: [400, '仅待完成任务可以执行此操作'],
  DATE_STARTED: [400, '执行日已到，此操作不可用'],
  COMPLETION_CHANGED: [409, '这次完成已变化，请重新读取后确认'],
  INVALID_COMMAND: [400, '输入字段或内容无效'],
  COMMAND_TOO_LARGE: [400, '命令内容超出大小限制'],
  CAPACITY_REACHED: [400, '操作超出当前容量限制，未保存任何变更'],
} as const


export function planningError(code: keyof typeof planningErrors) {
  const [status,message]=planningErrors[code]
  return new ApiError(code,message,status)
}

export const unavailable = () => new ApiError('ADVENTURE_UNAVAILABLE', '暂时无法读取人生冒险，请稍后重试', 503)
