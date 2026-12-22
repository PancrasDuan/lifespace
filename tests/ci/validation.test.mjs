import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fullJobs, planFor, validateNeeds } from '../../scripts/ci-validation.mjs'

test('classifies real Git changes conservatively, including moves and unavailable history', () => {
  const repo = mkdtempSync(join(tmpdir(), 'lifespace-ci-mode-'))
  const env = { ...process.env, GIT_AUTHOR_NAME: 'CI Fixture', GIT_AUTHOR_EMAIL: 'ci@example.invalid', GIT_COMMITTER_NAME: 'CI Fixture', GIT_COMMITTER_EMAIL: 'ci@example.invalid' }
  const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const file = (path, value) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), value) }
  const commit = () => { git('add', '-A'); git('commit', '-m', 'synthetic'); return git('rev-parse', 'HEAD') }
  const plan = (base, head, extra = {}) => planFor({ event: 'pull_request', baseRef: 'main', base, head, ...extra }, repo)
  const pr = (...args) => plan(...args).mode
  const push = (base, head, extra = {}) => planFor({ event: 'push', ref: 'refs/heads/main', base, head, forced: 'false', created: 'false', ...extra }, repo).mode
  try {
    git('init', '-q', '-b', 'main')
    for (const path of ['README.md', 'docs/history.md', 'docs/itab-calendar-research.md', 'docs/adventure/README.md', 'docs/ledger/README.md', 'docs/token.md', 'docs/service-status-sources.md', 'CONTEXT.md', 'AGENTS.md', 'DESIGN.md', 'docs/db-worker-boundary-governance.md', 'docs/agents/solution-design.md', 'docs/auth-setup.md', 'tools/token-collector/README.md', 'tests/fixture.md', 'src/app.ts', 'scripts/task.sh', '.github/workflows/ci.yml']) file(path, 'before')
    const workflow = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8')
    file('.github/workflows/ci.yml', workflow)
    const base = commit()
    file('docs/itab-calendar-research.md', 'after')
    const oneDoc = commit()
    file('docs/history.md', 'after')
    const docs = commit()
    assert.equal(pr(base, oneDoc), 'docs')
    assert.equal(pr(base, docs), 'docs')
    assert.equal(pr(base, base), 'full')
    assert.equal(pr(base, docs, { baseRef: 'codex/other' }), 'full')
    assert.equal(pr(base, '0'.repeat(40)), 'full')
    assert.equal(pr(docs, base), 'full')
    assert.equal(push(base, oneDoc), 'postmerge')
    assert.equal(push(base, docs), 'full') // two commits, not a normal squash advance
    assert.equal(push(base, oneDoc, { forced: 'true' }), 'full')
    assert.equal(push(base, oneDoc, { created: 'true' }), 'full')
    assert.equal(push(base, oneDoc, { ref: 'refs/heads/other' }), 'full')
    assert.equal(pr(base, oneDoc, { event: 'workflow_dispatch' }), 'full')
    for (const path of ['README.md', 'docs/adventure/README.md', 'docs/ledger/README.md', 'docs/token.md', 'docs/service-status-sources.md', 'CONTEXT.md', 'AGENTS.md', 'DESIGN.md', 'docs/db-worker-boundary-governance.md', 'docs/agents/solution-design.md', 'docs/auth-setup.md', 'tools/token-collector/README.md', 'tests/fixture.md', 'src/app.ts', 'scripts/task.sh', '.github/workflows/ci.yml', 'docs/unknown.md']) {
      git('reset', '--hard', docs)
      file(path, 'changed')
      const head = commit()
      assert.equal(pr(docs, head), 'full', path)
      assert.equal(pr(base, head), 'full', `mixed ${path}`)
      assert.equal(push(docs, head), 'postmerge', `protected normal squash ${path}`)
    }
    git('reset', '--hard', docs)
    rmSync(join(repo, 'docs/history.md'))
    renameSync(join(repo, 'src/app.ts'), join(repo, 'docs/history.md'))
    assert.equal(pr(docs, commit()), 'full', 'rename from executable')
    git('reset', '--hard', docs)
    git('update-index', '--chmod=+x', 'docs/itab-calendar-research.md')
    git('commit', '-m', 'executable doc')
    assert.equal(pr(docs, git('rev-parse', 'HEAD')), 'full', 'executable Markdown')
    git('reset', '--hard', docs)
    rmSync(join(repo, 'docs/itab-calendar-research.md'))
    assert.equal(pr(docs, commit()), 'full', 'deletion')
    git('reset', '--hard', base)
    file('worker/bookmarks.ts', 'bookmark')
    file('.github/workflows/ci.yml', workflow.replace(" && needs.secrets.outputs.skip_mac != 'true'", ''))
    const web = commit()
    assert.deepEqual(plan(base, web), { mode: 'full', skipMac: true })
    assert.equal(plan(base, web, { baseRef: 'codex/other' }).skipMac, false)
    assert.equal(plan(base, web, { event: 'workflow_dispatch' }).skipMac, false)
    assert.equal(plan(base, '0'.repeat(40)).skipMac, false)
    for (const path of ['tools/token-collector/cli.ts', 'src/shared/token-usage-contract.ts', 'src/shared/token-backend-contract.ts',
      'tests/support/token-collector-scheduler.mjs', 'tests/api/token-collector.test.ts', 'docs/evidence/token-onboarding/package.json',
      'package.json', 'package-lock.json', '.node-version', 'unknown/file']) {
      git('reset', '--hard', web)
      file(path, 'collector')
      assert.equal(plan(base, commit()).skipMac, false, path)
    }
    git('reset', '--hard', base)
    const pkgBase = {
      type: 'module',
      engines: { node: '>=24.0.0' },
      scripts: { 'build:collector': 'tsc -p tools/token-collector/tsconfig.json', 'test:collector-package': 'node a', 'test:collector-scheduler': 'node b' },
      dependencies: { zod: '4.6.7' },
      devDependencies: { '@tokscale/cli': '4.23.0', '@types/node': '26.6.4', typescript: '7.0.2', vite: '8.3.5' },
      allowScripts: { 'esbuild@0.28.2': true },
    }
    const lockBase = {
      lockfileVersion: 3,
      packages: {
        '': { engines: pkgBase.engines, dependencies: pkgBase.dependencies, devDependencies: pkgBase.devDependencies },
        'node_modules/@tokscale/cli': { version: '4.23.0', resolved: 'r1', integrity: 'i1' },
        'node_modules/@typescript/typescript-darwin-arm64': { version: '7.0.2', resolved: 'r2', integrity: 'i2' },
        'node_modules/esbuild': { version: '0.28.2', resolved: 'r3', integrity: 'i3', hasInstallScript: true },
        'node_modules/vite': { version: '8.3.5', resolved: 'r4', integrity: 'i4', dev: true },
        'node_modules/semver': { version: '7.8.5', resolved: 'r5', integrity: 'i5', dev: true },
      },
    }
    file('package.json', JSON.stringify(pkgBase, null, 2))
    file('package-lock.json', JSON.stringify(lockBase, null, 2))
    const depBase = commit()
    // Unrelated dev dependency bump (e.g. vite + semver + wrangler/workerd) skips macOS collector job.
    const pkgVite = structuredClone(pkgBase)
    pkgVite.devDependencies.vite = '8.4.5'
    pkgVite.allowScripts['workerd@1.20261202.0'] = true
    const lockVite = structuredClone(lockBase)
    lockVite.packages[''].devDependencies.vite = '8.4.5'
    lockVite.packages['node_modules/vite'].version = '8.4.5'
    lockVite.packages['node_modules/semver'].version = '7.8.6'
    lockVite.packages['node_modules/workerd'] = { version: '1.20261202.0', resolved: 'r6', integrity: 'i6', dev: true, hasInstallScript: true }
    file('package.json', JSON.stringify(pkgVite, null, 2))
    file('package-lock.json', JSON.stringify(lockVite, null, 2))
    assert.deepEqual(plan(depBase, commit()), { mode: 'full', skipMac: true })
    // Collector-relevant dependency, nested lockfile entry, script, or lifecycle hook changes must run macOS job.
    for (const [label, mutate] of [
      ['zod', (p, l) => { p.dependencies.zod = '4.6.8'; l.packages[''].dependencies.zod = '4.6.8' }],
      ['typescript', (p, l) => { p.devDependencies.typescript = '7.0.3'; l.packages[''].devDependencies.typescript = '7.0.3' }],
      ['tokscale lock', (_p, l) => { l.packages['node_modules/@tokscale/cli'].version = '4.24.0' }],
      ['typescript darwin binding', (_p, l) => { l.packages['node_modules/@typescript/typescript-darwin-arm64'].version = '7.0.3' }],
      ['nested @types/node dep', (_p, l) => { l.packages['node_modules/@types/node/node_modules/undici-types'] = { version: '8.9.1', resolved: 'r7', integrity: 'i7' } }],
      ['build:collector script', (p) => { p.scripts['build:collector'] = 'tsc -p other' }],
      ['test:collector-pricing script', (p) => { p.scripts['test:collector-pricing'] = 'node p' }],
      ['pretest:collector-package hook', (p) => { p.scripts['pretest:collector-package'] = 'echo pre' }],
      ['postinstall hook', (p) => { p.scripts.postinstall = 'echo post' }],
    ]) {
      git('reset', '--hard', depBase)
      const p = structuredClone(pkgBase)
      const l = structuredClone(lockBase)
      mutate(p, l)
      file('package.json', JSON.stringify(p, null, 2))
      file('package-lock.json', JSON.stringify(l, null, 2))
      assert.equal(plan(depBase, commit()).skipMac, false, label)
    }
    git('reset', '--hard', web)
    file('.github/workflows/ci.yml', workflow.replace('macos-15', 'macos-latest'))
    assert.equal(plan(base, commit()).skipMac, false)
    git('reset', '--hard', web)
    renameSync(join(repo, 'tools/token-collector/README.md'), join(repo, 'worker/moved.md'))
    assert.equal(plan(base, commit()).skipMac, false)
  } finally { rmSync(repo, { recursive: true, force: true }) }
})

const pr = { event: 'pull_request', ref: 'refs/pull/123/merge' }
const push = { event: 'push', ref: 'refs/heads/main' }
const needs = (mode) => ({
  secrets: { result: 'success', outputs: { mode, skip_mac: 'false' } },
  ...Object.fromEntries(fullJobs.map(job => [job, { result: mode === 'full' ? 'success' : 'skipped' }])),
})

test('validate accepts only complete full success or explicitly permitted light skips', () => {
  assert.equal(validateNeeds(needs('full'), pr), 'full')
  assert.equal(validateNeeds(needs('full'), { event: 'workflow_dispatch' }), 'full')
  assert.equal(validateNeeds(needs('docs'), pr), 'docs')
  assert.equal(validateNeeds(needs('postmerge'), push), 'postmerge')
  assert.throws(() => validateNeeds(needs('docs'), push))
  assert.throws(() => validateNeeds(needs('postmerge'), pr))
  assert.throws(() => validateNeeds(needs('postmerge'), { ...push, ref: 'refs/heads/other' }))
  for (const mode of ['full', 'docs', 'postmerge']) {
    const event = mode === 'postmerge' ? push : pr
    for (const job of ['secrets', ...fullJobs]) {
      for (const status of ['failure', 'cancelled', 'skipped', 'success', undefined]) {
        const expected = job === 'secrets' || mode === 'full' ? 'success' : 'skipped'
        if (status === expected) continue
        const value = needs(mode)
        value[job].result = status
        assert.throws(() => validateNeeds(value, event), `${mode} ${job} ${status}`)
      }
      const value = needs(mode)
      delete value[job]
      assert.throws(() => validateNeeds(value, event))
    }
  }
  assert.throws(() => validateNeeds(needs('unknown'), pr))
  assert.throws(() => validateNeeds({ ...needs('full'), surprise: { result: 'success' } }, pr))
  assert.throws(() => validateNeeds({}, pr))
})

test('only explicitly unaffected PRs may skip the macOS job alone', () => {
  const value = needs('full')
  value.secrets.outputs.skip_mac = 'true'
  value.collector_macos.result = 'skipped'
  assert.equal(validateNeeds(value, pr), 'full')
  for (const event of [push, { event: 'workflow_dispatch' }]) assert.throws(() => validateNeeds(value, event))
  for (const result of ['failure', 'cancelled', 'success', undefined])
    assert.throws(() => validateNeeds({ ...value, collector_macos: { result } }, pr))
  for (const job of fullJobs.filter(job => job !== 'collector_macos'))
    assert.throws(() => validateNeeds({ ...value, [job]: { result: 'skipped' } }, pr))
  for (const flag of ['false', '', undefined, 'yes']) {
    value.secrets.outputs.skip_mac = flag
    assert.throws(() => validateNeeds(value, pr))
  }
})

test('actual validate command exits successfully only for the required results', () => {
  const run = (value, context) => spawnSync(process.execPath, ['scripts/ci-validation.mjs', 'validate'], {
    env: { ...process.env, GITHUB_EVENT_NAME: context.event, GITHUB_REF: context.ref, NEEDS: JSON.stringify(value) },
    encoding: 'utf8',
  })
  for (const [mode, context] of [['full', pr], ['docs', pr], ['postmerge', push]]) {
    assert.equal(run(needs(mode), context).status, 0)
    for (const status of ['failure', 'cancelled', 'skipped']) {
      const value = needs(mode)
      value.secrets.result = status
      assert.notEqual(run(value, context).status, 0)
    }
  }
  for (const status of ['failure', 'cancelled', 'skipped']) {
    const value = needs('full')
    value.domain_database.result = status
    assert.notEqual(run(value, pr).status, 0)
  }
  assert.notEqual(run(needs('unknown'), pr).status, 0)
})

test('workflow always exposes validate with every job and only full mode runs expensive jobs', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8')
  assert.doesNotMatch(workflow, /paths-ignore|continue-on-error/)
  const jobs = [...workflow.split('jobs:\n')[1].matchAll(/^  (\w+):\s*$/gm)].map(match => match[1])
  assert.deepEqual(new Set(jobs), new Set(['secrets', ...fullJobs, 'validate']))
  assert.ok(workflow.includes('skip_mac: ${{ steps.mode.outputs.skip_mac }}'))
  for (const job of fullJobs) {
    const condition = job === 'collector_macos' ? " && needs.secrets.outputs.skip_mac != 'true'" : ''
    assert.ok(workflow.includes(`  ${job}:\n    needs: secrets\n    if: ${'$'}{{ needs.secrets.outputs.mode == 'full'${condition} }}`))
  }
  const gate = workflow.slice(workflow.indexOf('  validate:'))
  assert.match(gate, /name: validate\n    if: \$\{\{ always\(\) \}\}/)
  const dependencies = /needs: \[([^\]]+)\]/.exec(gate)[1].split(', ')
  assert.deepEqual(new Set(dependencies), new Set(['secrets', ...fullJobs]))
  assert.match(gate, /node scripts\/ci-validation\.mjs validate/)
})
