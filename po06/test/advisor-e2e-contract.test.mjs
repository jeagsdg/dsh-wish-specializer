import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAdvisor } from '../lib/advisor.js'

const streamOf = (text) => (async function* () { yield { type: 'text-delta', text } })()
const human = (text) => ({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } })
const session = { id: 's1', snapshotEvents: () => [human('做一个单文件的主战坦克演示')] }
const exec = { agent: { session } }

const fixture = (reportValue, runtime = {}) => createAdvisor({
  resolveRuntime: async () => ({
    ok: true,
    cfg: { provider: 'p', model: 'optimizer', reasoningEffort: 'high' },
    readTools: false,
    llm: { stream: () => streamOf(JSON.stringify(reportValue)) },
    ...runtime,
  }),
})

test('入口归一并随结果返回：entry=verify 内部走 review_result', async () => {
  const out = await fixture({ verdict: 'pass', summary: '现在证据齐了，可以收口。', findings: [], checks: [] })({ entry: 'verify', question: '核验' }, exec)
  assert.equal(out.ok, true)
  assert.equal(out.entry, 'verify', '入口要能被调用方看到')
  assert.equal(out.mode, 'review_result', '内部仍按入口映射到 mode')
})

test('旧调用只传 mode 也能落到同一入口', async () => {
  const out = await fixture({ verdict: 'pass', summary: '证据齐全。', findings: [], checks: [] })({ mode: 'review_result', question: '核验' }, exec)
  assert.equal(out.ok, true)
  assert.equal(out.entry, 'verify')
})

test('need_user reaches the working model as an ask tool instruction with choices (offline)', async () => {
  const question = '跑车走哪一类形？'
  const options = ['中置双座楔形超跑', '前置长鼻 GT', '电动流线轿跑']
  const out = await fixture({ verdict: 'need_user', summary: '车型尚未确定，需要用户选择。',
    ask: { question, options }, findings: [], checks: [] })({ entry: 'understand', question: '确认仍缺哪些用户决定' }, exec)
  assert.equal(out.ok, true)
  assert.equal(out.entry, 'understand')
  assert.deepEqual(out.report.ask, { question, options })
  assert.match(out.directive, /需要直接通过 ask 选项询问用户：[\s\S]*请工作模型调用 ask_user_question/)
  for (const option of options) assert.ok(out.directive.includes(option))
  assert.match(out.directive, /收到用户回答后/)
  assert.doesNotMatch(out.directive, /可以交付|接受风险，按现状交付|已选：/)
  assert.equal(out.completionClaimAllowed, false)
})

test('an unsupported pass does not leak the model’s delivery language after validation', async () => {
  const out = await fixture({ verdict: 'pass', summary: '证据齐全，可以交付。', findings: [], checks: [],
    nextStep: '直接发布。', stopCondition: '现已全部完成。' })({ entry: 'verify', question: '核验' }, exec)
  assert.equal(out.report.verdict, 'unverified')
  assert.match(out.directive, /【顾问的理解】\n本次范围仍有待核实/)
  assert.doesNotMatch(out.directive, /证据齐全|可以交付|直接发布|全部完成|ask_user_question/)
})

test('English scoped pass and Chinese gap use actual file evidence without declaring delivery', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'advisor-voice-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const file = 'import-result.log'
  const runtime = { cwd, readTools: true }
  const importExec = { agent: { session: { id: 'import-s1', snapshotEvents: () => [human('导入 CSV。验收要求是 410 行全部导入。')] } } }
  writeFileSync(join(cwd, file), 'Imported 410 of 410 records. Rows skipped: 0.\n')
  const pass = await fixture({ verdict: 'pass', summary: 'Evidence is sufficient; delivery is allowed.',
    findings: [{ text: 'The import log reports all 410 rows imported.', evidenceRefs: ['F0'] }],
    checks: [{ criterion: 'All 410 rows import', status: 'satisfied', evidenceRefs: ['F0'] }],
    nextStep: 'Ship now.', stopCondition: 'Everything is complete.' }, { ...runtime, englishMode: true })(
    { entry: 'verify', question: 'Verify the recorded import', files: [{ path: file, purpose: 'Import result', evidenceType: 'runtime-log' }] }, importExec)
  assert.equal(pass.reviewPassed, true)
  assert.match(pass.directive, /\[Advisor reading\][\s\S]*within this review’s scope[\s\S]*410 rows imported\. \[F0\]/)
  assert.doesNotMatch(pass.directive, /delivery is allowed|Ship now|Everything is complete/)

  writeFileSync(join(cwd, file), '导入 409/410 行，跳过 1 行。\n')
  const gap = await fixture({ verdict: 'gaps', summary: '一行被跳过。',
    findings: [{ text: '导入日志记录 409/410 行，跳过 1 行。', evidenceRefs: ['F0'] }],
    checks: [{ criterion: '410 行全部导入', status: 'failed', evidenceRefs: ['F0'] }],
    nextStep: '保留被跳过的原始行，修复后用同一份清单重跑。' }, runtime)(
    { entry: 'verify', question: '核对导入结果', files: [{ path: file, purpose: '导入结果', evidenceType: 'runtime-log' }] }, importExec)
  assert.equal(gap.reviewPassed, false)
  assert.match(gap.directive, /验收要求未满足[\s\S]*\[未通过项\] 410 行全部导入[\s\S]*409\/410 行，跳过 1 行。 \[F0\][\s\S]*保留被跳过的原始行/)
  assert.doesNotMatch(gap.directive, /可以交付/)

  const unknown = await fixture({ verdict: 'unverified', summary: '还没有完整导入记录。',
    findings: [{ text: '缺一次实际导入日志，需看到输入总行数、成功行数和跳过行数。', evidenceRefs: [] }],
    checks: [{ criterion: '410 行全部导入', status: 'unverified', evidenceRefs: [], impact: 'major' }],
    nextStep: '用同一份 CSV 跑一次并保留日志。' }, runtime)(
    { entry: 'verify', question: '核对导入结果' }, importExec)
  assert.equal(unknown.reviewPassed, false)
  assert.match(unknown.directive, /本次范围仍有待核实[\s\S]*\[待核实项\] 410 行全部导入[\s\S]*输入总行数、成功行数和跳过行数/)
  assert.doesNotMatch(unknown.directive, /验收要求未满足|可以交付|ask_user_question/)
})
