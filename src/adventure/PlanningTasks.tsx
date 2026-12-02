import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { Check, ListTodo } from 'lucide-react'
import { descriptionLimit } from '../shared/adventure-planning'
import type { PlanningPage, PlanningTask, TaskRange, TaskScope } from '../shared/adventure-planning'
import type { PlanningActions } from '../shared/adventure-actions'

import { useVerifiedIdentity } from '../auth/identity'
import { planningApi } from './planning-api'
import { TaskDateField } from './TaskDateField'
import { PlanningTaskHistory } from './PlanningReschedule'
import { PlanningCompletionOrigin } from './PlanningCompletionOrigin'
import { PlanningProgress } from './PlanningProgress'
import { PlanningRecord, PlanningMore } from './PlanningRecord'

export function TaskForm({ task, data: workspace, action, busy, close, remove, deleteConfirmation, reload }: {
  task?: PlanningTask; data: PlanningPage; action: Pick<PlanningActions, 'createTask' | 'editTask'>; busy: boolean; close: () => void; changeGoalPage: (page: number) => void; remove?: () => void; deleteConfirmation?: ReactNode; reload: () => Promise<unknown>
}) {
  const identity = useVerifiedIdentity()
  const [basis] = useState(() => ({ version: workspace.version, today: workspace.today }))
  const [candidateChanged, setCandidateChanged] = useState(false)
  const workspaceChanged = workspace.version !== basis.version || workspace.today !== basis.today
  const stale = !!task && (workspaceChanged || candidateChanged)
  const [candidates, setCandidates] = useState<PlanningPage>()
  const [candidatePage, setCandidatePage] = useState(1)
  const [candidateError, setCandidateError] = useState(false)
  const [candidateRetry, setCandidateRetry] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setCandidateError(false)
    setCandidates(undefined)
    void planningApi.load(identity.ownerId, { page: candidatePage, taskRange: 'today', taskPage: 1, taskScope: 'all', search: '', goalTaskPage: 1, includeTerminal: false }, AbortSignal.any([controller.signal, identity.signal, AbortSignal.timeout(15_000)]))
      .then(value => { if (!controller.signal.aborted) { setCandidates(value); if (value.version !== basis.version || value.today !== basis.today) setCandidateChanged(true) } })
      .catch(() => { if (!controller.signal.aborted) setCandidateError(true) })
    return () => controller.abort()
  }, [candidatePage, candidateRetry, identity.ownerId, identity.signal])
  const data = candidates ?? { ...workspace, goals: [], totalGoals: 0 }
  const candidateBusy = !candidates
  const changeCandidates = setCandidatePage
  const [title, setTitle] = useState(task?.title ?? '')
  const [description, setDescription] = useState(task?.description ?? '')
  const [plannedOn, setPlannedOn] = useState(task?.plannedOn ?? workspace.today)
  const [destination, setDestination] = useState(task?.goalId ?? '')
  const [selectedLabel, setSelectedLabel] = useState(task?.goalTitle ?? '')
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (stale) return
    const payload = { title, description, plannedOn, destination }
    if (await (task ? action.editTask({ id: task.id, ...payload }, basis.version) : action.createTask(payload))) close()
  }
  // Keep this component mounted through deletion so cancelling restores its draft.
  if (deleteConfirmation) return <>{deleteConfirmation}</>
  return <form onSubmit={event => { void submit(event) }}><fieldset disabled={busy}>
    <label>任务名称<input required maxLength={data.limits.name} autoComplete="off" value={title} onChange={event => setTitle(event.target.value)} /></label>
    <label>任务说明<textarea aria-label="任务说明" maxLength={descriptionLimit} rows={3} value={description} onChange={event => setDescription(event.target.value)} /></label>
    <>
      <TaskDateField value={plannedOn} onChange={setPlannedOn} today={workspace.today} originalDate={task?.plannedOn} disabled={busy} />
      <label>任务归属<select aria-label="任务归属" className={destination ? undefined : 'planning-destination-placeholder'} value={destination} onChange={event => { setDestination(event.target.value); setSelectedLabel(event.target.selectedOptions[0].text) }}>
        <option value="">默认独立任务</option>
        {destination && !data.goals.some(goal => goal.id === destination) && <option value={destination}>{selectedLabel}</option>}
        {data.goals.filter(goal => goal.capabilities.createTask?.allowed).map(goal => <option key={goal.id} value={goal.id}>{goal.title}</option>)}
      </select></label>
      {candidateBusy && <p role="status">{candidateError ? '暂时无法读取任务归属，请重试。' : '正在读取任务归属…'}</p>}
      {candidateError && <button type="button" onClick={() => setCandidateRetry(value => value + 1)}>重试任务归属</button>}
      {data.totalGoals > data.pageSize && <div className="planning-pagination"><small>目标候选 · 第 {data.page} 页</small><div>
        <button type="button" disabled={data.page <= 1} onClick={() => changeCandidates(data.page - 1)}>上一页目标</button>
        <button type="button" disabled={data.page * data.pageSize >= data.totalGoals} onClick={() => changeCandidates(data.page + 1)}>下一页目标</button>
      </div></div>}
    </>
    {stale && <p className="planning-field-hint" role="alert">数据或规划日期已更新。草稿已保留（可复制），请{!workspaceChanged ? '重新读取后' : ''}关闭并重新打开任务，核对最新内容再编辑。</p>}
    {stale && !workspaceChanged && <button type="button" disabled={busy} onClick={() => { void reload() }}>重新读取最新内容</button>}
    <div className="adventure-form-footer task-editor-footer">{task && remove && <button type="button" className="delete-task" disabled={busy || !task.capabilities.delete?.allowed} title={task.capabilities.delete?.reason} onClick={remove}>删除任务</button>}<button type="button" onClick={close}>取消</button>
      <button className="adventure-primary" type="submit" disabled={busy || stale || candidateBusy}>{busy ? '正在保存…' : task ? '保存任务' : '创建任务'}</button></div>
  </fieldset></form>
}

export function PlanningTasks({ data, blocked, changeRange, changePage, changeScope, changeSearch, edit, complete, cancel }: {
  data: PlanningPage; blocked: boolean; changeRange: (range: TaskRange) => void; changePage: (page: number) => void;
  changeScope: (scope: TaskScope) => void; changeSearch: (search: string) => void;
  edit: (task: PlanningTask) => void; complete: (task: PlanningTask) => void; cancel: (task: PlanningTask) => void;
}) {
  const [search, setSearch] = useState(data.search)
  const [expanded, setExpanded] = useState<string>()
  return <section className="planning-section planning-actions"><header><h2><ListTodo size={19} />一次性任务</h2>
    <div className="planning-task-ranges" aria-label="任务日期范围">{(['today', 'future', 'past'] as const).map((range, index) =>
      <button key={range} disabled={blocked} aria-pressed={data.taskRange === range} onClick={() => changeRange(range)}>{['今天', '未来', '过去'][index]}</button>)}</div>
  </header>
    <div className="planning-task-filters" title="按目标是否聚焦筛选任务；任务本身没有聚焦状态">
      <div className="planning-task-ranges" aria-label="任务视图">{(['all', 'focus'] as const).map(scope =>
        <button key={scope} disabled={blocked} aria-pressed={data.taskScope === scope} title={scope === 'all' ? '显示全部目标下的任务及独立任务' : '只显示聚焦目标下的任务，独立任务仍会保留'} onClick={() => changeScope(scope)}>{scope === 'all' ? '全部任务' : '只看聚焦目标'}</button>)}</div>
      <form onSubmit={event => { event.preventDefault(); changeSearch(search) }}>
        <label>搜索任务<input type="search" maxLength={100} value={search} onChange={event => setSearch(event.target.value)} placeholder="名称或说明" /></label>
        <button type="submit" disabled={blocked}>搜索</button>
      </form>
    </div>
    <PlanningProgress value={data.taskProgress} label="当前筛选任务进度" />
    {data.tasks.length === 0 ? <p className="adventure-empty">这个日期范围暂无任务。</p> : <div className="planning-task-list">{data.tasks.map(task => <article key={task.id} aria-label={`任务：${task.title}`} className={task.status === 'completed' ? 'planning-task completed' : 'planning-task'}>
      <PlanningRecord label={`任务详情：${task.title}`} open={expanded === task.id} disabled={blocked} toggle={() => setExpanded(expanded === task.id ? undefined : task.id)} summary={<>
        <span className="planning-record-mark">{task.status === 'completed' ? <Check size={18} /> : <span className="planning-task-circle" />}</span>
        <span className="planning-record-copy"><small>{task.independent ? '独立任务' : task.goalTitle}</small><strong>{task.title}</strong><small>{task.plannedOn} · {task.overdue ? '逾期，仍待完成' : task.status === 'completed' ? '已完成' : task.status === 'ended' ? '已结束' : '待完成'}</small></span>
        <span className="planning-record-meta">{task.reward ? `+${task.reward.amount} 经验` : task.status === 'ended' ? '已结束' : '待完成'}</span>
      </>}>
        {task.description && <p>{task.description}</p>}
        {task.reward && <p>本次奖励 {task.reward.amount} 点经验</p>}
        {task.completionOrigin && <p><PlanningCompletionOrigin origin={task.completionOrigin} /></p>}
        <PlanningTaskHistory key={`${task.id}:${data.version}`} id={task.id} />
        <div className="planning-record-actions">
          {task.status === 'completed' ? <button disabled={blocked || !task.capabilities.cancel?.allowed} title={task.capabilities.cancel?.reason} onClick={() => cancel(task)}>取消完成</button>
            : <button className="adventure-primary" disabled={blocked || !task.capabilities.complete?.allowed} title={task.capabilities.complete?.reason} onClick={() => complete(task)}>完成</button>}
          <PlanningMore>
            <button disabled={blocked || !task.capabilities.edit?.allowed} title={task.capabilities.edit?.reason} onClick={() => edit(task)}>编辑任务</button>
          </PlanningMore>
        </div>
      </PlanningRecord>
    </article>)}</div>}
    <footer className="planning-pagination"><small>共 {data.totalTasks} 项 · 第 {data.taskPage} 页</small><div>
      <button disabled={blocked || data.taskPage <= 1} onClick={() => changePage(data.taskPage - 1)}>上一页任务</button>
      <button disabled={blocked || data.taskPage * data.pageSize >= data.totalTasks} onClick={() => changePage(data.taskPage + 1)}>下一页任务</button>
    </div></footer>
  </section>
}
