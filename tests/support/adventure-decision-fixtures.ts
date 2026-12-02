// Synthetic fact responses for Worker contract tests only. Real SQL tests
// separately prove these exact read/commit contracts and persisted facts.
import { Temporal } from '@js-temporal/polyfill'
import type { PlanningGoal, PlanningTask } from '../../src/shared/adventure-planning'
import type { RecurringParent, RecurringChild } from '../../src/shared/adventure-recurring'

const id='00000000-0000-4000-8000-000000000055'
const goalId='00000000-0000-4000-8000-000000000056'
export const fingerprint='a'.repeat(64)
const target=(id:unknown)=>typeof id==='string'&&id!==''?{id,status:'active'}:null
const event=(id:unknown,today:string,amount=1)=>({id,amount,occurredOn:today,invalidated:false,goalStatus:null,
  calculation:{type:'fixed_task',completionId:id,count:1,coefficient:amount}})
const week=(startOn:string)=>({number:1,startOn,endOn:Temporal.PlainDate.from(startOn).add({days:6}).toString(),completed:0})
export function syntheticDecisionBasis(family:'goal'|'task'|'recurring',command:Record<string,unknown>,version:number,today:string) {
  const common={version,today,fingerprint,growth:{totalXp:5,actions:5,achievedGoals:0}}
  const kind=command.type, cancelling=kind==='cancelTaskCompletion'||kind==='cancelRecurringCompletion'
  const taskId=typeof command.id==='string'?command.id:id
  if (family==='goal') return {...common,facts:{state:{id:taskId,status:'active',pendingTasks:0,pendingRecurring:0,completedTasks:0,hasPrevious:false,hasNext:true},
    target:target(command.targetId),title:'目标',standards:['标准'],reward:kind==='achieveGoal'?{actionIds:[],sourceBytes:2}:null}}
  if (family==='task') return {...common,facts:{task:kind==='createTask'?null:{id:taskId,title:'任务',plannedOn:today,status:cancelling?'completed':'pending',
    completedOn:cancelling?today:null,currentGoalId:goalId,currentGoalKind:'real',currentGoalStatus:'active',historyArrangements:0,effectiveCompletionLocked:false},
    completion:cancelling?event(command.completionId,today):null,completionMatches:cancelling,destination:target(command.destination)}}
  const startOn=kind==='deleteRecurringTask'?Temporal.PlainDate.from(today).add({days:1}).toString():today
  return {...common,facts:{parent:kind==='createRecurringTask'?null:{id:taskId,title:'周期',periodType:'week',startOn,requiredCount:3,
    status:'active',endedOn:null,goalStatus:'active',completedPeriods:0,trackedPeriodNo:startOn>today?0:1,trackedPeriodSatisfied:false,
    effectiveChildren:cancelling?1:0,period:startOn>today?null:{...week(startOn),completed:cancelling?1:0}},
    completion:cancelling?{...event(command.completionId,today),parentId:taskId,childId:id}:null,destination:target(command.destination)}}
}

export function rawGoal(goal:PlanningGoal,index=0,total=1) {
  return {...goal,policyFacts:{id:goal.id,status:goal.status,pendingTasks:goal.progress.total-goal.progress.completed,
    pendingRecurring:0,completedTasks:goal.progress.completed,hasPrevious:index>0,hasNext:index+1<total}}
}
export function rawTask(task:PlanningTask,today:string) {
  const currentGoalId=task.goalId??goalId
  const completion=task.completionId?{...event(task.completionId,task.completedOn??today,task.reward?.amount??1),
    calculation:task.reward?.calculation??event(task.completionId,today).calculation}:null
  return {...task,policyFacts:{task:{id:task.id,title:task.title,plannedOn:task.plannedOn,status:task.status,completedOn:task.completedOn,
    currentGoalId,currentGoalKind:task.independent?'inbox':'real',currentGoalStatus:'active',historyArrangements:task.totalArrangements??0,effectiveCompletionLocked:false},
    completion,completionMatches:!!completion,destination:task.goalId?target(task.goalId):null}}
}
export function rawParent(parent:RecurringParent) {
  return {...parent,policyFacts:{parent:{id:parent.id,title:parent.title,periodType:parent.periodType,startOn:parent.startOn,requiredCount:parent.requiredCount,
    status:parent.status==='ended'?'ended':'active',endedOn:parent.endedOn,goalStatus:'active',completedPeriods:parent.completedPeriods,
    trackedPeriodNo:parent.currentPeriod?.number??0,trackedPeriodSatisfied:parent.currentPeriod?.satisfied??false,effectiveChildren:parent.effectiveChildren,period:parent.currentPeriod},
    completion:null,destination:null}}
}
export function rawChild(child:RecurringChild,parent:RecurringParent) {
  const facts=rawParent(parent).policyFacts
  return {...child,policyFacts:{...facts,completion:{id:child.completionId,parentId:child.parentId,childId:child.id,amount:child.reward.amount,
    calculation:child.reward.calculation,occurredOn:child.snapshot.occurredOn,invalidated:child.invalidatedAt!==null,goalStatus:null}}}
}
