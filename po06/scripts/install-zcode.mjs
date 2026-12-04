#!/usr/bin/env node
// Install the skills, commands and an optional user-level SessionStart hook.
import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { join, dirname, isAbsolute, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { readFile, mkdir, mkdtemp, rename, rm, writeFile, unlink } from 'node:fs/promises'
import { loadTaskContext, sessionOutput } from '../zcode/session-start.mjs'

const source = fileURLToPath(new URL('../', import.meta.url))
const components = [
  ['skills/wish-specializer/SKILL.md', 'skills/wish-specializer/SKILL.md'],
  ['skills/wish-advisor/SKILL.md', 'skills/wish-advisor/SKILL.md'],
  ['zcode/commands/wish.md', 'commands/wish.md'],
  ['zcode/commands/advisor.md', 'commands/advisor.md'],
  ['zcode/task-rules.md', 'wish-specializer/task-rules.md'],
  ['zcode/session-start.mjs', 'wish-specializer/session-start.mjs'],
]

async function previousBytes(path) {
  try { return await readFile(path) } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

const begin = '<!-- wish-specializer:begin -->'
const end = '<!-- wish-specializer:end -->'

function taskInstructions(previous, rules, enabled) {
  if (!enabled && !previous?.includes(begin) && !previous?.includes(end)) return previous
  const original = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(previous ?? new Uint8Array())
  if (original.includes('\0')) throw new Error('Expected UTF-8 text in AGENTS.md.')
  const bom = original.startsWith('\uFEFF') ? '\uFEFF' : ''
  const body = original.slice(bom.length)
  const newline = body.includes('\r\n') ? '\r\n' : '\n'
  const block = begin + newline + rules.trim().replace(/\r?\n/g, newline) + newline + end
  const start = body.indexOf(begin)
  const finish = body.indexOf(end)
  if (start === -1 && finish === -1) {
    return enabled ? Buffer.from(bom + block + newline + newline + body) : previous
  }
  if (start < 0 || finish < start || body.lastIndexOf(begin) !== start || body.lastIndexOf(end) !== finish) {
    throw new Error('Ambiguous wish-specializer markers in AGENTS.md. Resolve the duplicate or incomplete section first.')
  }
  const prefix = body.slice(0, start)
  let suffix = body.slice(finish + end.length)
  if ((prefix && !prefix.endsWith('\n')) || (suffix && !/^\r?\n/.test(suffix))) {
    throw new Error('Expected wish-specializer markers on their own lines in AGENTS.md.')
  }
  if (!enabled) suffix = suffix.replace(prefix ? /^\r?\n/ : /^(?:\r?\n){1,2}/, '')
  return Buffer.from(bom + prefix + (enabled ? block : '') + suffix)
}

const configName = 'cli/config.json'
const hookName = 'wish-specializer/session-start.mjs'
const statusMessage = 'Load Wish Specializer context'
const timeoutMs = 5000
const object = (value) => value && typeof value === 'object' && !Array.isArray(value)

function configuration(previous) {
  if (!previous) return {}
  try {
    const config = JSON.parse(previous.toString('utf8').replace(/^\uFEFF/, ''))
    if (object(config)) return config
  } catch { /* do not include personal configuration values in diagnostics */ }
  throw new Error('Expected a JSON object in ZCode cli/config.json.')
}

function autoSetup(config, agents, requested, hookPath, context) {
  const hooks = config.hooks ?? {}
  const events = hooks.events ?? {}
  const entries = events.SessionStart ?? []
  if (!object(hooks) || !object(events) || !Array.isArray(entries)) {
    throw new Error('Expected a ZCode hooks configuration with a SessionStart array.')
  }
  const owned = (entry) => entry?.type === 'process' && typeof entry.args?.[0] === 'string'
    && isAbsolute(entry.args[0]) && relative(hookPath, entry.args[0]) === ''
  const registered = entries.some((group) => Array.isArray(group?.hooks)
    && group.hooks.some((item) => owned(item) && item.enabled !== false))
  const observed = registered && hooks.enabled !== false ? 'session-start'
    : agents?.includes(begin) && agents.includes(end)
      ? (agents.includes('# Wish Specializer') ? 'agents-inline' : 'legacy-agents')
      : 'off'
  const tooLarge = typeof hooks.maxOutputBytes === 'number'
    && Buffer.byteLength(JSON.stringify(sessionOutput(context)) + '\n') > hooks.maxOutputBytes
  const reason = hooks.enabled === false ? 'hooks-disabled' : tooLarge ? 'hook-output-limit' : null
  const route = !requested ? 'off' : reason ? 'agents-inline' : 'session-start'

  const cleaned = entries.flatMap((group) => {
    if (!Array.isArray(group?.hooks) || !group.hooks.some(owned)) return [group]
    const remaining = group.hooks.filter((entry) => !owned(entry))
    return remaining.length ? [{ ...group, hooks: remaining }] : []
  })
  if (route === 'session-start') {
    cleaned.push({ hooks: [{
      type: 'process', command: process.execPath, args: [hookPath], enabled: true, timeoutMs, statusMessage,
    }] })
  }
  if (JSON.stringify(cleaned) === JSON.stringify(entries) && (route !== 'session-start' || hooks.enabled === true)) {
    return { config, route, observed, reason }
  }
  const active = route === 'session-start' ? { enabled: true } : {}
  const next = { ...config, hooks: { ...hooks, ...active, events: { ...events, SessionStart: cleaned } } }
  return { config: next, route, observed, reason }
}

function diagnostic(hookPath, context) {
  const result = spawnSync(process.execPath, [hookPath], { encoding: 'utf8', input: '', timeout: timeoutMs, maxBuffer: 32768 })
  if (result.status !== 0) return false
  try {
    const output = JSON.parse(result.stdout)
    return output?.hookSpecificOutput?.hookEventName === 'SessionStart'
      && output.hookSpecificOutput.additionalContext === context
  } catch { return false }
}

async function main() {
  const { values } = parseArgs({ options: {
    dest: { type: 'string' }, auto: { type: 'string', default: 'on' }, check: { type: 'boolean' }, help: { type: 'boolean' },
  } })
  if (values.help) return console.log('node scripts/install-zcode.mjs [--dest ZCODE_DIRECTORY] [--auto on|off] [--check]')
  if (!['on', 'off'].includes(values.auto)) throw new Error('--auto accepts on or off.')
  const dest = resolve(values.dest ?? join(homedir(), '.zcode'))
  const changes = []
  for (const [from, name] of components) {
    const data = await readFile(join(source, from))
    const path = join(dest, name)
    const previous = await previousBytes(path)
    if (!previous?.equals(data)) changes.push({ name, path, data, previous })
  }
  const name = 'AGENTS.md'
  const path = join(dest, name)
  const previous = await previousBytes(path)
  const context = loadTaskContext()
  const configPath = join(dest, configName)
  const configPrevious = await previousBytes(configPath)
  const config = configuration(configPrevious)
  const hookPath = join(dest, hookName)
  const setup = autoSetup(config, previous, values.auto === 'on', hookPath, context)
  const data = taskInstructions(previous, context, setup.route === 'agents-inline')
  if (data !== null && !previous?.equals(data)) changes.push({ name, path, data, previous })
  if (setup.config !== config) changes.push({
    name: configName, path: configPath, data: Buffer.from(JSON.stringify(setup.config, null, 2) + '\n'),
    previous: configPrevious, sensitive: true,
  })
  const routeInfo = {
    activeRoute: setup.route,
    ...(setup.route === 'session-start' && { hookPath }),
    ...(setup.route === 'agents-inline' && { reason: setup.reason }),
  }
  if (values.check || !changes.length) {
    const differences = changes.map(c => c.name)
    const sessionStart = values.check && !differences.length && setup.route === 'session-start'
      ? (diagnostic(hookPath, context) ? 'ok' : 'failed')
      : undefined
    if (sessionStart === 'failed') differences.push('SessionStart execution')
    const current = differences.length === 0
    console.log(JSON.stringify({
      current, differences, ...routeInfo,
      ...(changes.length > 0 && { activeRoute: setup.observed, expectedRoute: setup.route }),
      ...(sessionStart && { sessionStart }),
    }))
    if (!current) process.exitCode = 1
    return
  }
  await mkdir(dest, { recursive: true })
  const staging = await mkdtemp(join(dest, '.wish-stage-'))
  const applied = []
  let backup
  try {
    if (changes.some(c => c.previous !== null && !c.sensitive)) {
      const parent = join(dest, 'backup')
      await mkdir(parent, { recursive: true })
      backup = await mkdtemp(join(parent, 'wish-'))
    }
    for (const item of changes) {
      if (item.previous !== null && !item.sensitive) {
        const copy = join(backup, item.name)
        await mkdir(dirname(copy), { recursive: true })
        await writeFile(copy, item.previous)
      }
      const temp = join(staging, item.name)
      await mkdir(dirname(temp), { recursive: true })
      await writeFile(temp, item.data, item.sensitive ? { mode: 0o600 } : undefined)
    }
    for (const item of changes) {
      await mkdir(dirname(item.path), { recursive: true })
      const latest = await previousBytes(item.path)
      if ((latest === null) !== (item.previous === null) || (latest && !latest.equals(item.previous))) {
        throw new Error('File changed during install: ' + item.name)
      }
      await rename(join(staging, item.name), item.path)
      applied.push(item)
    }
    console.log(JSON.stringify({ installed: applied.map(c => c.name), backup: backup ?? null, ...routeInfo }))
  } catch (error) {
    for (const item of applied.reverse()) {
      if (!(await previousBytes(item.path))?.equals(item.data)) continue
      if (item.previous === null) await unlink(item.path)
      else {
        const rollback = join(staging, item.name)
        await writeFile(rollback, item.previous, item.sensitive ? { mode: 0o600 } : undefined)
        await rename(rollback, item.path)
      }
    }
    throw error
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 2 })
