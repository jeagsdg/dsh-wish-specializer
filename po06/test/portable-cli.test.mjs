import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const cli = fileURLToPath(new URL('../lib/portable-cli.js', import.meta.url))
function run(args, input = '') {
  return spawnSync(process.execPath, [cli, ...args], { input, encoding: 'utf8', timeout: 10000 })
}

test('prepare reads JSON from UTF-8 stdin and emits machine-readable messages', () => {
  const result = run(['prepare'], JSON.stringify({ wish: 'Compare exports', language: 'en' }))
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout).messages.map(m => m.role), ['system', 'user'])
})

test('finalize reads a file with spaces and a UTF-8 BOM, retaining whitespace in the wish', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wish-cli-'))
  try {
    const wish = '  中文\r\n第二行\t'
    const input = join(dir, 'request 1.json')
    writeFileSync(input, '\ufeff' + JSON.stringify({ wish, response: { intent: { text: '核对表格', relation: 'new' }, add: ['说明缺失行。'], scaffold: [], ask: [] } }))
    const result = run(['finalize', '--input', input])
    assert.equal(result.status, 0, result.stderr)
    const value = JSON.parse(result.stdout)
    assert.equal(value.status, 'specialized')
    assert.ok(value.prompt.startsWith(wish))
    assert.match(value.prompt, /说明缺失行/)
    assert.equal(run(['finalize', '--text', '--input', input]).stdout, value.prompt)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('missing and malformed responses pass through, including trailing spaces', () => {
  for (const response of [undefined, 'invalid']) {
    const wish = '  only this\r\n '
    const result = run(['finalize', '--text'], JSON.stringify({ wish, response }))
    assert.equal(result.status, 0)
    assert.equal(result.stdout, wish)
  }
})

test('CLI errors use stderr and exit 2', () => {
  for (const [args, input] of [
    [['prepare'], 'broken'], [['prepare'], '{}'], [['bad'], '{}'], [['prepare', '--text'], '{}'],
    [['prepare'], Buffer.from([0xff])], [['prepare'], 'x'.repeat(2 * 1024 * 1024 + 1)],
  ]) {
    const result = run(args, input)
    assert.equal(result.status, 2, result.error?.message)
    assert.equal(result.stdout, '')
    assert.equal(typeof JSON.parse(result.stderr).error, 'string')
  }
})

test('prepare accepts a quoted wish directly and rejects competing input sources', () => {
  const result = run(['prepare', '--wish', '  核对报价。 ', '--level', 'light', '--language', 'zh'])
  assert.equal(result.status, 0, result.stderr)
  assert.equal(JSON.parse(result.stdout).wish, '  核对报价。 ')
  assert.equal(JSON.parse(result.stdout).maxQuestions, 1)
  assert.equal(run(['prepare', '--wish', 'x', '--input', 'request.json']).status, 2)
  assert.equal(run(['finalize', '--wish', 'x']).status, 2)
})
