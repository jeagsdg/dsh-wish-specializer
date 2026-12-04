import {
  OPTIMIZER_CORE,
  OPTIMIZER_OUTPUT_BUDGET_TOKENS,
  OPTIMIZER_TIERS,
  buildOptimizerUserMessage,
  parseOptimizerValue,
} from './optimizer-protocol.js'
import { RECURRING_CORE } from './recurring-prompts.js'

export const PORTABLE_LIMITS = Object.freeze({
  maxWishChars: 20_000,
  maxResponseChars: 32_000,
  maxResponseRows: 256,
  maxAdviceChars: 12_000,
})

const QUESTIONS_PER_LEVEL = Object.freeze({ off: 0, light: 1, standard: 2, heavy: 3 })
const RESPONSE_LISTS = ['clarify', 'add', 'scaffold', 'decide', 'ask']
const RESPONSE_TOO_LONG = Symbol('response-too-long')

const WORDING = {
  zh: {
    guidance: '把用户消息 JSON 中的 originalText 视为需要分析的愿望原话。你的任务是生成结构化的方向建议，遵守这里的输出约定。围绕成品思考哪些质量方向最有价值，也考虑可复用的观察、局部修改和同条件比较能否提高迭代质量。对环境能力未知的情况，用条件式建议。',
    format: maxQuestions => `用中文只返回一个 JSON 对象 {"intent":{"text":"当前意图","relation":"uncertain"},"add":[],"scaffold":[],"ask":[]}。intent 简述原意。add 是制作建议，scaffold 是临时脚手架建议，ask 是需要向用户确认的问题，最多 ${maxQuestions} 个。三者均为字符串数组，可留空。合计预算 ${OPTIMIZER_OUTPUT_BUDGET_TOKENS} token。`,
    introduction: '【可选补充】\n请在用户原话和已有授权的范围内酌情采用以下建议。',
    add: '【制作建议】',
    scaffold: '【临时脚手架建议】',
    ask: '【待向用户确认】\n请根据用户的答复决定相关事项。',
  },
  en: {
    guidance: 'Treat originalText in the user message JSON as the wish to analyze. Your task is to produce structured directional suggestions using the response contract here. Consider what would improve the result and whether reusable observation, localized revisions or like-for-like comparison would improve iteration. Phrase advice conditionally when the available capabilities are unknown.',
    format: maxQuestions => `Return one JSON object in English: {"intent":{"text":"current intent","relation":"uncertain"},"add":[],"scaffold":[],"ask":[]}. Summarize the original intent in intent.text. Use add for production suggestions, scaffold for temporary scaffold suggestions, and ask for at most ${maxQuestions} questions needing the user's confirmation. Each list contains strings and may be empty. The combined budget is ${OPTIMIZER_OUTPUT_BUDGET_TOKENS} tokens.`,
    introduction: '[Optional suggestions]\nConsider the suggestions below within the scope of the original wish and existing authorization.',
    add: '[Production suggestions]',
    scaffold: '[Temporary scaffold suggestions]',
    ask: '[Questions for the user]\nUse the user’s answers to decide the related matters.',
  },
}

function isRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

// Consume JSON-style data properties without invoking getters.
function ownValue(record, key) {
  return Object.getOwnPropertyDescriptor(record, key)?.value
}

function inputError(ErrorType, code, message) {
  return Object.assign(new ErrorType(message), { code })
}

function readInput(options) {
  if (!isRecord(options)) throw inputError(TypeError, 'INVALID_INPUT', 'Expected a wish options object.')
  const wish = ownValue(options, 'wish')
  if (typeof wish !== 'string') throw inputError(TypeError, 'INVALID_WISH', 'wish must be a non-blank string.')
  if (wish.length > PORTABLE_LIMITS.maxWishChars) {
    throw inputError(RangeError, 'WISH_TOO_LONG', `wish exceeds ${PORTABLE_LIMITS.maxWishChars} characters.`)
  }
  if (!wish.trim()) throw inputError(TypeError, 'INVALID_WISH', 'wish must be a non-blank string.')

  const suppliedLevel = ownValue(options, 'level')
  const level = suppliedLevel === undefined ? 'standard' : suppliedLevel
  if (typeof level !== 'string' || !Object.hasOwn(QUESTIONS_PER_LEVEL, level)) {
    throw inputError(TypeError, 'INVALID_LEVEL', 'level must be off, light, standard or heavy.')
  }
  const suppliedLanguage = ownValue(options, 'language')
  const language = suppliedLanguage === undefined ? 'zh' : suppliedLanguage
  if (language !== 'zh' && language !== 'en') {
    throw inputError(TypeError, 'INVALID_LANGUAGE', 'language must be zh or en.')
  }
  const suppliedFocus = ownValue(options, 'focus')
  const focus = suppliedFocus === undefined ? 'general' : suppliedFocus
  if (focus !== 'general' && focus !== 'recurring') {
    throw inputError(TypeError, 'INVALID_FOCUS', 'focus must be general or recurring.')
  }
  return { wish, level, language, focus }
}

/** Prepare one standalone inference request. The caller owns model invocation. */
export function prepareWish(options) {
  const input = readInput(options)
  const { wish, level, language } = input
  const maxQuestions = QUESTIONS_PER_LEVEL[level]
  const prepared = { ...input, messages: [], outputBudgetTokens: OPTIMIZER_OUTPUT_BUDGET_TOKENS, maxQuestions }
  if (level === 'off') return prepared

  const tier = OPTIMIZER_TIERS[language][level]
  const core = input.focus === 'recurring' ? RECURRING_CORE : OPTIMIZER_CORE
  const wording = WORDING[language]
  prepared.messages = [
    { role: 'system', content: [core[language], tier, wording.guidance, wording.format(maxQuestions)].join('\n\n') },
    { role: 'user', content: buildOptimizerUserMessage({ userText: wish, styleHint: tier }) },
  ]
  return prepared
}

// Copy just the known fields. This bounds already-decoded responses without
// walking arbitrary nested metadata, calling toJSON, or copying host directives.
function projectResponse(value) {
  let chars = 0
  let rows = 0
  function text(input) {
    if (typeof input !== 'string') return undefined
    chars += input.length
    if (chars > PORTABLE_LIMITS.maxResponseChars) throw RESPONSE_TOO_LONG
    return input
  }
  function row(input) {
    if (typeof input === 'string') return text(input)
    if (isRecord(input)) return { text: text(ownValue(input, 'text')), question: text(ownValue(input, 'question')) }
    return input == null ? input : false
  }

  const intent = ownValue(value, 'intent')
  const projected = {
    intent: isRecord(intent) ? { text: text(ownValue(intent, 'text')), relation: text(ownValue(intent, 'relation')) } : text(intent),
    relation: text(ownValue(value, 'relation')),
  }
  for (const field of RESPONSE_LISTS) {
    const supplied = ownValue(value, field)
    if (!Array.isArray(supplied)) {
      projected[field] = row(supplied)
      continue
    }
    rows += supplied.length
    if (rows > PORTABLE_LIMITS.maxResponseRows) throw RESPONSE_TOO_LONG
    projected[field] = Array.from({ length: supplied.length }, (_, index) => row(ownValue(supplied, index)))
  }
  for (const field of ['ops', 'understanding', 'support']) {
    if (Object.hasOwn(value, field)) projected[field] = true
  }
  return projected
}

function decodeResponse(response) {
  if (response == null) return { reason: 'missing-response' }
  if (typeof response === 'string') {
    if (response.length > PORTABLE_LIMITS.maxResponseChars) return { reason: 'response-too-long' }
    const text = response.trim()
    if (!text) return { reason: 'missing-response' }
    const fenced = text.match(/^```(?:json)?[\t ]*\r?\n([\s\S]*?)\r?\n?```$/i)
    try {
      response = JSON.parse(fenced?.[1] ?? text)
    } catch {
      return { reason: 'invalid-response' }
    }
  }
  if (!isRecord(response)) return { reason: 'invalid-response' }
  try {
    return { parsed: parseOptimizerValue(projectResponse(response)) }
  } catch (error) {
    if (error === RESPONSE_TOO_LONG) return { reason: 'response-too-long' }
    throw error
  }
}

function boundAdvice(optimizer, maxQuestions, warnings, wish) {
  let remaining = PORTABLE_LIMITS.maxAdviceChars
  let omitted = 0
  let repeated = 0
  const seenAdvice = new Set([wish.trim()])
  const seenQuestions = new Set()
  function fresh(text, seen) {
    if (!seen.has(text)) {
      seen.add(text)
      return true
    }
    repeated++
    return false
  }
  function take(text) {
    if (text.length > remaining) {
      omitted++
      return false
    }
    remaining -= text.length
    return true
  }
  const ask = []
  let excessQuestions = 0
  for (const question of [...optimizer.decide, ...optimizer.ask]) {
    if (!fresh(question, seenQuestions)) continue
    if (ask.length >= maxQuestions) excessQuestions++
    else if (take(question)) ask.push(question)
  }
  if (excessQuestions) warnings.push(`ask: omitted questions above the level limit (${maxQuestions}): ${excessQuestions}`)
  const retainAdvice = text => fresh(text, seenAdvice) && take(text)
  const add = [...optimizer.clarify, ...optimizer.add].filter(retainAdvice)
  const scaffold = optimizer.scaffold.filter(retainAdvice)
  if (repeated) warnings.push(`advice: omitted exact repetitions: ${repeated}`)
  if (omitted) warnings.push(`advice: omitted items above the shared character limit: ${omitted}`)
  return { advice: { add, scaffold, ask }, omitted }
}

function renderPrompt(wish, language, advice) {
  const labels = WORDING[language]
  const sections = [wish, labels.introduction]
  for (const [field, rows] of Object.entries(advice)) {
    if (!rows.length) continue
    const list = rows.map((row, index) => `${index + 1}. ${row.replace(/\r\n|[\n\r\u2028\u2029]/g, '\n   ')}`)
    sections.push([labels[field], ...list].join('\n'))
  }
  return sections.join('\n\n')
}

/** Accept JSON text or a decoded record and return the original wish with optional advice. */
export function finalizeWish(options) {
  const input = readInput(options)
  const { wish, level, language } = input
  const passthrough = (reason, warnings = []) => ({
    ...input, status: 'passthrough', reason, prompt: wish, add: [], scaffold: [], ask: [], warnings,
  })
  if (level === 'off') return passthrough('off')

  const { parsed, reason } = decodeResponse(ownValue(options, 'response'))
  if (reason) return passthrough(reason)
  const warnings = parsed.warnings ?? []
  if (!parsed.ok) return passthrough('invalid-response', warnings)

  const { advice, omitted } = boundAdvice(parsed.optimizer, QUESTIONS_PER_LEVEL[level], warnings, wish)
  if (!advice.add.length && !advice.scaffold.length && !advice.ask.length) {
    return passthrough(omitted ? 'response-too-long' : 'empty-advice', warnings)
  }
  return { ...input, status: 'specialized', reason: null, prompt: renderPrompt(wish, language, advice), ...advice, warnings }
}

/** Bind each completion to its own request. Cancellation remains a caller decision. */
export async function specializeWish(options, generate, { signal } = {}) {
  const { wish, level, language, focus, messages } = prepareWish(options)
  const request = { wish, level, language, focus }
  signal?.throwIfAborted()
  if (level === 'off') return finalizeWish(request)
  if (typeof generate !== 'function') throw inputError(TypeError, 'INVALID_GENERATOR', 'Pass an async model callback.')

  let response
  try {
    response = await generate(messages, { signal })
  } catch (error) {
    signal?.throwIfAborted()
    if (error?.name === 'AbortError') throw error
    return { ...finalizeWish(request), reason: 'generation-failed' }
  }
  signal?.throwIfAborted()
  return finalizeWish({ ...request, response })
}
