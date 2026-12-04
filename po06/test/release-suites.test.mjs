import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

test('suite runner preserves JSON stdout and reports a false green as a failure', (t) => {
  const repo = mkdtempSync(join(tmpdir(), 'po06-suite-fixture-'))
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  const root = join(repo, 'po06')
  const tests = join(root, 'test')
  const scripts = join(root, 'scripts')
  const reports = join(repo, 'fresh reports')
  mkdirSync(tests, { recursive: true })
  mkdirSync(scripts)
  for (const name of ['run-suites.mjs', 'release-support.mjs']) {
    copyFileSync(fileURLToPath(new URL('../scripts/' + name, import.meta.url)), join(scripts, name))
  }
  writeFileSync(join(tests, 'custom.test.mjs'), `
    console.log('diagnostics before JSON')
    console.log(JSON.stringify({ pass: 1, fail: 0, details: Array.from({ length: 50 }, () => ({ ok: true })) }, null, 2))
    console.error('stderr diagnostics after JSON')
  `)
  writeFileSync(join(tests, 'crash.test.mjs'), `
    console.log(JSON.stringify({ pass: 1, fail: 0 }))
    process.exitCode = 1
  `)
  writeFileSync(join(tests, 'node.test.mjs'), `
    import test from 'node:test'
    test('node:test success', () => {})
  `)
  const run = spawnSync(process.execPath, [
    join(scripts, 'run-suites.mjs'), '--json', '--report-dir', reports,
  ], { encoding: 'utf8', cwd: tests })
  assert.equal(run.status, 1, run.stderr)
  assert.deepEqual(JSON.parse(run.stdout), {
    suites: 3, passed: 2, failed: 1, passTotal: 3, failing: ['crash.test.mjs'],
  })
  const report = JSON.parse(readFileSync(join(reports, 'release-suites.json'), 'utf8'))
  assert.equal(report.failed[0].unparsable, false)
  assert.equal(existsSync(join(root, 'eval', 'release-suites.json')), false)
})
