// Regression suite: edge cases, failure paths and invariants. Run: npm test
// Set TEST_DATABASE_URL to a throwaway Postgres to also run the concurrency test against a real server.
import { createHmac } from 'node:crypto'
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { signToken } from '../src/auth.ts'
import { DEMO, seedDemo } from '../src/seed.ts'
import { startApp, SECRET } from './harness.ts'

let app: Awaited<ReturnType<typeof startApp>>
before(async () => { app = await startApp() })
after(() => app.close())

describe('HTTP layer', () => {
  test('unknown route is a JSON 404', async () => {
    const r = await app.call('GET', '/nope')
    assert.equal(r.status, 404)
    assert.equal(r.data.error, 'not found')
  })
  test('CORS preflight', async () => {
    const r = await app.call('OPTIONS', '/products')
    assert.equal(r.status, 204)
    assert.match(r.headers.get('access-control-allow-headers') ?? '', /authorization/)
  })
  test('malformed JSON is 400', async () => {
    assert.equal((await app.call('POST', '/auth/login', undefined, '{"email":')).status, 400)
  })
  test('body over 1 MB is 413', async () => {
    assert.equal((await app.call('POST', '/auth/login', undefined, JSON.stringify({ pad: 'x'.repeat(1_100_000) }))).status, 413)
  })
  test('CORS_ORIGIN allows a list of origins', async () => {
    process.env.CORS_ORIGIN = 'https://atomquest.vercel.app, http://localhost:5173/'
    try {
      const allowed = (origin: string) => app.call('GET', '/health', undefined, undefined, { origin }).then((r) => r.headers.get('access-control-allow-origin'))
      assert.equal(await allowed('http://localhost:5173'), 'http://localhost:5173')
      assert.equal(await allowed('https://atomquest.vercel.app'), 'https://atomquest.vercel.app')
      assert.equal(await allowed('https://evil.example'), 'https://atomquest.vercel.app')
      const preflight = await app.call('OPTIONS', '/products', undefined, undefined, { origin: 'http://localhost:5173' })
      assert.equal(preflight.headers.get('access-control-allow-origin'), 'http://localhost:5173')
    } finally {
      delete process.env.CORS_ORIGIN
    }
  })
  test('health check', async () => {
    assert.deepEqual(await app.ok('GET', '/health'), { ok: 1 })
  })
})

describe('auth', () => {
  test('duplicate signup email is 409 and leaves no orphan workspace', async () => {
    const { email } = await app.workspace(0)
    const orgs = async () => Number((await app.db.query(`SELECT count(*) AS n FROM orgs WHERE name = 'Dup Org'`)).rows[0].n)
    const before = await orgs()
    const r = await app.call('POST', '/auth/signup', undefined, { org_name: 'Dup Org', name: 'X', email: email.toUpperCase(), password: 'password123' })
    assert.equal(r.status, 409)
    assert.equal(await orgs(), before)
  })
  test('signup validation', async () => {
    const base = { org_name: 'O', name: 'N', email: 'v@test.co', password: 'password123' }
    assert.equal((await app.call('POST', '/auth/signup', undefined, { ...base, password: 'short' })).status, 400)
    assert.equal((await app.call('POST', '/auth/signup', undefined, { ...base, email: undefined })).status, 400)
    assert.equal((await app.call('POST', '/auth/signup', undefined, { ...base, name: 42 })).status, 400)
  })
  test('login is case-insensitive and does not reveal which part was wrong', async () => {
    const { email } = await app.workspace(0)
    assert.ok((await app.ok('POST', '/auth/login', undefined, { email: email.toUpperCase(), password: 'password123' })).token)
    const wrongPass = await app.call('POST', '/auth/login', undefined, { email, password: 'wrong-password' })
    const noUser = await app.call('POST', '/auth/login', undefined, { email: 'ghost@test.co', password: 'password123' })
    assert.deepEqual([wrongPass.status, noUser.status], [401, 401])
    assert.equal(wrongPass.data.error, noUser.data.error)
  })
  test('bad, expired and missing tokens are 401', async () => {
    const { token } = await app.workspace(0)
    const session = JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString())
    const expired = signToken(session, SECRET, -1)
    const otherSecret = signToken(session, 'y'.repeat(32))
    for (const t of ['garbage', 'a.b', '.', expired, otherSecret])
      assert.equal((await app.call('GET', '/me', t)).status, 401, `token ${t.slice(0, 20)}`)
    assert.equal((await app.call('GET', '/me', undefined, undefined, { authorization: token })).status, 401) // no "Bearer "
  })
})

describe('RBAC', () => {
  test('each role is held to its permissions', async () => {
    const w = await app.workspace()
    const order = { warehouse_id: w.wh.id, lines: [{ product_id: w.product.id, qty: 1 }] }
    const [admin, warehouse, support, finance, viewer] = await Promise.all(['admin', 'warehouse', 'support', 'finance', 'viewer'].map(w.addUser))

    assert.equal((await app.call('POST', '/users', admin, { email: 'o2@test.co', name: 'O', password: 'password123', role: 'owner' })).status, 403)
    assert.equal((await app.call('POST', '/users', w.token, { email: 'r@test.co', name: 'R', password: 'password123', role: 'superuser' })).status, 400)
    assert.equal((await app.call('GET', '/users', viewer)).status, 403)

    assert.equal((await app.call('POST', '/orders', warehouse, order)).status, 403)
    const o = await app.ok('POST', '/orders', support, order)
    assert.equal((await app.call('POST', `/orders/${o.id}/fulfil`, support)).status, 403)
    await app.ok('POST', `/orders/${o.id}/fulfil`, warehouse)

    assert.equal((await app.call('POST', '/stock/adjust', support, { product_id: w.product.id, warehouse_id: w.wh.id, delta: 1 })).status, 403)
    const sup = await app.ok('POST', '/suppliers', finance, { name: 'S' })
    const po = await app.ok('POST', '/purchase-orders', finance, { supplier_id: sup.id, warehouse_id: w.wh.id, lines: [{ product_id: w.product.id, qty: 1 }] })
    assert.equal((await app.call('POST', `/purchase-orders/${po.id}/receive`, finance)).status, 403)
    await app.ok('POST', `/purchase-orders/${po.id}/receive`, warehouse)

    assert.equal((await app.call('POST', '/integrations/shopify', support, { shop_domain: 'x', secret: 'y', warehouse_id: w.wh.id })).status, 403)
  })
})

describe('input validation', () => {
  test('bad order lines are rejected', async () => {
    const w = await app.workspace()
    for (const lines of [[], undefined, 'x', [{ product_id: w.product.id, qty: 0 }], [{ product_id: w.product.id, qty: 1.5 }],
      [{ product_id: w.product.id, qty: -1 }], [{ product_id: w.product.id, qty: '3' }], [{ product_id: w.product.id, qty: 1, unit_price: -5 }]])
      assert.equal((await app.call('POST', '/orders', w.token, { warehouse_id: w.wh.id, lines })).status, 400, JSON.stringify(lines))
    assert.equal((await w.product0()).reserved, 0)
  })
  test('bad stock adjustments are rejected', async () => {
    const w = await app.workspace(5)
    for (const delta of [0, 1.5, '3', undefined, -6])
      assert.equal((await app.call('POST', '/stock/adjust', w.token, { product_id: w.product.id, warehouse_id: w.wh.id, delta })).status, 400, String(delta))
    assert.equal((await w.product0()).on_hand, 5)
  })
  test('bad product fields are rejected', async () => {
    const w = await app.workspace(0)
    assert.equal((await app.call('POST', '/products', w.token, { sku: 'N', name: 'N', cost_price: -1 })).status, 400)
    assert.equal((await app.call('POST', '/products', w.token, { sku: 123, name: 'N' })).status, 400)
    assert.equal((await app.call('POST', '/products', w.token, { sku: 'L', name: 'x'.repeat(501) })).status, 400)
    assert.equal((await app.call('PATCH', `/products/${w.product.id}`, w.token, { sell_price: -1 })).status, 400)
  })
  test('malformed ids never cause a 500', async () => {
    const w = await app.workspace(0)
    for (const path of ['/orders/not-a-uuid', '/purchase-orders/1', '/stock/movements?product_id=zzz'])
      assert.ok((await app.call('GET', path, w.token)).status < 500, path)
    assert.ok((await app.call('POST', '/orders/not-a-uuid/fulfil', w.token)).status < 500)
    assert.ok((await app.call('PATCH', '/products/not-a-uuid', w.token, { name: 'x' })).status < 500)
  })
})

describe('catalog', () => {
  test('PATCH updates only the given fields', async () => {
    const w = await app.workspace(0)
    const p = await app.ok('PATCH', `/products/${w.product.id}`, w.token, { sell_price: 30 })
    assert.deepEqual([p.name, Number(p.cost_price), Number(p.sell_price), p.reorder_point], ['Widget', 10, 30, 2])
  })
  test('SKUs are unique per workspace, not globally', async () => {
    const a = await app.workspace(0)
    const b = await app.workspace(0)
    assert.equal(a.product.sku, b.product.sku)
    assert.equal((await app.call('PATCH', `/products/${a.product.id}`, b.token, { name: 'hijack' })).status, 404)
  })
  test('stock across warehouses adds up and the ledger reconciles', async () => {
    const w = await app.workspace(4)
    const wh2 = await app.ok('POST', '/warehouses', w.token, { name: 'Second', code: 'SEC' })
    await app.ok('POST', '/stock/adjust', w.token, { product_id: w.product.id, warehouse_id: wh2.id, delta: 6 })
    assert.equal((await w.product0()).on_hand, 10)
    assert.equal((await app.ok('GET', '/stock', w.token)).length, 2)
    const moves = await app.ok('GET', `/stock/movements?product_id=${w.product.id}`, w.token)
    assert.equal(moves.reduce((s: number, m: any) => s + m.qty, 0), 10)
  })
})

describe('orders', () => {
  test('repeated lines for one product cannot oversell', async () => {
    const w = await app.workspace(5)
    const lines = [{ product_id: w.product.id, qty: 3 }, { sku: 'SKU-1', qty: 3 }]
    assert.equal((await app.call('POST', '/orders', w.token, { warehouse_id: w.wh.id, lines })).status, 409)
    assert.equal((await w.product0()).reserved, 0)
    assert.equal((await app.ok('GET', '/orders', w.token)).length, 0) // rolled back, no empty order left behind
  })
  test('stock in another warehouse does not count', async () => {
    const w = await app.workspace(5)
    const wh2 = await app.ok('POST', '/warehouses', w.token, { name: 'Empty', code: 'EMP' })
    assert.equal((await app.call('POST', '/orders', w.token, { warehouse_id: wh2.id, lines: [{ product_id: w.product.id, qty: 1 }] })).status, 409)
  })
  test('ids from another workspace are 404', async () => {
    const a = await app.workspace()
    const b = await app.workspace()
    const cust = await app.ok('POST', '/customers', b.token, { email: 'c@test.co' })
    const line = [{ product_id: a.product.id, qty: 1 }]
    assert.equal((await app.call('POST', '/orders', a.token, { warehouse_id: a.wh.id, customer_id: cust.id, lines: line })).status, 404)
    assert.equal((await app.call('POST', '/orders', a.token, { warehouse_id: b.wh.id, lines: line })).status, 404)
    assert.equal((await app.call('POST', '/orders', a.token, { warehouse_id: a.wh.id, lines: [{ product_id: b.product.id, qty: 1 }] })).status, 404)
  })
  test('status transitions only go the allowed way', async () => {
    const w = await app.workspace()
    const order = { warehouse_id: w.wh.id, lines: [{ product_id: w.product.id, qty: 2, unit_price: 19.99 }] }
    const o = await app.ok('POST', '/orders', w.token, order)
    assert.equal(Number(o.total), 39.98)
    assert.equal((await app.call('POST', `/orders/${o.id}/return`, w.token)).status, 409) // pending can't be returned
    await app.ok('POST', `/orders/${o.id}/fulfil`, w.token)
    for (const action of ['fulfil', 'cancel'])
      assert.equal((await app.call('POST', `/orders/${o.id}/${action}`, w.token)).status, 409, action)
    await app.ok('POST', `/orders/${o.id}/return`, w.token)
    assert.equal((await app.call('POST', `/orders/${o.id}/return`, w.token)).status, 409) // no double return
    assert.deepEqual([(await w.product0()).on_hand, (await w.product0()).reserved], [10, 0])
  })
  test('list filters by status and numbers increase', async () => {
    const w = await app.workspace()
    const order = { warehouse_id: w.wh.id, lines: [{ product_id: w.product.id, qty: 1 }] }
    const o1 = await app.ok('POST', '/orders', w.token, order)
    const o2 = await app.ok('POST', '/orders', w.token, order)
    await app.ok('POST', `/orders/${o1.id}/cancel`, w.token)
    assert.ok(Number(o2.number) > Number(o1.number))
    assert.deepEqual((await app.ok('GET', '/orders?status=pending', w.token)).map((o: any) => o.id), [o2.id])
  })
})

describe('purchasing', () => {
  test('a cancelled PO cannot be received', async () => {
    const w = await app.workspace(0)
    const sup = await app.ok('POST', '/suppliers', w.token, { name: 'S' })
    const po = await app.ok('POST', '/purchase-orders', w.token, { supplier_id: sup.id, warehouse_id: w.wh.id, lines: [{ product_id: w.product.id, qty: 5 }] })
    const detail = await app.ok('GET', `/purchase-orders/${po.id}`, w.token)
    assert.deepEqual([detail.lines.length, Number(detail.lines[0].unit_cost)], [1, 10]) // defaults to product cost
    await app.ok('POST', `/purchase-orders/${po.id}/cancel`, w.token)
    assert.equal((await app.call('POST', `/purchase-orders/${po.id}/receive`, w.token)).status, 409)
    assert.equal((await w.product0()).on_hand, 0)
  })
  test('a PO with a foreign product is rejected whole', async () => {
    const a = await app.workspace(0)
    const b = await app.workspace(0)
    const sup = await app.ok('POST', '/suppliers', a.token, { name: 'S' })
    const lines = [{ product_id: a.product.id, qty: 1 }, { product_id: b.product.id, qty: 1 }]
    assert.equal((await app.call('POST', '/purchase-orders', a.token, { supplier_id: sup.id, warehouse_id: a.wh.id, lines })).status, 404)
    assert.equal((await app.ok('GET', '/purchase-orders', a.token)).length, 0)
  })
})

describe('dashboard & AI', () => {
  test('low stock shows up in KPIs and reorder suggestions', async () => {
    const w = await app.workspace(1) // reorder point is 2
    assert.equal((await app.ok('GET', '/dashboard', w.token)).low_stock_skus, 1)
    const [s] = await app.ok('GET', '/ai/reorder-suggestions', w.token)
    assert.equal(s.sku, 'SKU-1')
    assert.equal((await app.call('POST', '/ai/ask', w.token, {})).status, 400)
  })
})

describe('Ask ATOMQUEST', () => {
  test('the model sees open purchase orders and the answer rules', async () => {
    let system = '', prompt = ''
    const ai = await startApp({ ask: async (s, p) => ((system = s), (prompt = p), 'ok') })
    const snapshot = () => JSON.parse(prompt.match(/<snapshot>\n(.*)\n<\/snapshot>/s)![1])
    try {
      const w = await ai.workspace(1)
      const sup = await ai.ok('POST', '/suppliers', w.token, { name: 'Assam Estates' })
      await ai.ok('POST', '/purchase-orders', w.token, { supplier_id: sup.id, warehouse_id: w.wh.id, expected_at: '2026-12-20', lines: [{ product_id: w.product.id, qty: 40 }] })
      await ai.ok('POST', '/ai/ask', w.token, { question: 'What should I reorder?' })
      assert.deepEqual(snapshot().open_purchase_orders, [{ supplier: 'Assam Estates', expected_at: '2026-12-20', sku: 'SKU-1', qty: 40 }])
      assert.equal((await ai.ok('GET', '/purchase-orders', w.token))[0].expected_at, '2026-12-20') // a date, not a server-local timestamp
      assert.equal(snapshot().reorder_suggestions[0].sku, 'SKU-1')
      assert.match(system, /no currency symbol/)
      assert.match(prompt, /Question: What should I reorder\?$/)
      await ai.ok('POST', '/orders', w.token, { warehouse_id: w.wh.id, lines: [{ product_id: w.product.id, qty: 1 }] })
      await ai.ok('POST', '/ai/ask', w.token, { question: 'How is revenue trending?' })
      const weeks = snapshot().revenue_by_week
      assert.deepEqual([weeks.length, weeks[0].revenue, weeks[0].orders], [1, 25, 1])
    } finally {
      await ai.close()
    }
  })
})

describe('Shopify webhook', () => {
  const shop = async (stock = 5) => {
    const w = await app.workspace(stock)
    const domain = `shop-${crypto.randomUUID()}.myshopify.com`
    await app.ok('POST', '/integrations/shopify', w.token, { shop_domain: domain, secret: 'shh', warehouse_id: w.wh.id })
    const send = (order: object, secret = 'shh') => {
      const payload = JSON.stringify(order)
      return app.call('POST', '/webhooks/shopify/orders-create', undefined, payload, {
        'x-shopify-shop-domain': domain, 'x-shopify-hmac-sha256': createHmac('sha256', secret).update(payload).digest('base64'),
      })
    }
    return { ...w, domain, send }
  }

  test('unknown shop, missing or wrong signature are 401', async () => {
    const s = await shop()
    assert.equal((await s.send({ id: 1 }, 'wrong')).status, 401)
    assert.equal((await app.call('POST', '/webhooks/shopify/orders-create', undefined, '{}', { 'x-shopify-shop-domain': s.domain })).status, 401)
    assert.equal((await app.call('POST', '/webhooks/shopify/orders-create', undefined, '{}', { 'x-shopify-shop-domain': 'nobody.myshopify.com', 'x-shopify-hmac-sha256': 'x' })).status, 401)
  })
  test('a shop can only be connected to one workspace', async () => {
    const s = await shop()
    const other = await app.workspace(0)
    assert.equal((await app.call('POST', '/integrations/shopify', other.token, { shop_domain: s.domain.toUpperCase(), secret: 'x', warehouse_id: other.wh.id })).status, 409)
  })
  test('orders it cannot take are acknowledged and leave no trace', async () => {
    const s = await shop(2)
    for (const [id, line_items] of [[1, [{ sku: 'NOPE', quantity: 1, price: '1' }]], [2, [{ sku: 'SKU-1', quantity: 5, price: '1' }]],
      [3, []], [4, [{ sku: 'SKU-1', quantity: 0, price: '1' }]], [5, [{ sku: 'SKU-1', quantity: 1, price: 'abc' }]]] as const) {
      const r = await s.send({ id, line_items })
      assert.equal(r.status, 200, `order ${id}: ${JSON.stringify(r.data)}`) // non-2xx makes Shopify retry for 48h
      assert.equal(r.data.ok, false, `order ${id}: ${JSON.stringify(r.data)}`)
    }
    assert.equal((await app.ok('GET', '/orders', s.token)).length, 0)
    assert.equal((await s.product0()).reserved, 0)
  })
})

describe('demo seed', () => {
  test('builds a usable workspace once', async () => {
    assert.equal(await seedDemo(app.db, SECRET), 'created')
    assert.equal(await seedDemo(app.db, SECRET), 'exists')
    const { token } = await app.ok('POST', '/auth/login', undefined, DEMO)
    const [products, dash, orders, suggestions] = await Promise.all(
      ['/products', '/dashboard', '/orders', '/ai/reorder-suggestions'].map((path) => app.ok('GET', path, token)))
    assert.equal(products.length, 8)
    assert.ok(dash.orders_30d > 50 && dash.revenue_30d > 0 && dash.pending_orders > 0, JSON.stringify(dash))
    assert.ok(new Set(orders.map((o: any) => o.status)).size >= 3)
    assert.ok(suggestions.length >= 1)
    for (const p of products) {
      const moves = await app.ok('GET', `/stock/movements?product_id=${p.id}`, token)
      assert.equal(moves.reduce((s: number, m: any) => s + m.qty, 0), p.on_hand, p.sku)
    }
  })
})

describe('concurrency (real Postgres)', { skip: !process.env.TEST_DATABASE_URL && 'set TEST_DATABASE_URL to run' }, () => {
  test('parallel orders for the last units never oversell', async () => {
    const pg = await startApp({ url: process.env.TEST_DATABASE_URL })
    try {
      const w = await pg.workspace(3)
      const results = await Promise.all(Array.from({ length: 8 }, () =>
        pg.call('POST', '/orders', w.token, { warehouse_id: w.wh.id, lines: [{ product_id: w.product.id, qty: 1 }] })))
      assert.deepEqual(results.map((r) => r.status).sort(), [201, 201, 201, 409, 409, 409, 409, 409])
      assert.deepEqual([(await w.product0()).reserved, (await w.product0()).available], [3, 0])
    } finally {
      await pg.close()
    }
  })
})
