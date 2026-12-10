import test from 'node:test'
import assert from 'node:assert/strict'
import { checkDocLinks } from '../../scripts/check-doc-links.mjs'

const inspect = files => checkDocLinks(Object.keys(files), name => files[name])

test('valid local links cover files, directories, images, reference definitions, encoded paths and duplicate headings', () => {
  const result = inspect({
    'README.md': '# 入口\n[同页](#入口) [目录](docs/) [页](docs/page.md#当前) [空格](docs/a%20b.md) [外部](https://example.invalid)\n[ref]: docs/page.md#当前-1\n',
    'docs/page.md': '# 当前\n![图](img.png)\n## 当前\n[返回](../README.md)\n',
    'docs/a b.md': '# 另页',
    'docs/img.png': '',
  })
  assert.deepEqual(result, { checked: 7, errors: [] })
})

test('missing local assets, heading anchors and outside paths fail', () => {
  const result = inspect({
    'README.md': '[缺链接](docs/no.md) [缺锚](docs/page.md#no) [外部路径](../no.txt) [忽略产物](.cache/output.png) [无效编码](%ZZ)\n',
    'docs/page.md': '# hello',
  })
  assert.equal(result.checked, 5)
  assert.equal(result.errors.length, 5)
})

test('angle-delimited spaces, literal parentheses and fenced examples are distinguished', () => {
  const result = inspect({
    'README.md': '[space](<docs/a b.md>) [paren](docs/file(1).md)\n[ref]: <docs/a b.md>\n```md\n[example](not-a-link.md)\n```\n',
    'docs/a b.md': '# Hi',
    'docs/file(1).md': '# File',
  })
  assert.deepEqual(result, { checked: 3, errors: [] })
  assert.equal(inspect({ 'README.md': '[broken](<missing file.md>)' }).errors.length, 1)
})
