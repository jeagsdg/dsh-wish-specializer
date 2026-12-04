#!/usr/bin/env node
import { createReadStream } from 'node:fs'
import { parseArgs, TextDecoder } from 'node:util'
import { prepareWish, finalizeWish } from './portable.js'

const usage = `wish-specializer prepare --wish "Compare both CSV files" --language en
wish-specializer prepare|finalize [--input FILE] [--text]

Use --wish to prepare a request directly, or read UTF-8 JSON from stdin or FILE.
prepare   Pass {"wish":"..."} and send the returned messages to your model.
finalize  Pass the same request plus response (the model's JSON or its text).
--text    With finalize, write only the working prompt, preserving whitespace.
Options in request: level (off/light/standard/heavy), language (zh/en), focus (general/recurring).
Exit 0: result available (check status for passthrough). Exit 2: invalid request.
`
const maxBytes = 2 * 1024 * 1024

async function readRequest(stream) {
  const chunks = []
  let size = 0
  for await (const chunk of stream) {
    size += chunk.length
    if (size > maxBytes) throw new Error('JSON input exceeds 2 MiB.')
    chunks.push(chunk)
  }
  let json
  try {
    json = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size))
  } catch {
    throw new Error('Use UTF-8 for JSON input.')
  }
  try {
    return JSON.parse(json)
  } catch {
    throw new Error('Expected one JSON request containing a wish string.')
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      text: { type: 'boolean' },
      input: { type: 'string' },
      wish: { type: 'string' },
      level: { type: 'string' },
      language: { type: 'string' },
      focus: { type: 'string' },
    },
  })
  if (values.help) return process.stdout.write(usage)
  const [command] = positionals
  if (positionals.length !== 1 || !['prepare', 'finalize'].includes(command)) {
    throw new Error('Choose prepare or finalize. See --help.')
  }
  if (values.text && command !== 'finalize') throw new Error('--text requires finalize.')
  let request
  if (values.wish !== undefined) {
    if (command !== 'prepare' || values.input !== undefined) throw new Error('Use --wish with prepare and without --input.')
    request = { wish: values.wish, level: values.level, language: values.language, focus: values.focus }
  } else {
    if (values.level !== undefined || values.language !== undefined || values.focus !== undefined) {
      throw new Error('With JSON input, set level, language and focus inside the request.')
    }
    if (values.input === undefined && process.stdin.isTTY) throw new Error('Use prepare --wish "..." or supply a JSON request.')
    const stream = values.input === undefined ? process.stdin : createReadStream(values.input)
    request = await readRequest(stream)
  }
  const result = command === 'prepare' ? prepareWish(request) : finalizeWish(request)
  process.stdout.write(values.text ? result.prompt : JSON.stringify(result) + '\n')
}

process.stdout.on('error', error => {
  if (error.code !== 'EPIPE') throw error
})
main().catch(error => {
  process.stderr.write(JSON.stringify({ error: error.message, code: error.code ?? 'INVALID_REQUEST' }) + '\n')
  process.exitCode = 2
})
