import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const installer = fileURLToPath(new URL('../scripts/install-zcode.mjs', import.meta.url))
const begin = '<!-- wish-specializer:begin -->'
const end = '<!-- wish-specializer:end -->'
const input = JSON.stringify({ hook_event_name: 'SessionStart', prompt: 'UNUSED_TASK_MARKER', transcript_path: 'UNUSED_LOG_MARKER' })

function fixture(t) {
  const dest = mkdtempSync(join(tmpdir(), 'wish zcode-'))
  t.after(() => rmSync(dest, { recursive: true, force: true }))
  const config = join(dest, 'cli', 'config.json')
  mkdirSync(dirname(config))
  return {
    dest, config, agents: join(dest, 'AGENTS.md'),
    hookPath: join(dest, 'wish-specializer', 'session-start.mjs'),
    run: (...args) => spawnSync(process.execPath, [installer, '--dest', dest, ...args], { encoding: 'utf8', timeout: 10000 }),
    readConfig: () => JSON.parse(readFileSync(config, 'utf8')),
  }
}

function success(run) {
  assert.equal(run.status, 0, run.stderr)
  return JSON.parse(run.stdout)
}

function skillBody(dir, name) {
  const lines = readFileSync(join(dir, 'skills', name, 'SKILL.md'), 'utf8').split(/\r?\n/)
  assert.equal(lines[0], '---')
  const endOfFrontmatter = lines.indexOf('---', 1)
  assert.ok(endOfFrontmatter > 0)
  return lines.slice(endOfFrontmatter + 1).join('\n').trim()
}

function sessionContext(command, args) {
  const invoked = spawnSync(command, args, { cwd: tmpdir(), input, encoding: 'utf8' })
  assert.equal(invoked.stderr, '')
  assert.doesNotMatch(invoked.stdout, /UNUSED_TASK_MARKER|UNUSED_LOG_MARKER/)
  const output = success(invoked)
  assert.deepEqual(Object.keys(output), ['hookSpecificOutput'])
  const payload = output.hookSpecificOutput
  assert.deepEqual(Object.keys(payload), ['hookEventName', 'additionalContext'])
  assert.equal(payload.hookEventName, 'SessionStart')
  return payload.additionalContext
}

test('SessionStart sends both installed skill bodies once and preserves unrelated config and AGENTS bytes', (t) => {
  const f = fixture(t)
  const personal = '\ufeff# Preferred setup\r\n\r\nKeep trailing space.  '
  const migrated = '\ufeff' + begin + '\r\nOld auto route\r\n' + end + '\r\n\r\n' + personal.slice(1)
  writeFileSync(f.agents, migrated)
  const other = { type: 'process', command: process.execPath, args: [join(f.dest, 'other', 'session-start.mjs')], enabled: false }
  const preToolUse = [{ matcher: 'Read', hooks: [other] }]
  const oldConfig = { display: { theme: 'custom' }, hooks: {
    enabled: true, timeoutMs: 1234, events: {
      SessionStart: [{ matcher: 'startup', hooks: [other, { ...other, args: [f.hookPath] }] }],
      PreToolUse: preToolUse,
    },
  } }
  writeFileSync(f.config, JSON.stringify(oldConfig))
  const installed = success(f.run())
  assert.equal(installed.activeRoute, 'session-start')
  assert.equal(installed.hookPath, f.hookPath)
  assert.equal(readFileSync(f.agents, 'utf8'), personal)
  assert.equal(readFileSync(join(installed.backup, 'AGENTS.md'), 'utf8'), migrated)
  assert.equal(existsSync(join(installed.backup, 'cli', 'config.json')), false)
  const config = f.readConfig()
  assert.deepEqual(config.display, oldConfig.display)
  assert.equal(config.hooks.timeoutMs, 1234)
  assert.deepEqual(config.hooks.events.PreToolUse, preToolUse)
  assert.deepEqual(config.hooks.events.SessionStart[0], { matcher: 'startup', hooks: [other] })
  assert.equal(config.hooks.events.SessionStart.length, 2)
  const [hook] = config.hooks.events.SessionStart[1].hooks
  assert.deepEqual(hook, {
    type: 'process', command: process.execPath, args: [f.hookPath], enabled: true,
    timeoutMs: 5000, statusMessage: 'Load Wish Specializer context',
  })
  const context = sessionContext(hook.command, hook.args)
  const specializer = skillBody(f.dest, 'wish-specializer')
  const advisor = skillBody(f.dest, 'wish-advisor')
  assert.equal(context.split(specializer).length, 2)
  assert.equal(context.split(advisor).length, 2)
  assert.ok(context.endsWith([
    '## 基础技能 · 全程使用', specializer, '## 顾问技能 · 按需使用', advisor,
  ].join('\n\n')))
  assert.match(context, /无需再次读取技能文件/)
  assert.doesNotMatch(context, /name: wish-(specializer|advisor)/)
  const stableConfig = readFileSync(f.config)
  const checked = f.run('--check')
  assert.equal(success(checked).sessionStart, 'ok')
  assert.equal(checked.stderr, '')
  assert.doesNotMatch(checked.stdout, /additionalContext|# Wish Specializer|# Wish Advisor/)
  assert.equal(success(f.run()).current, true)
  assert.deepEqual(readFileSync(f.config), stableConfig)
  unlinkSync(join(f.dest, 'skills', 'wish-advisor', 'SKILL.md'))
  const missing = spawnSync(hook.command, hook.args, { input, encoding: 'utf8' })
  assert.equal(missing.status, 0)
  assert.equal(missing.stdout, '')
  assert.equal(missing.stderr, '')
  assert.equal(success(f.run('--auto', 'off')).activeRoute, 'off')
  assert.deepEqual(f.readConfig().hooks.events.SessionStart, [{ matcher: 'startup', hooks: [other] }])
  assert.deepEqual(f.readConfig().hooks.events.PreToolUse, preToolUse)
  assert.equal(success(f.run('--auto', 'off', '--check')).current, true)
})

test('global hook opt-out preserves configuration and inlines the same context in AGENTS', (t) => {
  const f = fixture(t)
  const personal = '# Preferred setup\r\n\r\nKeep trailing space.  '
  writeFileSync(f.agents, personal)
  const config = '{ "hooks": { "enabled": false, "events": { "Stop": [] } } }\r\n'
  writeFileSync(f.config, config)
  const installed = success(f.run())
  assert.equal(installed.activeRoute, 'agents-inline')
  assert.equal(installed.reason, 'hooks-disabled')
  assert.equal(readFileSync(f.config, 'utf8'), config)
  const agents = readFileSync(f.agents, 'utf8')
  assert.ok(agents.startsWith(begin + '\r\n'))
  assert.ok(agents.endsWith(end + '\r\n\r\n' + personal))
  const inlineContext = agents
    .slice(begin.length + '\r\n'.length, agents.indexOf('\r\n' + end))
    .replace(/\r\n/g, '\n')
  assert.equal(inlineContext, sessionContext(process.execPath, [f.hookPath]))
  assert.equal(success(f.run('--check')).activeRoute, 'agents-inline')
  assert.equal(success(f.run('--auto', 'off')).activeRoute, 'off')
  assert.equal(readFileSync(f.config, 'utf8'), config)
  assert.equal(readFileSync(f.agents, 'utf8'), personal)
})
