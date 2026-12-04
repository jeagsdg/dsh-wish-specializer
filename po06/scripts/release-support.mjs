import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

export function reportDirectory(root) {
  const index = process.argv.indexOf('--report-dir')
  if (index === -1) return join(root, 'eval')
  const value = process.argv[index + 1]
  if (!value || value.startsWith('--')) throw new Error('--report-dir 需要目录路径')
  return resolve(value)
}

export function writeReport(dir, name, report) {
  mkdirSync(dir, { recursive: true })
  const path = join(dir, name)
  writeFileSync(path, JSON.stringify(report, null, 2) + '\n', 'utf8')
  return path
}

export function testEnvironment(repo) {
  const fallback = join(repo, '.po06-tmp')
  const candidates = [process.env.TMPDIR, process.env.TEMP, process.env.TMP, tmpdir(), fallback]
  for (const candidate of new Set(candidates)) {
    if (!candidate) continue
    const dir = resolve(candidate)
    try {
      if (candidate === fallback) mkdirSync(dir, { recursive: true })
      const probe = mkdtempSync(join(dir, 'po06-probe-'))
      rmSync(probe, { recursive: true, force: true })
      const env = { ...process.env, TMPDIR: dir, TEMP: dir, TMP: dir }
      // node --test 的子进程用内部二进制协议，独立运行的套件仍要输出文本。
      delete env.NODE_TEST_CONTEXT
      return env
    } catch { /* 下一个候选目录 */ }
  }
  throw new Error('找不到可写的临时目录：请设置 TMPDIR、TEMP 或 TMP 后重试')
}

export function suiteFiles(testDir) {
  return readdirSync(testDir).filter((file) => file.endsWith('.test.mjs')).sort()
}

export function runNode(args, cwd, env, timeout = 900000) {
  return spawnSync(process.execPath, args, {
    cwd, env, encoding: 'utf8', maxBuffer: 4e7, timeout,
  })
}

// 自研 runner 最后会输出一段 JSON，前面可以有诊断信息。
export function lastJsonObject(stdout) {
  const text = String(stdout || '').trimEnd()
  for (const match of [...text.matchAll(/^\{/gm)].reverse()) {
    try {
      const value = JSON.parse(text.slice(match.index))
      if (value && typeof value === 'object' && !Array.isArray(value)) return value
    } catch { /* 这一行不是最终 JSON 对象的起点 */ }
  }
  return null
}

export function runSuite(path, cwd, env) {
  // 与 node <file> 一样在当前进程格式的单套件入口运行，固定 TAP 避免自动选择 reporter。
  const run = runNode(['--test-reporter=tap', path], cwd, env)
  const stdout = String(run.stdout || '')
  const custom = lastJsonObject(stdout)
  let summary = null
  if (Number.isInteger(custom?.pass) && Number.isInteger(custom?.fail)) {
    summary = {
      pass: custom.pass, fail: custom.fail, skipped: custom.skipped || 0,
      failures: Array.isArray(custom.failures) ? custom.failures : [], runner: 'custom',
    }
  } else if (/^TAP version \d+/m.test(stdout)) {
    const count = (name) => stdout.match(new RegExp('^# ' + name + ' (\\d+)[ \\t\\r]*$', 'm'))?.[1]
    const pass = count('pass')
    const fail = count('fail')
    if (pass !== undefined && fail !== undefined) {
      summary = { pass: Number(pass), fail: Number(fail), skipped: Number(count('skipped') || 0), runner: 'node:test' }
    }
  }
  return { run, summary }
}
