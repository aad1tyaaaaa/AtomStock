// Groq client: request shape and how each failure is reported. fetch is stubbed, no network.
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { groqAsk } from '../src/ai.ts'
import { HttpError } from '../src/server.ts'

const realFetch = globalThis.fetch
const env = { key: process.env.GROQ_API_KEY, model: process.env.GROQ_MODEL }
afterEach(() => {
  globalThis.fetch = realFetch
  process.env.GROQ_API_KEY = env.key ?? ''
  if (env.model === undefined) delete process.env.GROQ_MODEL
  else process.env.GROQ_MODEL = env.model
})

const stub = (status: number, body: unknown) => {
  const calls: { url: string; init: RequestInit }[] = []
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    return new Response(JSON.stringify(body), { status })
  }) as typeof fetch
  return calls
}
const rejectsWith = (status: number, pattern: RegExp) => (err: unknown) =>
  err instanceof HttpError && err.status === status && pattern.test(err.message)

test('sends system + user messages and returns the answer', async () => {
  process.env.GROQ_API_KEY = 'gsk_test'
  delete process.env.GROQ_MODEL
  const calls = stub(200, { choices: [{ message: { content: 'All good' } }] })
  assert.equal(await groqAsk()('sys', 'q'), 'All good')
  const body = JSON.parse(String(calls[0].init.body))
  assert.equal(calls[0].url, 'https://api.groq.com/openai/v1/chat/completions')
  assert.equal((calls[0].init.headers as Record<string, string>).Authorization, 'Bearer gsk_test')
  assert.equal(body.model, 'openai/gpt-oss-120b')
  assert.deepEqual(body.messages, [{ role: 'system', content: 'sys' }, { role: 'user', content: 'q' }])
})

test('GROQ_MODEL overrides the default', async () => {
  process.env.GROQ_API_KEY = 'gsk_test'
  process.env.GROQ_MODEL = 'qwen/qwen3.8-27b'
  const calls = stub(200, { choices: [{ message: { content: 'x' } }] })
  await groqAsk()('s', 'q')
  assert.equal(JSON.parse(String(calls[0].init.body)).model, 'qwen/qwen3.8-27b')
})

test('missing key fails fast without calling Groq', async () => {
  process.env.GROQ_API_KEY = ''
  const calls = stub(200, {})
  await assert.rejects(groqAsk()('s', 'q'), rejectsWith(503, /GROQ_API_KEY/))
  assert.equal(calls.length, 0)
})

test('each upstream failure maps to a clear error', async (t) => {
  process.env.GROQ_API_KEY = 'gsk_test'
  t.mock.method(console, 'error', () => {})
  for (const [upstream, status, pattern] of [[401, 503, /GROQ_API_KEY/], [403, 503, /GROQ_API_KEY/], [429, 503, /busy/],
    [404, 502, /unavailable/], [500, 502, /unavailable/]] as const) {
    stub(upstream, { error: { message: 'x' } })
    await assert.rejects(groqAsk()('s', 'q'), rejectsWith(status, pattern), `upstream ${upstream}`)
  }
  globalThis.fetch = (async () => { throw new TypeError('fetch failed') }) as typeof fetch
  await assert.rejects(groqAsk()('s', 'q'), rejectsWith(502, /unavailable/))
})
