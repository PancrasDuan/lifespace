import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../..', import.meta.url))
const run = args => spawnSync('bash', args, { cwd: root, input: '', encoding: 'utf8', timeout: 5000 })

test('configuration helpers parse and refuse noninteractive credentials', () => {
  for (const name of ['local-dev-vars', 'configure-dnshe', 'configure-horoscope', 'prepare-ci-database']) {
    const result = run(['-n', `scripts/${name}.sh`])
    assert.equal(result.status, 0, result.stderr)
  }
  // Noninteractive paths exit before reading/writing any local or external state.
  for (const name of ['configure-dnshe', 'configure-horoscope']) {
    const result = run([`scripts/${name}.sh`])
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /交互/)
  }
})
