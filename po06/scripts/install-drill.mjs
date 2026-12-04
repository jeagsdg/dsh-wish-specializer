// 打包根包和 po06 包，分别从隔离目录验证宿主入口、便携导出与命令行。
// 用法：node po06/scripts/install-drill.mjs [--keep] [--report-dir <目录>]
import { execFileSync, execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { reportDirectory, runNode, testEnvironment, writeReport } from './release-support.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const repo = join(root, '..')
const keep = process.argv.includes('--keep')
const outDir = reportDirectory(root)
const report = { probe: 'po06-install-drill', phase: 'P8', at: new Date().toISOString(), steps: {}, packages: {}, ok: false }
const shaFile = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')

function walk(dir, base = dir) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(file, base))
    else out.push(relative(base, file).replace(/\\/g, '/'))
  }
  return out.sort()
}

function sourceSnapshot() {
  const files = [...walk(join(root, 'lib'), repo), 'package.json', 'README.md', 'po06/package.json', 'po06/README.md']
  return Object.fromEntries(files.map((file) => [file, shaFile(join(repo, file))]))
}

function contents(files, pkg, prefix) {
  const declared = pkg.files || []
  // npm 也会自动收录根目录的本地化 README 和许可证。
  const allowed = (file) => file === 'package.json' || /^(?:readme|licen[cs]e)(?:\.[^/]+)?$/i.test(file)
  const covered = (file, path) => file === path || file.startsWith(path.replace(/\/$/, '') + '/')
  const unexpected = files.filter((file) => !allowed(file) && !declared.some((path) => covered(file, path)))
  const missing = declared.filter((path) => !files.some((file) => covered(file, path)))
  const evalFiles = files.filter((file) => file.startsWith(prefix + 'eval/'))
  const holdout = (file) => /^eval\/HOLDOUT-v\d+\.md$/.test(file.slice(prefix.length))
  return {
    onlyDeclared: unexpected.length === 0, unexpected, missing, declared,
    libCount: files.filter((file) => file.startsWith(prefix + 'lib/') && file.endsWith('.js')).length,
    hasBundleLayer: files.includes(prefix + 'cordis.patch.yml'),
    hasTestDir: files.some((file) => file.startsWith(prefix + 'test/')),
    hasScriptsDir: files.some((file) => file.startsWith(prefix + 'scripts/')),
    hasDevScripts: files.some((file) => file.startsWith(prefix + 'scripts/') && !['scripts/install-zcode.mjs', 'scripts/check-install.mjs'].some(name => file === prefix + name)),
    hasNodeModules: files.some((file) => file.split('/').includes('node_modules')),
    hasEvalDir: evalFiles.length > 0,
    hasStrayEvalFiles: evalFiles.some((file) => !holdout(file)),
    hasHoldout: evalFiles.some(holdout),
    evalFiles,
  }
}

function imports(pkg, cwd, env) {
  const run = runNode(['--input-type=module', '--eval', `
    import assert from 'node:assert/strict'
    const name = process.argv[1]
    const host = await import(name)
    const portable = await import(name + '/portable')
    const advisor = await import(name + '/advisor')
    assert.equal(typeof host.apply, 'function')
    assert.equal(typeof portable.prepareWish, 'function')
    assert.equal(typeof portable.finalizeWish, 'function')
    assert.equal(typeof advisor.consultAdvisor, 'function')
    assert.equal(advisor.prepareAdvice({ entry: 'verify', wish: 'Check export' }).reason, 'no-checks')
    console.log(JSON.stringify({ exports: Object.keys(host).sort(), portableExports: Object.keys(portable).sort(), advisorExports: Object.keys(advisor).sort() }))
  `, pkg.name], cwd, env)
  if (run.status !== 0) return { ok: false, error: run.error?.message || run.stderr.trim() }
  return { ok: true, ...JSON.parse(run.stdout) }
}

function command(pkg, files, cwd, env) {
  const bin = pkg.bin?.['wish-specializer']?.replace(/^\.\//, '')
  if (!bin || !files.includes(bin)) return { ok: false, error: '缺 wish-specializer 命令行入口' }
  const run = runNode([join(cwd, bin), '--help'], cwd, env)
  return { ok: run.status === 0 && run.stdout.includes('wish-specializer'), bin, exit: run.status }
}

function drillPackage(cwd, stage, prefix, env) {
  const steps = {}
  let packageDir = null
  try {
    mkdirSync(join(stage, 'extracted'), { recursive: true })
    const npmEnv = {
      ...env, npm_config_pack_destination: stage, npm_config_cache: join(stage, '.npm-cache'),
      npm_config_offline: 'true', npm_config_audit: 'false', npm_config_fund: 'false',
      npm_config_update_notifier: 'false',
    }
    // 命令固定，目录通过环境变量传给 npm，空格和 shell 元字符无需转义。
    const [pack] = JSON.parse(execSync('npm pack --ignore-scripts --json', { cwd, env: npmEnv, encoding: 'utf8', timeout: 120000 }))
    const tgz = join(stage, pack.filename)
    steps.pack = { tgz: pack.filename, bytes: statSync(tgz).size, sha256: shaFile(tgz) }
    execFileSync('tar', ['-xzf', pack.filename, '-C', 'extracted'], { cwd: stage, stdio: 'pipe', timeout: 120000 })
    packageDir = join(stage, 'extracted', 'package')
    const files = walk(packageDir)
    const pkg = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'))
    steps.content = { count: files.length, files }
    const check = steps.contentCheck = contents(files, pkg, prefix)
    steps.standaloneImport = imports(pkg, packageDir, env)
    steps.command = command(pkg, files, packageDir, env)
    const ok = check.onlyDeclared && check.missing.length === 0 && check.libCount > 0
      && check.hasBundleLayer && check.hasHoldout && !check.hasStrayEvalFiles
      && !check.hasTestDir && !check.hasDevScripts && !check.hasNodeModules
      && steps.standaloneImport.ok && steps.command.ok
    return { ok, steps, packageDir }
  } catch (error) {
    return { ok: false, steps, packageDir, error: error.message }
  }
}

let drill
try {
  const env = testEnvironment(repo)
  drill = mkdtempSync(join(env.TEMP, 'po06-install-drill-'))
  const before = sourceSnapshot()
  report.packages.po06 = drillPackage(root, join(drill, 'po06'), '', env)
  report.packages.root = drillPackage(repo, join(drill, 'root'), 'po06/', env)
  const after = sourceSnapshot()
  const changed = Object.keys({ ...before, ...after }).filter((file) => before[file] !== after[file])
  report.steps = { ...report.packages.po06.steps, sourceUnchanged: { ok: changed.length === 0, changed } }
  report.packageDir = report.packages.po06.packageDir
  report.ok = report.packages.po06.ok && report.packages.root.ok && report.steps.sourceUnchanged.ok
  const failed = Object.entries(report.packages).filter(([, result]) => !result.ok)
    .map(([name, result]) => name + (result.error ? ' (' + result.error + ')' : ''))
  report.verdict = report.ok
    ? 'PASS: 根包和 po06 包的宿主入口、便携导出与命令行均可在隔离目录加载'
    : 'FAIL: 打包检查失败，见报告' + (failed.length ? '（' + failed.join(', ') + '）' : '')
} catch (error) {
  report.verdict = 'ERROR: ' + error.message
  report.error = error.stack
} finally {
  if (drill && !keep) {
    try { rmSync(drill, { recursive: true, force: true, maxRetries: 3 }) }
    catch (error) { report.cleanupError = error.message }
  }
}

const written = writeReport(outDir, 'install-drill.json', report)
console.log(JSON.stringify({
  ok: report.ok, verdict: report.verdict, pack: report.steps.pack,
  rootPack: report.packages.root?.steps.pack,
  contentCheck: report.steps.contentCheck, standaloneImport: report.steps.standaloneImport,
  sourceUnchanged: report.steps.sourceUnchanged, kept: keep, packageDir: keep ? report.packageDir : null, written,
}, null, 2))
process.exitCode = report.ok ? 0 : 1
