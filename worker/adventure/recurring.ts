import { z } from 'zod'
import { Temporal } from '@js-temporal/polyfill'
import { planningReceiptSchema, recurringPeriodTypeSchema, recurringDateSchema, recurringCountSchema, taskRewardSchema } from '../../src/shared/adventure-planning'
import { recurringParentSchema, recurringChildSchema } from '../../src/shared/adventure-recurring'
import { planningError, unavailable } from './errors'
import { calculateGrowthChange, growthFactsSchema } from './growth'

const count=z.number().int().nonnegative().safe()
const goalStatus=z.enum(['active','achieved','ended'])
const periodFactsSchema=z.object({number:recurringCountSchema,startOn:recurringDateSchema,endOn:recurringDateSchema,completed:count})
const parentFactsSchema=z.object({
  id:z.uuid(),title:z.string(),periodType:recurringPeriodTypeSchema,startOn:recurringDateSchema,requiredCount:recurringCountSchema,
  status:z.enum(['active','ended']),endedOn:recurringDateSchema.nullable(),goalStatus,
  completedPeriods:count,trackedPeriodNo:count,trackedPeriodSatisfied:z.boolean(),effectiveChildren:count,period:periodFactsSchema.nullable(),
})
const eventFactsSchema=z.object({id:z.uuid(),parentId:z.uuid(),childId:z.uuid(),amount:count,calculation:taskRewardSchema.shape.calculation,
  occurredOn:recurringDateSchema,invalidated:z.boolean(),goalStatus:goalStatus.nullable()})
export const recurringDecisionFactsSchema=z.object({
  parent:parentFactsSchema.nullable(),completion:eventFactsSchema.nullable(),
  destination:z.object({id:z.uuid(),status:goalStatus}).nullable(),
})
type Facts=z.infer<typeof recurringDecisionFactsSchema>
export const recurringBasisSchema=z.union([
  z.strictObject({receipt:planningReceiptSchema}),
  z.strictObject({version:count,today:recurringDateSchema,growth:growthFactsSchema,facts:recurringDecisionFactsSchema,
    fingerprint:z.string().regex(/^[a-f0-9]{64}$/)}),
])
export type RecurringBasis=Exclude<z.infer<typeof recurringBasisSchema>,{receipt:unknown}>
export const recurringActions={
  adventure_create_recurring_task:'createRecurringTask',adventure_edit_recurring_task:'editRecurringTask',
  adventure_record_recurring_completion:'recordRecurringCompletion',adventure_cancel_recurring_completion:'cancelRecurringCompletion',
  adventure_end_recurring_task:'endRecurringTask',adventure_delete_recurring_task:'deleteRecurringTask',
} as const
export type RecurringAction=typeof recurringActions[keyof typeof recurringActions]
type PeriodType=z.infer<typeof recurringPeriodTypeSchema>
type RecurringRequest={startOn?:unknown;periodType?:unknown;requiredCount?:unknown;destination?:unknown}

const capacity=()=>planningError('CAPACITY_REACHED')
// Always use the ORIGINAL anchor. A clamped month/leap day never becomes the
// anchor for later periods. The SQL history decoder retains the old immutable
// interpretation and checks the Worker-supplied boundaries when committing.
export function calculatePeriod(anchor:string,type:PeriodType,day:string) {
  if (day<anchor) return null
  const start=Temporal.PlainDate.from(anchor), today=Temporal.PlainDate.from(day)
  const step=type==='month'?1:type==='quarter'?3:12
  const boundary=(index:number)=>type==='week'?start.add({days:index*7}):start.add({months:index*step},{overflow:'constrain'})
  let k=type==='week'?Math.floor(start.until(today,{largestUnit:'day'}).days/7)
    :Math.floor(((today.year-start.year)*12+today.month-start.month)/step)
  let first=boundary(k)
  if (Temporal.PlainDate.compare(first,today)>0) first=boundary(--k)
  const next=boundary(k+1)
  if (first.year<1||first.year>9999||next.year<1||next.year>9999) throw capacity()
  return {number:k+1,startOn:first.toString(),endOn:next.subtract({days:1}).toString()}
}
function currentPeriod(parent:z.infer<typeof parentFactsSchema>,today:string) {
  const computed=calculatePeriod(parent.startOn,parent.periodType,parent.endedOn??today)
  const actual=parent.period
  if (computed===null&&actual===null) return null
  if (!computed||!actual||computed.number!==actual.number||computed.startOn!==actual.startOn||computed.endOn!==actual.endOn) throw unavailable()
  return {...computed,completed:actual.completed,required:parent.requiredCount,satisfied:actual.completed>=parent.requiredCount,ratio:Math.min(1,actual.completed/parent.requiredCount)}
}
function recurringError(facts:Facts,kind:RecurringAction,today:string,request:RecurringRequest) {
  const {parent,completion,destination}=facts
  if (kind==='cancelRecurringCompletion'&&!completion) return 'NOT_FOUND'
  if (kind!=='createRecurringTask') {
    if (!parent) return 'NOT_FOUND'
    if (parent.status==='ended'||parent.goalStatus!=='active'||(completion?.goalStatus&&completion.goalStatus!=='active')) return 'READ_ONLY'
    if (kind==='cancelRecurringCompletion') {
      if (completion!.invalidated) return 'COMPLETION_CHANGED'
      if (completion!.occurredOn!==today) return 'DATE_LOCKED'
    }
    if (parent.startOn>today&&(kind==='recordRecurringCompletion'||kind==='endRecurringTask')) return 'RECURRING_NOT_STARTED'
    if (parent.startOn<=today&&(kind==='deleteRecurringTask'||request.startOn!==undefined)) return 'RECURRING_ALREADY_STARTED'
    if (kind==='recordRecurringCompletion'&&currentPeriod(parent,today)?.satisfied) return 'PERIOD_FULL'
  }
  if (typeof request.startOn==='string') {
    if (request.startOn<today) return 'RECURRING_START_PAST'
    const type=parent?.periodType??recurringPeriodTypeSchema.parse(request.periodType)
    calculatePeriod(request.startOn,type,request.startOn)
  }
  if (request.destination!==undefined&&request.destination!=='') {
    if (!destination) return 'NOT_FOUND'
    if (destination.status!=='active') return 'READ_ONLY'
  }
}
export function requireRecurringDecision(basis:RecurringBasis,kind:RecurringAction,request:RecurringRequest) {
  const error=recurringError(basis.facts,kind,basis.today,request)
  if (error) throw planningError(error)
}
export function recurringCounter(basis:RecurringBasis,kind:RecurringAction,request:RecurringRequest) {
  const parent=basis.facts.parent
  const anchor=typeof request.startOn==='string'?request.startOn:parent?.startOn
  if (!anchor) throw unavailable()
  const type=parent?.periodType??recurringPeriodTypeSchema.parse(request.periodType)
  const required=typeof request.requiredCount==='number'?request.requiredCount:parent?.requiredCount
  if (!required) throw unavailable()
  const period=calculatePeriod(anchor,type,parent?.endedOn??basis.today)
  const oldPeriod=parent?currentPeriod(parent,basis.today):null
  const priorSatisfied=!!parent&&!!oldPeriod&&parent.trackedPeriodNo===oldPeriod.number&&parent.trackedPeriodSatisfied
  const completed=(oldPeriod?.completed??0)+(kind==='recordRecurringCompletion'?1:kind==='cancelRecurringCompletion'?-1:0)
  if (!Number.isSafeInteger(completed)||completed<0) throw unavailable()
  const satisfied=period!==null&&completed>=required
  const delta=Number(satisfied)-Number(priorSatisfied)
  const completedPeriods=(parent?.completedPeriods??0)+delta
  if (!Number.isSafeInteger(completedPeriods)||completedPeriods<0) throw capacity()
  return { period, completed, satisfied, delta }
}
const denied=(reason:string)=>({allowed:false,reason})
const allowed={allowed:true}
function capability(facts:Facts,kind:RecurringAction,today:string,request:RecurringRequest={}) {
  const error=recurringError(facts,kind,today,request)
  if (!error) return allowed
  return denied(error==='PERIOD_FULL'?'本期已满足要求次数':error==='READ_ONLY'?'已进入终态，只能查看':
    error==='DATE_LOCKED'?'仅完成当天可以撤销':error==='RECURRING_NOT_STARTED'?'周期任务尚未开始':
    error==='RECURRING_ALREADY_STARTED'?'开始日已到':'当前操作不可用')
}
export const recurringParentFactsSchema=z.object(recurringParentSchema.shape).omit({capabilities:true,currentPeriod:true}).extend({
  policyFacts:recurringDecisionFactsSchema,
})
export const recurringChildFactsSchema=z.object(recurringChildSchema.shape).omit({capabilities:true}).extend({policyFacts:recurringDecisionFactsSchema})
export function projectParent({policyFacts,...parent}:z.infer<typeof recurringParentFactsSchema>,today:string) {
  const p=policyFacts.parent
  const status=p?.status==='ended'?'ended':p&&p.startOn>today?'not_started':'active'
  if (!p||p.id!==parent.id||p.startOn!==parent.startOn||p.periodType!==parent.periodType||p.requiredCount!==parent.requiredCount
    ||status!==parent.status||p.completedPeriods!==parent.completedPeriods||p.effectiveChildren!==parent.effectiveChildren) throw unavailable()
  const edit=capability(policyFacts,'editRecurringTask',today)
  return recurringParentSchema.parse({...parent,currentPeriod:currentPeriod(p,today),capabilities:{
    editRecurringTask:edit,changeDestination:edit,
    changeStartOn:capability(policyFacts,'editRecurringTask',today,{startOn:p.startOn}),
    recordRecurringCompletion:capability(policyFacts,'recordRecurringCompletion',today),
    endRecurringTask:capability(policyFacts,'endRecurringTask',today),deleteRecurringTask:capability(policyFacts,'deleteRecurringTask',today),
  }})
}
export function projectChild({policyFacts,...child}:z.infer<typeof recurringChildFactsSchema>,today:string) {
  const event=policyFacts.completion
  if (!event||event.id!==child.completionId||event.parentId!==child.parentId||event.childId!==child.id
    ||event.occurredOn!==child.snapshot.occurredOn||event.amount!==child.reward.amount||event.invalidated!==(child.invalidatedAt!==null)) throw unavailable()
  return recurringChildSchema.parse({...child,capabilities:{cancelRecurringCompletion:capability(policyFacts,'cancelRecurringCompletion',today)}})
}
export function recurringPreview(basis:RecurringBasis,kind:RecurringAction) {
  const {facts,version,today}=basis
  const common={version,today,allowed:true as const}
  if ((kind==='endRecurringTask'||kind==='deleteRecurringTask')&&facts.parent) {
    return {...common,requiresConfirmation:true as const,operation:kind,entityId:facts.parent.id,title:facts.parent.title,
      effectiveChildren:facts.parent.effectiveChildren,completedPeriods:facts.parent.completedPeriods,message:'确认后不可恢复，已有完成事实与奖励保留'}
  }
  if (kind==='cancelRecurringCompletion'&&facts.completion) {
    const event=facts.completion,change=calculateGrowthChange(basis.growth,-event.amount,-1,0)
    return {...common,requiresConfirmation:true as const,operation:kind,completionId:event.id,parentId:event.parentId,childId:event.childId,
      reward:{amount:event.amount,calculation:event.calculation},growthBefore:change.before,growthAfter:change.after,message:'撤销使本次行动失效，不恢复为待办'}
  }
  return {...common,requiresConfirmation:false as const,message:'保存后更新周期任务'}
}
