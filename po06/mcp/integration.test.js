import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'

for (const mode of ['legacy', { pin: '2026-07-28' }]) {
  test('stdio discovery and specialization, ' + JSON.stringify(mode), { timeout: 20000 }, async () => {
    const client = new Client({ name: 'acceptance', version: '1.0.0' }, { versionNegotiation: { mode } })
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL('./server.js', import.meta.url))],
    })
    try {
      await client.connect(transport)
      const list = await client.listTools()
      assert.deepEqual(list.tools.map(t => t.name).sort(), ['wish_advisor_finalize', 'wish_advisor_prepare', 'wish_finalize', 'wish_prepare'])
      const call = async (name, args) => {
        const result = await client.callTool({ name, arguments: args })
        assert.ok(!result.isError, result.content[0]?.text)
        assert.deepEqual(result.structuredContent, JSON.parse(result.content[0].text))
        return result.structuredContent
      }
      const wish = '  对比两份 CSV，列出变动。\r\n'
      const request = { wish, level: 'light', language: 'zh' }
      const prepared = await call('wish_prepare', request)
      assert.deepEqual(prepared.messages.map(m => m.role), ['system', 'user'])
      const recurring = await call('wish_prepare', { ...request, focus: 'recurring' })
      assert.equal(recurring.focus, 'recurring')
      assert.notEqual(recurring.messages[0].content, prepared.messages[0].content)
      const completed = await call('wish_finalize', { ...request, response: {
        intent: { text: '比较导出数据', relation: 'new' }, add: ['按稳定标识匹配记录，分别说明新增、删除和修改。'], scaffold: [], ask: [],
      } })
      assert.equal(completed.status, 'specialized')
      assert.ok(completed.prompt.startsWith(wish))
      assert.match(completed.prompt, /稳定标识/)
      const empty = await call('wish_finalize', { ...request, response: 'malformed output' })
      assert.equal(empty.status, 'passthrough')
      assert.equal(empty.prompt, wish)
      const invalid = await client.callTool({ name: 'wish_prepare', arguments: { wish: 12 } })
      assert.equal(invalid.isError, true)

      const review = {
        entry: 'verify', wish: 'Check the desktop and mobile exports.',
        checks: [{ id: 'desktop', text: 'Desktop export opens.' }, { id: 'mobile', text: 'Mobile export opens.' }],
        evidence: [{ id: 'log', text: 'Desktop export opened in the viewer.' }], language: 'en',
      }
      const consultation = await call('wish_advisor_prepare', review)
      assert.deepEqual(consultation.messages.map(m => m.role), ['system', 'user'])
      const report = await call('wish_advisor_finalize', { ...review, response: { checks: [
        { id: 'desktop', assessment: 'supports', reason: 'The viewer opened the desktop export.', evidence: [{ id: 'log', quote: 'Desktop export opened in the viewer.' }] },
        { id: 'mobile', assessment: 'supports', reason: 'Mobile opened.', evidence: [{ id: 'log', quote: 'Mobile export opened.' }] },
      ] } })
      assert.deepEqual(report.checks.map(c => c.status), ['supported', 'unknown'])
      assert.ok(report.text.includes('Desktop export opened in the viewer.'))
    } finally {
      await client.close()
    }
  })
}
