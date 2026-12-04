import { McpServer } from '@modelcontextprotocol/server'
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { z } from 'zod'
import { prepareWish, finalizeWish, PORTABLE_LIMITS } from '../lib/portable.js'
import { prepareAdvice, finalizeAdvice, ADVISOR_ENTRIES, PORTABLE_ADVISOR_LIMITS as limits } from '../lib/portable-advisor.js'

const input = z.strictObject({
  wish: z.string().min(1).max(PORTABLE_LIMITS.maxWishChars).describe('Exact original request, including whitespace.'),
  level: z.enum(['off', 'light', 'standard', 'heavy']).optional(),
  focus: z.enum(['general', 'recurring']).optional().describe('Default general. Choose recurring for repeatable reviews and handoffs.'),
  language: z.enum(['zh', 'en']).optional().describe('Language of the supplement, defaults to zh.'),
})
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
const namedText = maxChars => z.strictObject({
  id: z.string().min(1).max(limits.maxIdChars), text: z.string().min(1).max(maxChars),
})
const advisorInput = z.strictObject({
  wish: z.string().min(1).max(limits.maxWishChars).describe('The original goal and constraints.'),
  entry: z.enum(ADVISOR_ENTRIES).describe('Plan a route, improve a draft, diagnose repeated failure, or verify declared criteria.'),
  language: z.enum(['zh', 'en']).optional(),
  currentResult: z.string().max(limits.maxCurrentResultChars).optional().describe('The actual draft or current result.'),
  evidence: z.array(namedText(limits.maxEvidenceChars)).max(limits.maxEvidenceItems).optional()
    .describe('Named excerpts or observations already available to the reviewer.'),
  checks: z.array(namedText(limits.maxCheckChars)).max(limits.maxChecks).optional()
    .describe('For verify: user-relevant criteria, each with a unique stable ID.'),
})

function asTool(fn) {
  return args => {
    const result = fn(args)
    return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result }
  }
}

serveStdio(() => {
  const server = new McpServer({ name: 'wish-specializer', version: '0.2.0' })
  server.registerTool('wish_prepare', {
    title: 'Prepare a wish for specialization',
    description: 'Build optimizer messages from a user request. Follow them with your own model, then pass its JSON to wish_finalize with the original wish, level and language. With level off, use the original immediately.',
    inputSchema: input,
    annotations,
  }, asTool(prepareWish))
  server.registerTool('wish_finalize', {
    title: 'Assemble a working prompt',
    description: 'Validate optimizer output and append useful advice to the verbatim user request. Returns prompt and status. On passthrough, use the original wish. Suggestions carry no additional permissions.',
    inputSchema: input.extend({
      response: z.union([z.string(), z.record(z.string(), z.unknown())]).optional()
        .describe('Optimizer output as a JSON object or JSON text, with intent.text, intent.relation (new/continue/uncertain), and add, scaffold and ask arrays. Omit for passthrough.'),
    }),
    annotations,
  }, asTool(finalizeWish))
  server.registerTool('wish_advisor_prepare', {
    title: 'Prepare a focused consultation',
    description: 'Choose a review entry and supply relevant material. Run the returned messages with a reviewer, then call wish_advisor_finalize with the same input and its response. An empty messages array identifies missing material.',
    inputSchema: advisorInput,
    annotations,
  }, asTool(prepareAdvice))
  server.registerTool('wish_advisor_finalize', {
    title: 'Validate a consultation and its citations',
    description: 'Check the model JSON against the original consultation, supplied evidence and declared check IDs. Read text for the report and checks for individual assessments. User acceptance stays with the user.',
    inputSchema: advisorInput.extend({ response: z.union([z.string(), z.record(z.string(), z.unknown())]).optional() }),
    annotations,
  }, asTool(finalizeAdvice))
  return server
}, { transport: new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: 2 * 1024 * 1024 }) })
