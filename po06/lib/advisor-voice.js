// Compact working-model reminder. The full report remains available in the tool result.
import { ASK_TOOL_NAME, renderAskInstruction } from './ask-instruction.js'

export const ADVISOR_TOKEN_LIMIT = 512

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/g

/** 粗估 token（中文 ≈0.9/字，拉丁词 ≈1.3/词）。只用来守上限，不参与任何业务判断。 */
export function estimateTokens(text) {
  const s = String(text == null ? '' : text)
  const cjk = (s.match(CJK) || []).length
  const rest = s.replace(CJK, ' ')
  const words = rest.split(/\s+/).filter(Boolean).length
  return Math.ceil(cjk * 0.9 + words * 1.3)
}

/** Keep advice at the level of decisions rather than implementation snippets. */
export function deBuild(text) {
  return String(text == null ? '' : text)
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`(ask_user_question)`/g, '$1') // The ask tool is an action handoff, not build code.
    .replace(/`[^`]*`/g, ' ')   // 行内代码＝技术标识符：连内容一起丢，别让 "别用 XxxMaterial" 这种句子漏进来
    .replace(/\b[a-z][a-zA-Z0-9]*[A-Z][a-zA-Z0-9]*\b/g, ' ')   // camelCase
    .replace(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g, word => word === ASK_TOOL_NAME ? word : ' ')        // snake_case
    // ⚠ 不要再"中文里删所有英文词"：真机把 "verdict = pass" 挖成 "= /"，残句比术语更糟。
    .replace(/^\s*(?:必须修|必须执行|必须|务必)[:：]?\s*/, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function clip(text, length) {
  if (text.length <= length) return text
  const excerpt = text.slice(0, length - 1)
  const sentenceEnd = Math.max(...['。', '！', '？', '. ', '! ', '? '].map(mark => excerpt.lastIndexOf(mark)))
  return sentenceEnd >= length / 2 ? excerpt.slice(0, sentenceEnd + 1) : excerpt.trimEnd() + '…'
}

function withinBudget(text, budget) {
  let end = text.length
  while (estimateTokens(clip(text, end)) > budget) end -= 8
  return clip(text, end)
}

function observedText(value) {
  return typeof value === 'string' ? value.replace(/```[\s\S]*?```/g, ' ').replace(/\s+/g, ' ').trim() : ''
}

function observation(value, evidenceRefs) {
  const body = clip(observedText(value), 104)
  if (!body) return ''
  const refs = (Array.isArray(evidenceRefs) ? evidenceRefs : []).map(observedText).filter(Boolean)
  return body + (refs.length ? ` [${clip(refs.slice(0, 2).join(', '), 58)}]` : '')
}

function adviceText(value, clean = deBuild) {
  const body = clean(value)
  return body === '(not provided)' ? '' : body
}

export function advisorReviewReading(report, { english, reviewPassed, reviewScope, completionClaimAllowed } = {}) {
  const checks = Array.isArray(report.checks) ? report.checks.filter(Boolean) : []
  if (checks.some(check => check.status === 'failed' && check.evidenceRefs?.length)) {
    return english ? 'Evidence shows a gap in a stated check.' : '已有证据表明一项或多项验收要求未满足。'
  }
  const confirmed = reviewPassed !== false && report.verdict === 'pass' && !report.__noGate && !report.degraded
    && checks.length > 0 && checks.every(check => check.status === 'satisfied' && check.evidenceRefs?.length)
  if (!confirmed) return english ? 'Verification remains open for this scope.' : '本次范围仍有待核实的验收项或证据。'
  if (reviewScope === 'delivery' && completionClaimAllowed === true) {
    return english ? 'Current evidence supports the stated delivery checklist.' : '当前证据支持本次声明的交付清单。'
  }
  return english ? 'Evidence supports the checks within this review’s scope.' : '证据支持本次复核范围内的验收项。'
}

function askBlock(report, english) {
  if (report.verdict !== 'need_user' || report.__noGate || report.degraded) return ''
  const question = observedText(report.ask?.question)
  return renderAskInstruction([{ question, options: report.ask?.options }], { english })
}

/** Render a bounded reminder, using the final verification state for its status. */
export function renderAdvisorVoice(report, options = {}) {
  if (!report || typeof report !== 'object' || !Object.keys(report).length) return ''
  const { english = false, mode } = options
  const checks = Array.isArray(report.checks) ? report.checks.filter(Boolean) : []
  const verify = mode === 'review_result' || (!mode && (report.verdict === 'pass' || checks.length > 0))
  const understanding = verify ? advisorReviewReading(report, options) : withinBudget(clip(adviceText(report.summary || report.understanding), 160), 115)

  const keyCheck = verify ? checks.find(check => check.status === 'failed')
    || checks.find(check => check.status === 'unverified' && (check.impact === 'major' || check.severity === 'major'))
    || checks.find(check => check.status === 'unverified') || checks[0] : null
  const findings = Array.isArray(report.findings) ? report.findings : []
  const premise = !verify && Array.isArray(report.assumptions) ? observedText(report.assumptions[0]) : ''
  const criterion = observedText(keyCheck?.criterion)
  const keyStatus = keyCheck?.status === 'failed' && keyCheck.evidenceRefs?.length ? (english ? 'Failed check' : '未通过项')
    : keyCheck?.status === 'unverified' ? (english ? 'Unverified check' : '待核实项') : (english ? 'Check' : '检查项')
  const observations = [
    criterion ? observation(`[${keyStatus}] ${criterion}`, keyCheck.evidenceRefs) : '',
    ...findings.filter(finding => finding?.evidenceRefs?.length).map(finding => observation(finding.text, finding.evidenceRefs)),
    ...findings.filter(finding => finding && !finding.evidenceRefs?.length).map(finding => observation(finding.text)),
    premise ? (english ? 'Assumption to check\n' : '待核前提\n') + clip(premise, 100) : '',
  ].filter(Boolean)

  const contribution = typeof report.contribution === 'string' ? report.contribution.replace(/```[\s\S]*?```/g, '\n') : ''
  const directions = contribution.split(/\n+/).map(item => adviceText(item.replace(/^\s*(?:\d+[.、)]|[-*•])\s*/, '')))
  // A model may have proposed a next step before evidence, version or coverage checks ran.
  const needsRepair = verify && report.verdict === 'gaps' && keyCheck?.status === 'failed'
  const next = !verify || needsRepair ? adviceText(report.nextStep || keyCheck?.action, observedText) : ''
  const stop = !verify ? adviceText(report.stopCondition, observedText) : ''
  let steps = [directions[0], next, ...directions.slice(1)]
  if (mode === 'diagnose_failure') steps = [next, ...directions]
  if (verify) steps = [next]
  const candidates = [...new Set(steps.filter(item => item && item !== understanding))]

  const reading = [understanding, withinBudget(observations.shift() || '', 110)].filter(Boolean)
  const advice = candidates.slice(0, 1).map(item => withinBudget(clip(item, 132), 120))
  const stopLine = stop && stop !== next ? (english ? 'Stopping condition\n' : '停止条件\n') + withinBudget(clip(stop, 82), 70) : ''
  let ask = askBlock(report, english)
  const build = () => [
    reading.length ? [(english ? '[Advisor reading]' : '【顾问的理解】'), ...reading].join('\n') : '',
    advice.length || stopLine ? [(english ? '[Concrete advice]' : '【具体建议】'),
      ...advice.map((item, i) => `${i + 1}. ${item}`), stopLine].filter(Boolean).join('\n') : '',
    ask,
  ].filter(Boolean).join('\n\n')

  if (ask && estimateTokens(build()) > ADVISOR_TOKEN_LIMIT) {
    ask = english
      ? 'Call ask_user_question with the question and options in report.ask, then wait for the answer.'
      : '调用 ask_user_question，使用 report.ask 中的原问题和选项，等待用户回答。'
  }
  // Keep the key observation and action first. Add supporting points only while they fit.
  for (const [target, items] of [[reading, observations.slice(0, 2)], [advice, candidates.slice(1, 3)]]) {
    for (const text of items) {
      if (target.includes(text)) continue
      target.push(text)
      if (estimateTokens(build()) > ADVISOR_TOKEN_LIMIT) target.pop()
    }
  }
  return build()
}
