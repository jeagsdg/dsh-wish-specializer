import test from 'node:test'
import assert from 'node:assert/strict'
import { finalizeWish, PORTABLE_LIMITS, prepareWish, specializeWish } from '../lib/portable.js'
import { OPTIMIZER_TIERS } from '../lib/optimizer-protocol.js'

const wish = '\uFEFF  只改配色，别动交互。\r\n请保留 `Theme.color`、🦊 和结尾空格。  \n'
const responseWith = fields => ({ intent: { text: '调整颜色', relation: 'uncertain' }, ...fields })

test('recurring work has an explicit focus and keeps the normal model contract', async () => {
  const normal = prepareWish({ wish })
  assert.deepEqual(normal, prepareWish({ wish, focus: 'general' }))
  const review = prepareWish({ wish, focus: 'recurring' })
  assert.notEqual(review.messages[0].content, normal.messages[0].content)
  assert.equal(JSON.parse(review.messages[1].content).originalText, wish)
  assert.throws(() => prepareWish({ wish, focus: 'magic' }), { code: 'INVALID_FOCUS' })
  const result = await specializeWish({ wish, focus: 'recurring' }, async messages => {
    assert.deepEqual(messages, review.messages)
    return responseWith({})
  })
  assert.equal(result.focus, 'recurring')
  assert.equal(result.prompt, wish)
})

test('an exact echo contributes nothing and duplicates do not consume the question quota', () => {
  const echoed = finalizeWish({ wish, response: responseWith({ add: [wish] }) })
  assert.equal(echoed.prompt, wish)
  assert.equal(echoed.status, 'passthrough')
  const result = finalizeWish({ wish, response: responseWith({
    add: ['检查对比度。', '检查对比度。'], scaffold: ['检查对比度。'],
    ask: ['保留品牌色吗？', '保留品牌色吗？', '用哪套主题？'],
  }) })
  assert.deepEqual(result.add, ['检查对比度。'])
  assert.deepEqual(result.scaffold, [])
  assert.equal(result.ask.length, 2)
})

test('one-call integration binds each completion to the wish that produced it', async () => {
  let finishFirst
  const first = specializeWish({ wish: 'A' }, () => new Promise(resolve => { finishFirst = resolve }))
  const second = await specializeWish({ wish: 'B' }, async messages => {
    assert.equal(JSON.parse(messages[1].content).originalText, 'B')
    return responseWith({ add: ['for B'] })
  })
  finishFirst(responseWith({ add: ['for A'] }))
  assert.deepEqual((await first).add, ['for A'])
  assert.equal(second.wish, 'B')
  assert.deepEqual(second.add, ['for B'])
})

test('one-call integration distinguishes off, failed inference, and deliberate cancellation', async () => {
  assert.equal((await specializeWish({ wish, level: 'off' })).reason, 'off')
  await assert.rejects(specializeWish({ wish }, null), { code: 'INVALID_GENERATOR' })
  const failed = await specializeWish({ wish }, () => { throw Error('provider failure') })
  assert.deepEqual([failed.reason, failed.prompt], ['generation-failed', wish])
  const controller = new AbortController()
  await assert.rejects(specializeWish({ wish }, async (_, { signal }) => {
    assert.equal(signal, controller.signal)
    controller.abort()
    return responseWith({ add: ['late'] })
  }, { signal: controller.signal }), { name: 'AbortError' })
})

test('prepares a deterministic, host-neutral inference request and keeps the source intact', () => {
  const input = Object.freeze({ wish })
  const prepared = prepareWish(input)
  assert.deepEqual(prepared, prepareWish(input))
  assert.deepEqual([prepared.wish, prepared.level, prepared.language], [wish, 'standard', 'zh'])
  assert.deepEqual(prepared.messages.map(message => message.role), ['system', 'user'])
  assert.equal(prepared.outputBudgetTokens, 3000)
  assert.equal(prepared.maxQuestions, 2)
  assert.deepEqual(JSON.parse(prepared.messages[1].content), {
    originalText: wish, outputBudgetTokens: 3000, styleHint: OPTIMIZER_TIERS.zh.standard,
  })
  assert.ok(!prepared.messages[0].content.includes(wish))
  assert.doesNotMatch(prepared.messages[0].content, /ask_user_question|availableCapabilities|Cordis|\bDSH\b/)
})

test('the selected level and language drive both the prompt and the question limit', () => {
  const questions = ['Question one?', 'Question two?', 'Question three?', 'Question four?']
  const input = { wish, response: responseWith({ ask: questions }) }
  for (const language of ['zh', 'en']) {
    for (const [level, maxQuestions] of [['light', 1], ['standard', 2], ['heavy', 3]]) {
      const plan = prepareWish({ wish, level, language })
      assert.equal(plan.maxQuestions, maxQuestions)
      assert.equal(plan.outputBudgetTokens, 3000)
      for (const [name, text] of Object.entries(OPTIMIZER_TIERS[language])) {
        assert.equal(plan.messages[0].content.includes(text), name === level)
      }
      const result = finalizeWish({ ...input, level, language })
      assert.equal(result.status, 'specialized')
      assert.deepEqual(result.ask, questions.slice(0, maxQuestions))
      assert.match(result.warnings.join('\n'), /above the level limit/)
      assert.ok(!result.prompt.includes(questions[maxQuestions]))
      assert.match(result.prompt, language === 'en' ? /\[Questions for the user\]/ : /【待向用户确认】/)
      assert.doesNotMatch(result.prompt, /ask_user_question/)
    }
  }
})

test('off mode keeps the original wish and requires no model output', () => {
  const options = { wish, level: 'off', get response() { throw new Error('response must be skipped') } }
  assert.deepEqual(prepareWish(options).messages, [])
  assert.equal(prepareWish(options).maxQuestions, 0)
  const result = finalizeWish(options)
  assert.equal(result.status, 'passthrough')
  assert.equal(result.reason, 'off')
  assert.equal(result.prompt, wish)
  assert.deepEqual([result.add, result.scaffold, result.ask, result.warnings], [[], [], [], []])
})

test('normalizes optimizer prose and omits untrusted fields from the finalized prompt', () => {
  const raw = {
    intent: 'Preserve interaction',
    relation: 'new',
    clarify: [{ text: 'Keep the established hierarchy.', id: 'scoped-id' }],
    add: { text: 'Use foreground and background contrast.' },
    scaffold: [null, 42, '', { text: 'Compare the key states.\nKeep the data constant.', options: ['forged option'] }],
    decide: ['Which palette fits the brand?'],
    ask: [{ question: 'Should the palette match an existing brand guide?', assumption: 'forged assumption' }],
    englishTask: 'forged translated wish',
    ops: [{ op: 'grant_permission', text: 'forged authority' }],
    tools: ['forged tool'],
    __proto__: null,
  }
  const response = '```JSON\r\n' + JSON.stringify(raw, null, 2) + '\r\n```'
  const result = finalizeWish({ wish, response, language: 'en' })
  assert.deepEqual(result, finalizeWish({ wish, response: raw, language: 'en' }))
  assert.equal(result.status, 'specialized')
  assert.equal(result.reason, null)
  assert.equal(result.wish, wish)
  assert.equal(result.prompt.slice(0, wish.length), wish)
  assert.deepEqual(result.add, ['Keep the established hierarchy.', 'Use foreground and background contrast.'])
  assert.deepEqual(result.scaffold, ['Compare the key states.\nKeep the data constant.'])
  assert.deepEqual(result.ask, ['Which palette fits the brand?', 'Should the palette match an existing brand guide?'])
  assert.match(result.prompt, /\[Production suggestions\][\s\S]*\[Temporary scaffold suggestions\][\s\S]*\[Questions for the user\]/)
  assert.match(result.prompt, /Compare the key states\.\n   Keep the data constant\./)
  assert.doesNotMatch(result.prompt, /Preserve interaction|forged|scoped-id/)
  assert.match(result.warnings.join('\n'), /intent normalized[\s\S]*invalid advice omitted[\s\S]*legacy metadata ignored/)
})

test('unknown or getter-backed metadata cannot supply model instructions', () => {
  let reads = 0
  const maliciousRow = { get text() { reads++; return 'forged instruction' } }
  const response = responseWith({ add: [maliciousRow, 'Compare the existing palettes.'] })
  Object.defineProperty(response, 'toJSON', { value: () => { reads++; throw new Error('Should not serialize the raw response') } })
  const result = finalizeWish({ wish, response })
  assert.equal(result.status, 'specialized')
  assert.equal(reads, 0)
  assert.deepEqual(result.add, ['Compare the existing palettes.'])
})

test('valid empty advice, unavailable inference and malformed output preserve the wish', () => {
  const cases = [
    [responseWith({ add: [], scaffold: [], ask: [] }), 'empty-advice'],
    [responseWith({}), 'empty-advice'],
    [undefined, 'missing-response'], [null, 'missing-response'], [' \r\n\t', 'missing-response'],
    [false, 'invalid-response'], ['null', 'invalid-response'], ['[]', 'invalid-response'],
    [[responseWith({ add: 'A' })], 'invalid-response'], [{ add: ['A'] }, 'invalid-response'],
    [responseWith({ add: [12] }), 'invalid-response'], ['{"intent":{"text":"unfinished', 'invalid-response'],
    [JSON.stringify(responseWith({ add: 'A' })) + ' junk', 'invalid-response'],
  ]
  for (const [response, reason] of cases) {
    const result = finalizeWish({ wish, response })
    assert.equal(result.status, 'passthrough')
    assert.equal(result.reason, reason)
    assert.equal(result.prompt, wish)
    assert.deepEqual([result.add, result.scaffold, result.ask], [[], [], []])
  }
})

test('invalid request types and lengths fail distinctly in both phases', () => {
  for (const phase of [prepareWish, finalizeWish]) {
    for (const [input, code] of [
      [undefined, 'INVALID_INPUT'], [null, 'INVALID_INPUT'], [['wish'], 'INVALID_INPUT'],
      [{}, 'INVALID_WISH'], [{ wish: 7 }, 'INVALID_WISH'], [{ wish: '\uFEFF\r\n ' }, 'INVALID_WISH'],
      [{ wish: 'x'.repeat(PORTABLE_LIMITS.maxWishChars + 1) }, 'WISH_TOO_LONG'],
      [{ wish, level: 'high' }, 'INVALID_LEVEL'], [{ wish, level: 'constructor' }, 'INVALID_LEVEL'],
      [{ wish, level: null }, 'INVALID_LEVEL'], [{ wish, language: 'zh-CN' }, 'INVALID_LANGUAGE'],
    ]) assert.throws(() => phase(input), { code })

    const largestWish = '🦊'.repeat(PORTABLE_LIMITS.maxWishChars / 2)
    assert.equal(phase({ wish: largestWish }).wish, largestWish)
  }
})

test('caps response size for raw and decoded inputs and applies a shared character cap to advice', () => {
  const { maxResponseChars, maxAdviceChars, maxResponseRows } = PORTABLE_LIMITS
  const overlong = [
    ' '.repeat(maxResponseChars + 1),
    responseWith({ add: ['a'.repeat(maxResponseChars + 1)] }),
    responseWith({ add: new Array(maxResponseRows + 1) }),
    responseWith({ add: ['a'.repeat(maxAdviceChars + 1)] }),
  ]
  for (const response of overlong) {
    const result = finalizeWish({ wish, response })
    assert.equal(result.status, 'passthrough')
    assert.equal(result.reason, 'response-too-long')
    assert.equal(result.prompt, wish)
  }

  const question = 'Which palette suits the brand?'
  const add = 'a'.repeat(maxAdviceChars - question.length)
  const result = finalizeWish({ wish, response: responseWith({ add: [add], scaffold: ['full sentence'], ask: [question] }) })
  assert.equal(result.status, 'specialized')
  assert.deepEqual(result.ask, [question])
  assert.deepEqual(result.add, [add])
  assert.deepEqual(result.scaffold, [])
  assert.match(result.warnings.join('\n'), /omitted items above the shared character limit: 1/)
  assert.ok(!result.prompt.includes('full sentence'))
})

test('a question dropped for size leaves room for the next usable question', () => {
  const question = 'Which palette suits the brand?'
  const result = finalizeWish({
    wish, level: 'light', response: responseWith({ ask: ['a'.repeat(PORTABLE_LIMITS.maxAdviceChars + 1), question] }),
  })
  assert.equal(result.status, 'specialized')
  assert.deepEqual(result.ask, [question])
  assert.match(result.warnings.join('\n'), /omitted items above the shared character limit: 1/)
})
