import { offset, type Raw } from '../../src/token/aggregate'
export function fixture(): Raw {
  const serverTime = '2026-12-25T12:00:00Z'
  const devices = ['MacBook Pro', 'Linux 开发机'].map((device_name, i) => ({
    device_id: 'machine-' + i,
    device_name,
    cli_version: '4.27.2',
    last_submitted_at: i ? '2026-12-21T12:00:00Z' : serverTime,
    last_time_metrics: { sessionCount: 150, maxConcurrentSessions: 16, longestContinuousMs: 54000000 },
  }))
  const dates = Array.from({ length: 60 }, (_, i) => offset('2026-12-25', -i))
  return {
    serverTime,
    devices,
    dailyActivity: dates.map((date, i) => ({
      date,
      device_id: devices[i % 2].device_id,
      active_time_ms: 3600000 * (i === 7 ? 48 : 8 + (i % 21)),
    })),
    dailyClients: dates.flatMap((date, i) =>
      ['Codex', 'Hermes Agent', 'Claude Code'].map((client, j) => ({
        date,
        client,
        device_id: devices[i % 2].device_id,
        models: [0, 1, 2].map((k) => {
          const n = Math.floor(((i === 7 ? 700 : 240 + ((i * 23) % 180)) * 1000000) / (j + 1) ** 3 / (k + 1) ** 2)
          return {
            providerId: ['OpenAI', 'DeepSeek', 'Anthropic'][j],
            modelId: ['gpt', 'deepseek', 'claude'][j] + '-' + (k + 1),
            tokens: {
              input: Math.round(n * 0.11),
              cacheRead: Math.round(n * 0.88),
              output: 52000,
              reasoning: 34000,
              cacheWrite: 3000,
            },
            cost: (n * (k + 1)) / 3000000,
            messages: 214,
            costProvenance: { kind: j === 1 ? 'unknown' : 'estimated' },
          }
        }),
      })),
    ),
  }
}
