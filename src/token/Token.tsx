import { useState } from 'react'
import { AppLayout } from '../app/AppLayout'
import { authorizedFetch } from '../auth/request'
import { useResource } from './useResource'
import type { Raw } from './aggregate'
import { TokenDashboard } from './TokenDashboard'
import './token.css'

async function read(owner: string, signal: AbortSignal): Promise<Raw> {
  const response = await authorizedFetch('/api/token/raw', signal, owner)
  if (!response.ok) throw Error('Token 读取失败')
  return response.json()
}
export function Token() {
  const [attempt, retry] = useState(0)
  const { data, loading } = useResource(String(attempt), read)
  return (
    <AppLayout page="token" className="token-page">
      <div className="td">
        <header>
          <h1 id="page-title" tabIndex={-1}>
            Token 用量
          </h1>
          <span className="wide">跨设备、多 Agent 编码消耗与算力节律总览</span>
          <span className="zone">北京时间</span>
        </header>
        {data ? (
          <TokenDashboard raw={data} />
        ) : (
          <section role="status">
            {loading ? (
              '正在读取用量…'
            ) : (
              <>
                暂时无法读取用量 <button onClick={() => retry(attempt + 1)}>重试</button>
              </>
            )}
          </section>
        )}
      </div>
    </AppLayout>
  )
}
