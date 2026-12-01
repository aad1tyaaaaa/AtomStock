// End-to-end: real Postgres (PGlite, in-process) + the real HTTP app. Run: npm test
import { createHmac } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { schema, type Db } from '../src/db.ts'
import { createApp } from '../src/server.ts'
import { suggestReorders } from '../src/ai.ts'

test('reorder suggestions', () => {
  const base = { product_id: 'p', sku: 'S', name: 'n', cost_price: 10, reorder_point: 5, lead_time_days: 10 }
  const today = new Date('2026-12-01T00:00:00Z')
  // 2/day for 28 days, 4/day last week -> forecast 3/day, 30 available = 10 days cover < 10 + 7 -> reorder
  const [s] = suggestReorders([{ ...base, available: 30, sold_28d: 56, sold_7d: 28 }], today)
  assert.equal(s.forecast_daily, 3)
  assert.equal(s.days_of_cover, 10)
  assert.equal(s.stockout_date, '2026-12-11')
  assert.equal(s.suggested_qty, 3 * 40 - 30)
  assert.equal(s.urgency, 'soon')
  // plenty of cover -> nothing; no sales but under reorder point -> top up to 2x reorder point
  assert.equal(suggestReorders([{ ...base, available: 500, sold_28d: 56, sold_7d: 28 }]).length, 0)
  assert.equal(suggestReorders([{ ...base, available: 2, sold_28d: 0, sold_7d: 0 }])[0].suggested_qty, 8)
})

test('ERP API end to end', async () => {
  const pg = new PGlite()
  await pg.exec(schema)
  await pg.exec(schema) // migrations are idempotent
  const db: Db = { query: (sql, params) => pg.query(sql, params), tx: (fn) => pg.transaction((tx) => fn(tx)) }
  let lastPrompt = ''
  const app = createApp(db, { tokenSecret: 'x'.repeat(32), ask: async (_s, p) => ((lastPrompt = p), 'stub answer') })
  const server = createServer(app).listen(0)
  const base = `http://localhost:${(server.address() as AddressInfo).port}`
  const call = async (method: string, path: string, token?: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }), ...headers },
      body: typeof body === "string" ? body : body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: res.status, data: (await res.json()) as any }
  }
  const ok = async (method: string, path: string, token?: string, body?: unknown) => {
    const r = await call(method, path, token, body)
    assert.ok(r.status < 300, `${method} ${path} -> ${r.status} ${JSON.stringify(r.data)}`)
    return r.data
  }

  try {
    // auth
    const { token } = await ok('POST', '/auth/signup', undefined, { org_name: 'Chai Co', name: 'Asha', email: 'Asha@chai.co', password: 'password123' })
    assert.equal((await call('POST', '/auth/login', undefined, { email: 'asha@chai.co', password: 'nope-nope' })).status, 401)
    assert.ok((await ok('POST', '/auth/login', undefined, { email: 'asha@chai.co', password: 'password123' })).token)
    assert.equal((await call('GET', '/me')).status, 401)
    assert.equal((await ok('GET', '/me', token)).role, 'owner')

    // catalog + purchasing -> stock in
    const wh = await ok('POST', '/warehouses', token, { name: 'Mumbai', code: 'BOM' })
    const tea = await ok('POST', '/products', token, { sku: 'TEA-1', name: 'Masala chai', cost_price: 100, sell_price: 250, reorder_point: 10, lead_time_days: 14 })
    assert.equal((await call('POST', '/products', token, { sku: 'TEA-1', name: 'dup' })).status, 409)
    await ok('POST', '/stock/adjust', token, { product_id: tea.id, warehouse_id: wh.id, delta: 5, note: 'opening count' })
    const sup = await ok('POST', '/suppliers', token, { name: 'Assam Estates', lead_time_days: 21 })
    const po = await ok('POST', '/purchase-orders', token, { supplier_id: sup.id, warehouse_id: wh.id, lines: [{ product_id: tea.id, qty: 50, unit_cost: 95 }] })
    await ok('POST', `/purchase-orders/${po.id}/receive`, token)
    assert.equal((await call('POST', `/purchase-orders/${po.id}/receive`, token)).status, 409) // no double receive
    const stockOf = async () => (await ok('GET', '/products', token))[0]
    assert.deepEqual([(await stockOf()).on_hand, (await stockOf()).available], [55, 55])

    // orders: reserve -> fulfil -> return; cancel releases; can't oversell
    const order = { warehouse_id: wh.id, customer: { email: 'ravi@x.in', name: 'Ravi' }, lines: [{ sku: 'TEA-1', qty: 3 }] }
    const o1 = await ok('POST', '/orders', token, order)
    assert.equal(Number(o1.total), 750)
    assert.equal((await stockOf()).reserved, 3)
    assert.equal((await call('POST', '/orders', token, { ...order, lines: [{ sku: 'TEA-1', qty: 100 }] })).status, 409)
    assert.equal((await stockOf()).reserved, 3) // failed order rolled back entirely
    await ok('POST', `/orders/${o1.id}/fulfil`, token)
    assert.deepEqual([(await stockOf()).on_hand, (await stockOf()).reserved], [52, 0])
    await ok('POST', `/orders/${o1.id}/return`, token)
    assert.equal((await stockOf()).on_hand, 55)
    const o2 = await ok('POST', '/orders', token, order)
    await ok('POST', `/orders/${o2.id}/cancel`, token)
    assert.equal((await call('POST', `/orders/${o2.id}/fulfil`, token)).status, 409)
    await ok('POST', '/orders', token, { ...order, lines: [{ product_id: tea.id, qty: 2 }] })
    assert.equal((await stockOf()).available, 53)
    assert.equal((await call('POST', '/stock/adjust', token, { product_id: tea.id, warehouse_id: wh.id, delta: -54 })).status, 400) // below reserved

    // ledger reconciles with on-hand
    const moves = await ok('GET', `/stock/movements?product_id=${tea.id}`, token)
    assert.equal(moves.reduce((s: number, m: any) => s + m.qty, 0), (await stockOf()).on_hand)

    // dashboard: only the pending 2-unit order counts as revenue
    const dash = await ok('GET', '/dashboard', token)
    assert.deepEqual([dash.revenue_30d, dash.orders_30d, dash.pending_orders, dash.inventory_value], [500, 1, 1, 5500])
    assert.equal((await ok('GET', '/customers', token))[0].lifetime_value, 500)

    // RBAC
    await ok('POST', '/users', token, { email: 'v@chai.co', name: 'V', password: 'password123', role: 'viewer' })
    const viewer = (await ok('POST', '/auth/login', undefined, { email: 'v@chai.co', password: 'password123' })).token
    assert.equal((await call('GET', '/products', viewer)).status, 200)
    assert.equal((await call('POST', '/products', viewer, { sku: 'X', name: 'X' })).status, 403)
    assert.equal((await call('POST', '/ai/ask', viewer, { question: 'hi' })).status, 403)
    assert.equal((await call('GET', '/products', token.slice(0, -2) + 'xx')).status, 401) // tampered token

    // tenant isolation
    const other = (await ok('POST', '/auth/signup', undefined, { org_name: 'Other', name: 'O', email: 'o@o.co', password: 'password123' })).token
    assert.deepEqual(await ok('GET', '/products', other), [])
    assert.equal((await call('GET', `/orders/${o1.id}`, other)).status, 404)
    assert.equal((await call('POST', '/stock/adjust', other, { product_id: tea.id, warehouse_id: wh.id, delta: 1 })).status, 404)

    // AI
    const suggestions = await ok('GET', '/ai/reorder-suggestions', token)
    assert.ok(Array.isArray(suggestions))
    assert.equal((await ok('POST', '/ai/ask', token, { question: 'What should I reorder?' })).answer, 'stub answer')
    assert.match(lastPrompt, /TEA-1/)

    // Shopify webhook: signed, idempotent, rejects bad signatures
    await ok('POST', '/integrations/shopify', token, { shop_domain: 'chai.myshopify.com', secret: 'shh', warehouse_id: wh.id })
    const payload = JSON.stringify({ id: 9001, email: 'meera@x.in', customer: { first_name: 'Meera' }, line_items: [{ sku: 'TEA-1', quantity: 4, price: '240.00' }] })
    const sig = createHmac('sha256', 'shh').update(payload).digest('base64')
    const hook = (signature: string) =>
      call('POST', '/webhooks/shopify/orders-create', undefined, payload, { 'x-shopify-shop-domain': 'chai.myshopify.com', 'x-shopify-hmac-sha256': signature })
    assert.equal((await hook('bad')).status, 401)
    const first = await hook(sig)
    assert.ok(first.data.order_id, JSON.stringify(first.data))
    assert.equal((await hook(sig)).data.duplicate, true)
    const imported = await ok('GET', `/orders/${first.data.order_id}`, token)
    assert.deepEqual([imported.channel, Number(imported.total), imported.lines[0].qty], ['shopify', 960, 4])
  } finally {
    server.close()
    await pg.close()
  }
})
