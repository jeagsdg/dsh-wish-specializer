import { McpServer } from '@modelcontextprotocol/server'
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { z } from 'zod'
import { prepareWish, finalizeWish, PORTABLE_LIMITS } from '../lib/portable.js'

const input = z.strictObject({
  wish: z.string().min(1).max(PORTABLE_LIMITS.maxWishChars).describe('Exact original request, including whitespace.'),
  level: z.enum(['off', 'light', 'standard', 'heavy']).optional(),
  focus: z.enum(['general', 'recurring']).optional().describe('Default general. Choose recurring for repeatable reviews and handoffs.'),
  language: z.enum(['zh', 'en']).optional().describe('Language of the supplement, defaults to zh.'),
})
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }

function asTool(fn) {
  return args => {
    const result = fn(args)
    return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result }
  }
}

serveStdio(() => {
  const server = new McpServer({ name: 'wish-specializer', version: '0.1.0' })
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
  return server
}, { transport: new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: 2 * 1024 * 1024 }) })
