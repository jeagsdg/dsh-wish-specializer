// 全量套件运行器，与 CI 和发版门使用相同入口。
// 用法：node po06/scripts/run-suites.mjs [--json] [--report-dir <目录>]
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { reportDirectory, runSuite, suiteFiles, testEnvironment, writeReport } from './release-support.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const repo = join(root, '..')
const testDir = join(root, 'test')
const outDir = reportDirectory(root)
const asJson = process.argv.includes('--json')
const files = suiteFiles(testDir)
if (files.length === 0) {
  console.error('未找到测试套件')
  process.exit(2)
}

let env
try {
  env = testEnvironment(repo)
} catch (error) {
  console.error(error.message)
  process.exit(2)
}
if (!asJson) console.log('临时目录：' + env.TEMP)

const results = []
const failed = []
for (const file of files) {
  const { run, summary } = runSuite(join(testDir, file), repo, env)
  const pass = summary?.pass ?? null
  const fail = summary?.fail ?? null
  const ok = run.status === 0 && fail === 0
  const entry = { file, pass, fail, exit: run.status, ok }
  results.push(entry)
  if (!ok) {
    const out = [run.stdout, run.stderr, run.error?.message].filter(Boolean).join('\n')
    const tail = out.split(/\r?\n/).filter(Boolean).slice(-12)
    failed.push({ ...entry, unparsable: summary === null, tail })
    if (!asJson) {
      console.log('FAIL ' + file + '  (pass=' + pass + ' fail=' + fail + ' exit=' + run.status + ')')
      for (const line of tail.slice(-8)) console.log('    ' + line)
    }
  }
}

const summary = {
  suites: files.length,
  passed: results.filter((entry) => entry.ok).length,
  failed: failed.length,
  passTotal: results.reduce((sum, entry) => sum + (entry.pass || 0), 0),
  failing: failed.map((entry) => entry.file),
}
writeReport(outDir, 'release-suites.json', { at: new Date().toISOString(), summary, results, failed })
if (asJson) console.log(JSON.stringify(summary, null, 2))
else {
  console.log('SUITES ' + summary.suites + ' · passed ' + summary.passed + ' · failed ' + summary.failed + ' · assertions ' + summary.passTotal)
  if (failed.length) {
    console.log('::error title=PO06 suites failed::' + summary.failing.join(', '))
    for (const failure of failed.slice(0, 6)) {
      const key = failure.tail.filter((line) => /^\s*(not ok|AssertionError|Error:)/.test(line))
      const picked = (key.length ? key : failure.tail.slice(-4)).join(' | ')
      console.log('::error title=' + failure.file + '::' + picked.slice(0, 900))
    }
  }
}
process.exitCode = failed.length === 0 ? 0 : 1
