import { useState, useContext } from 'react'
import { Trash2 } from 'lucide-react'
import { Modal, Icon, Confirm, WorkspaceContext } from './Editor'
import type { useTasks } from './useTasks'

export function Organization({ close, write }: { close: () => void; write: ReturnType<typeof useTasks>['write'] }) {
  const data = useContext(WorkspaceContext)
  const { groups, tags } = data
  const [group, setGroup] = useState(true)
  const [original, setOriginal] = useState<(typeof groups)[number]>()
  const latest = (group ? groups : tags).find((v) => v.id === original?.id)
  const changed = !!original && (original.name !== latest?.name || original.color !== latest?.color)
  const [edit, setEdit] = useState<{ id?: string; name: string; color: string | null }>()
  const [remove, setRemove] = useState<typeof edit>()
  const kind = group ? 'group' : 'tag',
    title = group ? '分组' : '标签'
  const reset = () => {
    setOriginal(undefined)
    setEdit(undefined)
    setRemove(undefined)
  }
  return (
    <Modal title="分组与标签" close={close}>
      <div className="switch">
        {['分组', '标签'].map((v, i) => (
          <button key={v} aria-pressed={group === !i} onClick={() => setGroup(!i)}>
            {v}
          </button>
        ))}
      </div>
      {(group ? groups : tags).map((v) => (
        <div key={v.id} className="orgRow">
          <button
            onClick={() => {
              setOriginal(v)
              setEdit(v)
            }}
          >
            <span className={'tag shade' + (v.color ?? v.name.charCodeAt(0) % 5)}>{v.name}</span>编辑
          </button>
          <Icon
            icon={Trash2}
            label={'删除' + v.name}
            onClick={() => {
              setOriginal(v)
              setRemove(v)
            }}
          />
        </div>
      ))}
      <footer>
        <button className="primary" onClick={() => setEdit({ name: '', color: '0' })}>
          新建{title}
        </button>
      </footer>
      {edit && (
        <Modal title={(edit.id ? '编辑' : '新建') + title} close={reset} dirty>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (changed) return
              write(kind, { operation: 'save', id: edit.id, name: edit.name, color: edit.color ?? '0' }, reset)
            }}
          >
            <input
              aria-label={title + '名称'}
              autoFocus
              required
              maxLength={60}
              value={edit.name}
              onChange={(e) => setEdit({ ...edit, name: e.target.value })}
            />
            <div className="days">
              {['紫', '橙', '红', '绿', '蓝'].map((v, i) => (
                <button
                  key={v}
                  type="button"
                  className={'shade' + i}
                  aria-pressed={Number(edit.color) === i}
                  onClick={() => setEdit({ ...edit, color: String(i) })}
                >
                  {v}
                </button>
              ))}
            </div>
            {changed && <p role="alert">{latest ? '已修改为「' + latest.name + '」，请重新打开后编辑。' : '该项已删除。'}</p>}
            <footer>
              <button type="button" onClick={reset}>
                取消
              </button>
              <button className="primary" disabled={changed}>
                保存
              </button>
            </footer>
          </form>
        </Modal>
      )}
      {remove && (
        <Confirm
          action={'删除' + title}
          cancel={reset}
          accept={() => (changed ? reset() : write(kind, { operation: 'delete', id: remove.id }, reset))}
        >
          {changed ? '该项已变化，本次不会删除。' : '删除「' + remove.name + '」后，关联的事项仍会保留。'}
        </Confirm>
      )}
    </Modal>
  )
}
