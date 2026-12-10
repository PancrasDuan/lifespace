import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, posix, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

function withoutFences(content) {
  let fence
  const prose = []
  for (const line of content.split('\n')) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined
    } else if (marker) {
      fence = marker[1]
    } else prose.push(line)
  }
  return prose.join('\n')
}

function headingSlugs(content) {
  const counts = new Map(), slugs = new Set()
  for (const match of withoutFences(content).matchAll(/^#{1,6}\s+(.+?)\s*#*$/gm)) {
    const base = match[1].toLowerCase().replace(/[^\p{L}\p{N}\p{M}_ -]/gu, '').replace(/ /g, '-')
    const n = counts.get(base) ?? 0
    counts.set(base, n + 1)
    slugs.add(n ? `${base}-${n}` : base)
  }
  return slugs
}

// Covers inline links/images, reference definitions and Markdown headings
// used by this repository. Remote links and website-root routes are not local
// file references. Ignored/untracked build output cannot satisfy a repo link.
export function checkDocLinks(files, read) {
  const tracked = new Set(files)
  const dirs = new Set(['.'])
  for (const file of files) {
    for (let dir = posix.dirname(file); dir !== '.'; dir = posix.dirname(dir)) dirs.add(dir)
  }
  const errors = []
  let checked = 0
  for (const file of files.filter(name => name.endsWith('.md'))) {
    const content = read(file)
    for (const match of withoutFences(content).matchAll(/\]\((?:<([^>\n]+)>|((?:[^\s()]|\([^()\n]*\))+))(?:\s+"[^"]*")?\)|^ {0,3}\[[^\]\n]+\]:[ \t]*(?:<([^>\n]+)>|([^\s>]+))/gm)) {
      const target = match[1] || match[2] || match[3] || match[4]
      if (/^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(target)) continue
      checked++
      try {
        const hash = target.indexOf('#')
        const path = decodeURIComponent(hash < 0 ? target : target.slice(0, hash))
        const anchor = hash < 0 ? '' : decodeURIComponent(target.slice(hash + 1))
        const dest = path ? posix.normalize(posix.join(posix.dirname(file), path)).replace(/\/$/, '') : file
        if (!tracked.has(dest) && !dirs.has(dest)) throw new Error('missing repository path')
        if (anchor && dest.endsWith('.md')) {
          const text = read(dest)
          if (!headingSlugs(text).has(anchor) && !text.includes(`id="${anchor}"`)) throw new Error('missing heading anchor')
        }
      } catch (error) {
        errors.push(`${file}: ${target} (${error.message})`)
      }
    }
  }
  return { checked, errors }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = process.cwd()
  const files = [...new Set(execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean))]
    .filter(file => existsSync(resolve(root, file)))
  const result = checkDocLinks(files, file => readFileSync(resolve(root, file), 'utf8'))
  for (const error of result.errors) console.error(error)
  console.log(`Markdown local links: ${result.checked}, errors: ${result.errors.length}`)
  if (result.errors.length) process.exitCode = 1
}
