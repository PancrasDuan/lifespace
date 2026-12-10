import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../..', import.meta.url))
const run = args => spawnSync('bash', args, { cwd: root, input: '', encoding: 'utf8', timeout: 5000 })

test('configuration helpers parse and refuse noninteractive credentials', () => {
  for (const name of ['local-dev-vars', 'configure-dnshe', 'configure-horoscope', 'token-device-onboarding', 'prepare-ci-database']) {
    const result = run(['-n', `scripts/${name}.sh`])
    assert.equal(result.status, 0, result.stderr)
  }
  // Noninteractive paths exit before reading/writing any local or external state.
  for (const name of ['configure-dnshe', 'configure-horoscope', 'token-device-onboarding']) {
    const result = run([`scripts/${name}.sh`])
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /交互/)
  }
})

test('device onboarding plan does not require or touch real credentials, devices or package', () => {
  const result = run(['scripts/token-device-onboarding.sh', '--plan'])
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /全部支持/)
  assert.match(result.stdout, /手动 offline/)
  assert.match(result.stdout, /确认后 online/)
  assert.match(result.stdout, /不会安装 timer 或删除状态/)
})
