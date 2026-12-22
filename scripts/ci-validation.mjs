import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

// Only reviewed historical indexes / ordinary research prose have a light PR
// path. Unknown paths, additions/deletions/renames, contracts, governance,
// executable files, present-day contracts/README policies and test fixtures
// deliberately retain the full gate.
export const ordinaryDocs = new Set([
  'docs/history.md',
  'docs/itab-calendar-research.md',
  'docs/xai-substatus-research.md',
  'docs/tokscale-206-upstream-research.md',
])

export const fullJobs = [
  'api', 'security', 'token_database', 'domain_database', 'collector_macos',
  'collector_linux', 'build', 'browser_1', 'browser_2', 'browser_3', 'browser_4',
]

const sha = /^[0-9a-f]{40}$/
function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
}

const macCollectorPkgKeys = ['typescript', '@types/node', '@tokscale/cli', 'zod']
const macCollectorLockPrefixes = [
  'node_modules/@tokscale/', 'node_modules/@typescript/',
  'node_modules/typescript', 'node_modules/@types/node', 'node_modules/undici-types', 'node_modules/zod',
]
const isMacCollectorScript = key =>
  /^(?:pre|post)?(?:build:collector$|test:collector-|install$|prepare$)/.test(key)
const isMacCollectorLockKey = key =>
  macCollectorLockPrefixes.some(prefix =>
    prefix.endsWith('/') ? key.startsWith(prefix) : key === prefix || key.startsWith(prefix + '/')
  )

function pickCollectorMeta(entry) {
  const pick = group => Object.fromEntries(macCollectorPkgKeys.map(k => [k, group?.[k] ?? null]))
  return {
    engines: entry.engines ?? null,
    dependencies: pick(entry.dependencies),
    devDependencies: pick(entry.devDependencies),
    optionalDependencies: pick(entry.optionalDependencies),
  }
}

function macCollectorPackageSignature(rev, cwd) {
  const pkg = JSON.parse(git(['show', rev + ':package.json'], cwd))
  if (!pkg || typeof pkg !== 'object') return null
  const scripts = {}
  if (pkg.scripts && typeof pkg.scripts === 'object') {
    for (const key of Object.keys(pkg.scripts).sort()) {
      if (isMacCollectorScript(key)) scripts[key] = pkg.scripts[key] ?? null
    }
  }
  return JSON.stringify({
    type: pkg.type ?? null,
    overrides: pkg.overrides ?? null,
    scripts,
    ...pickCollectorMeta(pkg),
  })
}

function macCollectorLockSignature(rev, cwd) {
  const lock = JSON.parse(git(['show', rev + ':package-lock.json'], cwd))
  if (!lock || typeof lock !== 'object' || !lock.packages || typeof lock.packages !== 'object') return null
  const pkgs = lock.packages
  const relevant = {}
  for (const key of Object.keys(pkgs).sort()) {
    const entry = pkgs[key]
    if (!entry || typeof entry !== 'object') continue
    if (key === '') {
      relevant[key] = pickCollectorMeta(entry)
      continue
    }
    if (isMacCollectorLockKey(key)) {
      relevant[key] = {
        version: entry.version ?? null,
        resolved: entry.resolved ?? null,
        integrity: entry.integrity ?? null,
        hasInstallScript: Boolean(entry.hasInstallScript),
      }
    }
  }
  return JSON.stringify({ lockfileVersion: lock.lockfileVersion ?? null, relevant })
}

// Skip only the macOS package / launchd tests, and only for known unrelated PR paths.
function unrelatedToMacCollector(path, base, head, cwd) {
  if (path === '.github/workflows/ci.yml') {
    // Routing changes alone do not change what runs on the Mac.
    const job = rev => {
      const yaml = git(['show', rev + ':' + path], cwd)
      const global = yaml.match(/^[\s\S]*?^jobs:\n/m)
      const steps = yaml.match(/^  collector_macos:\n(?:    (?:needs|if):[^\n]*\n)*(    runs-on:[\s\S]*?)(?=^  \w+:)/m)
      return global && steps && global[0] + steps[1]
    }
    const before = job(base)
    return !!before && before === job(head)
  }
  if (path === 'package.json' || path === 'package-lock.json') {
    const sig = path === 'package.json' ? macCollectorPackageSignature : macCollectorLockSignature
    const before = sig(base, cwd)
    return before !== null && before === sig(head, cwd)
  }
  if (/^(src\/shared\/token-|docs\/evidence\/token-|tests\/api\/token-collector)/.test(path)) return false
  return /^(worker|src|public|db|docs|tests\/(api|browser|ci))\//.test(path) ||
    ['README.md', 'index.html', 'scripts/ci-validation.mjs'].includes(path)
}

const full = { mode: 'full', skipMac: false }

export function planFor({ event, ref, baseRef, base, head, forced, created }, cwd = process.cwd()) {
  if (!sha.test(base ?? '') || !sha.test(head ?? '')) return full
  try {
    git(['merge-base', '--is-ancestor', base, head], cwd)
    if (event === 'pull_request' && baseRef === 'main') {
      // NUL-delimited raw metadata/path pairs; disable rename detection so a moved
      // executable/contract can never look like just an ordinary Markdown edit.
      const raw = git(['diff', '--raw', '--no-renames', '-z', base, head, '--'], cwd)
      if (!raw.endsWith('\0')) return full
      const fields = raw.slice(0, -1).split('\0')
      if (fields.length % 2 !== 0 || fields.length === 0) return full
      const docs = fields.every((value, index) => index % 2 === 0 ? /^:100644 100644 [0-9a-f]+ [0-9a-f]+ M$/.test(value) : ordinaryDocs.has(value))
      if (docs) return { mode: 'docs', skipMac: false }
      const paths = fields.filter((_, index) => index % 2 === 1)
      return { mode: 'full', skipMac: paths.every(path => unrelatedToMacCollector(path, base, head, cwd)) }
    }
    // main requires strict PR + validate, including admins, no PR bypass or
    // force-push. Only a normal one-parent squash advance gets the post-merge
    // light check; unusual pushes and manual runs keep full validation.
    if (event === 'push' && ref === 'refs/heads/main' && forced === 'false' && created === 'false') {
      const parents = git(['rev-list', '--parents', '-n', '1', head], cwd).trim().split(/\s+/)
      if (parents.length === 2 && parents[0] === head && parents[1] === base) return { mode: 'postmerge', skipMac: false }
    }
  } catch {
    // Missing history, unreadable diff, or an unknown event cannot skip tests.
  }
  return full
}

export function validateNeeds(needs, { event, ref }) {
  const required = ['secrets', ...fullJobs]
  if (!needs || typeof needs !== 'object' || Object.keys(needs).length !== required.length ||
      required.some(name => !Object.hasOwn(needs, name))) throw new Error('validate: dependency list does not match CI jobs')
  if (needs.secrets?.result !== 'success') throw new Error('validate: secrets/docs/check-mode job did not succeed')
  const mode = needs.secrets.outputs?.mode
  if (mode !== 'full' && !(mode === 'docs' && event === 'pull_request') &&
      !(mode === 'postmerge' && event === 'push' && ref === 'refs/heads/main')) throw new Error('validate: unknown or unexpected mode')
  const skipMac = needs.secrets.outputs.skip_mac
  if (skipMac !== 'false' && !(skipMac === 'true' && mode === 'full' && event === 'pull_request'))
    throw new Error('validate: invalid macOS selection')
  const expected = name => mode === 'full' && !(name === 'collector_macos' && skipMac === 'true') ? 'success' : 'skipped'
  const wrong = fullJobs.filter(name => needs[name]?.result !== expected(name))
  if (wrong.length) throw new Error(`validate: ${mode} unexpected job results: ${wrong.map(name => `${name} expected ${expected(name)}, got ${needs[name]?.result ?? 'missing'}`).join(', ')}`)
  return mode
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const event = process.env.GITHUB_EVENT_NAME
  const ref = process.env.GITHUB_REF
  if (process.argv[2] === 'mode') {
    const { mode, skipMac } = planFor({
      event, ref, baseRef: process.env.CI_BASE_REF, base: process.env.CI_BASE,
      head: process.env.CI_HEAD, forced: process.env.CI_FORCED, created: process.env.CI_CREATED,
    })
    console.log('mode=' + mode)
    console.log('skip_mac=' + skipMac)
  } else if (process.argv[2] === 'validate') {
    console.log(`validate: ${validateNeeds(JSON.parse(process.env.NEEDS ?? 'null'), { event, ref })} passed`)
  } else throw new Error('usage: ci-validation.mjs mode|validate')
}
