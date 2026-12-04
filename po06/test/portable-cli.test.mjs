import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { existsSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const cli = fileURLToPath(new URL('../lib/portable-cli.js', import.meta.url))
function run(args, input = '') {
  return spawnSync(process.execPath, [cli, ...args], { input, encoding: 'utf8', timeout: 10000 })
}

test('advisor CLI provides a readable review and never infers support from a missing source', () => {
  const request = { entry: 'verify', language: 'en', wish: 'Check the date.', currentResult: 'Start date: 12 May.',
    checks: [{ id: 'date', text: 'Draft gives the date.' }] }
  const prepared = run(['advisor-prepare'], JSON.stringify(request))
  assert.equal(prepared.status, 0, prepared.stderr)
  assert.equal(JSON.parse(prepared.stdout).messages.length, 2)
  const response = { checks: [{ id: 'date', assessment: 'supports', reason: 'The draft states the date.',
    evidence: [{ id: 'current-result', quote: '12 May' }] }] }
  const args = JSON.stringify({ ...request, response })
  const report = run(['advisor-finalize'], args)
  assert.equal(report.status, 0, report.stderr)
  const value = JSON.parse(report.stdout)
  assert.equal(value.checks[0].status, 'supported')
  assert.equal(run(['advisor-finalize', '--text'], args).stdout, value.text)
  response.checks[0].evidence[0].quote = '12 June'
  const rejected = run(['advisor-finalize'], JSON.stringify({ ...request, response }))
  assert.equal(JSON.parse(rejected.stdout).checks[0].status, 'unknown')
})

test('ZCode setup is repeatable and preserves locally edited text in a backup', () => {
  const dest = mkdtempSync(join(tmpdir(), 'wish-zcode-'))
  const installer = fileURLToPath(new URL('../scripts/install-zcode.mjs', import.meta.url))
  const install = (...args) => spawnSync(process.execPath, [installer, '--dest', dest, ...args], { encoding: 'utf8' })
  try {
    assert.equal(install('--check').status, 1)
    assert.equal(existsSync(join(dest, 'skills')), false)
    const installed = JSON.parse(install().stdout)
    assert.equal(installed.installed.length, 7)
    assert.equal(installed.activeRoute, 'session-start')
    assert.equal(install('--check').status, 0)
    assert.equal(JSON.parse(install().stdout).current, true)
    writeFileSync(join(dest, 'commands', 'advisor.md'), 'personal note')
    const updated = JSON.parse(install().stdout)
    assert.deepEqual(updated.installed, ['commands/advisor.md'])
    assert.equal(readFileSync(join(updated.backup, 'commands', 'advisor.md'), 'utf8'), 'personal note')
    assert.equal(install('--check').status, 0)
    const instructions = join(dest, 'AGENTS.md')
    const personal = '\ufeff# User rules\r\n\r\nKeep my format.  '
    const previous = '\ufeff<!-- wish-specializer:begin -->\r\nOld route.\r\n<!-- wish-specializer:end -->\r\n\r\n' + personal.slice(1)
    writeFileSync(instructions, previous)
    const enabled = JSON.parse(install().stdout)
    assert.equal(readFileSync(join(enabled.backup, 'AGENTS.md'), 'utf8'), previous)
    assert.equal(readFileSync(instructions, 'utf8'), personal)
    assert.equal(install().status, 0)
    assert.equal(install('--auto', 'off').status, 0)
    assert.equal(readFileSync(instructions, 'utf8'), personal)
    assert.equal(install('--auto', 'off', '--check').status, 0)
    writeFileSync(instructions, personal + '\r\n<!-- wish-specializer:begin -->')
    assert.equal(install().status, 2)
    assert.equal(readFileSync(instructions, 'utf8'), personal + '\r\n<!-- wish-specializer:begin -->')
  } finally {
    rmSync(dest, { recursive: true, force: true })
  }
})

test('prepare reads JSON from UTF-8 stdin and emits machine-readable messages', () => {
  const result = run(['prepare'], JSON.stringify({ wish: 'Compare exports', language: 'en' }))
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout).messages.map(m => m.role), ['system', 'user'])
})

test('task-rules exports both complete skill bodies for hosts with persistent task instructions', () => {
  const result = run(['task-rules'])
  assert.equal(result.status, 0, result.stderr)
  for (const name of ['wish-specializer', 'wish-advisor']) {
    const file = new URL('../skills/' + name + '/SKILL.md', import.meta.url)
    const body = readFileSync(file, 'utf8').split(/\r?\n---\r?\n/)[1].trim()
    assert.ok(result.stdout.includes(body))
    assert.equal(result.stdout.split(body).length, 2)
  }
  assert.equal(run(['task-rules', '--input', 'unrelated.json']).status, 2)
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
