import { readFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

function skillBody(skill) {
  const header = /^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(skill)
  const body = header && skill.slice(header[0].length).trim()
  if (!body) throw new Error('Expected a skill with frontmatter and a body.')
  return body
}

export function taskContext(rules, specializer, advisor) {
  if (!rules.trim()) throw new Error('Expected ZCode task rules.')
  return [
    rules.trim(),
    '## 基础技能 · 全程使用',
    skillBody(specializer),
    '## 顾问技能 · 按需使用',
    skillBody(advisor),
  ].join('\n\n').replace(/\r\n/g, '\n')
}

export function sessionOutput(additionalContext) {
  return { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext } }
}

export function loadTaskContext() {
  const rules = readFileSync(new URL('./task-rules.md', import.meta.url), 'utf8')
  const specializer = readFileSync(new URL('../skills/wish-specializer/SKILL.md', import.meta.url), 'utf8')
  const advisor = readFileSync(new URL('../skills/wish-advisor/SKILL.md', import.meta.url), 'utf8')
  return taskContext(rules, specializer, advisor)
}

function main() {
  process.stdout.write(JSON.stringify(sessionOutput(loadTaskContext())) + '\n')
}

if (process.argv[1]) {
  try {
    if (realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main()
  } catch {
    // Empty stdout lets the host continue if the local instructions are missing.
  }
}
