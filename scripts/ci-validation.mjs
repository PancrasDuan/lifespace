import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

// Only reviewed navigation / ordinary reference prose has a lightweight PR
// path. Unknown paths, additions/deletions/renames, contracts, governance,
// executable files and test fixtures deliberately retain the full gate.
export const ordinaryDocs = new Set([
  'README.md',
  'docs/history.md',
  'docs/adventure/README.md',
  'docs/ledger/README.md',
  'docs/token.md',
  'docs/service-status-sources.md',
  'docs/itab-calendar-research.md',
  'docs/xai-substatus-research.md',
])

export const fullJobs = [
  'api', 'security', 'token_database', 'domain_database', 'collector_macos',
  'collector_linux', 'build', 'browser_1', 'browser_2', 'browser_3', 'browser_4',
]

const sha = /^[0-9a-f]{40}$/
function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
}

export function modeFor({ event, ref, baseRef, base, head, forced, created }, cwd = process.cwd()) {
  if (!sha.test(base ?? '') || !sha.test(head ?? '')) return 'full'
  try {
    git(['merge-base', '--is-ancestor', base, head], cwd)
    if (event === 'pull_request' && baseRef === 'main') {
      // NUL-delimited raw metadata/path pairs; disable rename detection so a moved
      // executable/contract can never look like just an ordinary Markdown edit.
      const raw = git(['diff', '--raw', '--no-renames', '-z', base, head, '--'], cwd)
      if (!raw.endsWith('\0')) return 'full'
      const fields = raw.slice(0, -1).split('\0')
      if (fields.length % 2 !== 0 || fields.length === 0) return 'full'
      return fields.every((value, index) => index % 2 === 0 ? /^:100644 100644 [0-9a-f]+ [0-9a-f]+ M$/.test(value) : ordinaryDocs.has(value)) ? 'docs' : 'full'
    }
    // main requires strict PR + validate, including admins, no PR bypass or
    // force-push. Only a normal one-parent squash advance gets the post-merge
    // light check; unusual pushes and manual runs keep full validation.
    if (event === 'push' && ref === 'refs/heads/main' && forced === 'false' && created === 'false') {
      const parents = git(['rev-list', '--parents', '-n', '1', head], cwd).trim().split(/\s+/)
      if (parents.length === 2 && parents[0] === head && parents[1] === base) return 'postmerge'
    }
  } catch {
    // Missing history, unreadable diff, or an unknown event cannot skip tests.
  }
  return 'full'
}

export function validateNeeds(needs, { event, ref }) {
  const required = ['secrets', ...fullJobs]
  if (!needs || typeof needs !== 'object' || Object.keys(needs).length !== required.length ||
      required.some(name => !Object.hasOwn(needs, name))) throw new Error('validate: dependency list does not match CI jobs')
  if (needs.secrets?.result !== 'success') throw new Error('validate: secrets/docs/check-mode job did not succeed')
  const mode = needs.secrets.outputs?.mode
  if (mode !== 'full' && !(mode === 'docs' && event === 'pull_request') &&
      !(mode === 'postmerge' && event === 'push' && ref === 'refs/heads/main')) throw new Error('validate: unknown or unexpected mode')
  const expected = mode === 'full' ? 'success' : 'skipped'
  const wrong = fullJobs.filter(name => needs[name]?.result !== expected)
  if (wrong.length) throw new Error(`validate: ${mode} requires ${expected}: ${wrong.map(name => `${name}=${needs[name]?.result ?? 'missing'}`).join(', ')}`)
  return mode
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const event = process.env.GITHUB_EVENT_NAME
  const ref = process.env.GITHUB_REF
  if (process.argv[2] === 'mode') {
    console.log(modeFor({
      event, ref, baseRef: process.env.CI_BASE_REF, base: process.env.CI_BASE,
      head: process.env.CI_HEAD, forced: process.env.CI_FORCED, created: process.env.CI_CREATED,
    }))
  } else if (process.argv[2] === 'validate') {
    console.log(`validate: ${validateNeeds(JSON.parse(process.env.NEEDS ?? 'null'), { event, ref })} passed`)
  } else throw new Error('usage: ci-validation.mjs mode|validate')
}
