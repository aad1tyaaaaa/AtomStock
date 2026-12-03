import { hashPassword, ROLES, signToken, verifyPassword, verifyShopifyHmac } from './auth.ts'
import type { Queryable } from './db.ts'
import { suggestReorders } from './ai.ts'
import { HttpError, type Route } from './server.ts'

// ---------- input helpers (trust boundary: every request body passes through these) ----------

function str(body: any, key: string, optional = false): string {
  const v = body?.[key]
  if (v === undefined || v === null || v === '') {
    if (optional) return ''
    throw new HttpError(400, `${key} is required`)
  }
  if (typeof v !== 'string' || v.length > 500) throw new HttpError(400, `${key} must be a string`)
  return v.trim()
}

function num(body: any, key: string, fallback?: number, { int = false, min = 0 } = {}): number {
  const v = body?.[key] ?? fallback
  if (typeof v !== 'number' || !Number.isFinite(v) || (int && !Number.isInteger(v)) || v < min)
    throw new HttpError(400, `${key} must be a ${int ? 'whole ' : ''}number >= ${min}`)
  return v
}

function lines(body: any): any[] {
  const v = body?.lines
  if (!Array.isArray(v) || v.length === 0 || v.length > 500) throw new HttpError(400, 'lines must be a non-empty array')
  return v
}

// Tenant isolation for ids that arrive in a body: the row must belong to the caller's org.
async function own(q: Queryable, table: string, id: unknown, orgId: string) {
  if (typeof id !== 'string') throw new HttpError(400, `${table} id is required`)
  const { rows } = await q.query(`SELECT * FROM ${table} WHERE id = $1 AND org_id = $2`, [id, orgId])
  if (!rows[0]) throw new HttpError(404, `${table} not found`)
  return rows[0]
}

// ---------- inventory core: every unit change goes through here ----------

type Movement = { reason: 'receipt' | 'sale' | 'adjustment' | 'return'; refType?: string; refId?: string; note?: string; userId?: string }

async function moveStock(q: Queryable, orgId: string, productId: string, warehouseId: string, onHand: number, reserved: number, movement?: Movement) {
  // Ensure the row, then apply the delta: CHECK (on_hand >= reserved) and (reserved >= 0) reject anything that would
  // break the invariants. (A single upsert would check the delta itself against the constraints.)
  await q.query(
    `INSERT INTO stock_levels (org_id, product_id, warehouse_id) VALUES ($1, $2, $3) ON CONFLICT (product_id, warehouse_id) DO NOTHING`,
    [orgId, productId, warehouseId],
  )
  await q.query(
    'UPDATE stock_levels SET on_hand = on_hand + $3, reserved = reserved + $4 WHERE product_id = $1 AND warehouse_id = $2',
    [productId, warehouseId, onHand, reserved],
  )
  if (movement && onHand !== 0)
    await q.query(
      `INSERT INTO stock_movements (org_id, product_id, warehouse_id, qty, reason, ref_type, ref_id, note, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [orgId, productId, warehouseId, onHand, movement.reason, movement.refType ?? null, movement.refId ?? null, movement.note ?? null, movement.userId ?? null],
    )
}

type OrderInput = {
  channel: string
  externalId: string | null
  customer: { email: string; name?: string } | null
  customerId: string | null
  warehouseId: string
  lines: { productId?: string; sku?: string; qty: number; unitPrice?: number }[]
}

// Shared by POST /orders and the Shopify webhook. Reserves stock; fails (409) if any line is short.
async function createOrder(q: Queryable, orgId: string, input: OrderInput) {
  if (!input.lines.length) throw new HttpError(400, 'order has no lines')
  await own(q, 'warehouses', input.warehouseId, orgId)
  let customerId = input.customerId
  if (customerId) await own(q, 'customers', customerId, orgId)
  else if (input.customer?.email) {
    const { rows } = await q.query(
      `INSERT INTO customers (org_id, email, name) VALUES ($1, lower($2), $3)
       ON CONFLICT (org_id, email) DO UPDATE SET name = coalesce(EXCLUDED.name, customers.name) RETURNING id`,
      [orgId, input.customer.email, input.customer.name ?? null],
    )
    customerId = rows[0].id
  }

  const resolved = []
  for (const line of input.lines) {
    // POST /orders validates in orderLines(); webhooks arrive raw, so check here too (NaN is a valid Postgres numeric).
    if (!Number.isInteger(line.qty) || line.qty < 1) throw new HttpError(400, 'line qty must be a whole number >= 1')
    if (line.unitPrice !== undefined && !(Number.isFinite(line.unitPrice) && line.unitPrice >= 0)) throw new HttpError(400, 'line unit price is invalid')
    const { rows } = await q.query(
      line.productId
        ? 'SELECT id, sku, sell_price FROM products WHERE org_id = $1 AND id = $2'
        : 'SELECT id, sku, sell_price FROM products WHERE org_id = $1 AND sku = $2',
      [orgId, line.productId ?? line.sku],
    )
    if (!rows[0]) throw new HttpError(404, `product ${line.productId ?? line.sku} not found`)
    resolved.push({ product: rows[0], qty: line.qty, unitPrice: line.unitPrice ?? Number(rows[0].sell_price) })
  }

  const total = resolved.reduce((sum, l) => sum + l.qty * l.unitPrice, 0)
  const { rows } = await q.query(
    `INSERT INTO orders (org_id, channel, external_id, customer_id, warehouse_id, total)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [orgId, input.channel, input.externalId, customerId, input.warehouseId, total.toFixed(2)],
  )
  const order = rows[0]
  for (const l of resolved) {
    const stock = await q.query(
      'SELECT on_hand - reserved AS available FROM stock_levels WHERE product_id = $1 AND warehouse_id = $2 FOR UPDATE',
      [l.product.id, input.warehouseId],
    )
    if ((stock.rows[0]?.available ?? 0) < l.qty) throw new HttpError(409, `insufficient stock for ${l.product.sku}`)
    await q.query('INSERT INTO order_lines (order_id, product_id, qty, unit_price) VALUES ($1, $2, $3, $4)', [order.id, l.product.id, l.qty, l.unitPrice])
    await moveStock(q, orgId, l.product.id, input.warehouseId, 0, l.qty)
  }
  return order
}

const orderLines = (body: any): OrderInput['lines'] =>
  lines(body).map((l) => ({
    productId: str(l, 'product_id', true) || undefined,
    sku: str(l, 'sku', true) || undefined,
    qty: num(l, 'qty', undefined, { int: true, min: 1 }),
    unitPrice: l.unit_price === undefined ? undefined : num(l, 'unit_price'),
  }))

// Moves an order between statuses atomically and applies its stock effect line by line.
function orderTransition(from: string, to: string, effect: (qty: number) => [onHand: number, reserved: number], reason?: Movement['reason']): Route['handler'] {
  return ({ db, session, params }) =>
    db.tx(async (q) => {
      const { rows } = await q.query(
        'UPDATE orders SET status = $1 WHERE id = $2 AND org_id = $3 AND status = $4 RETURNING *',
        [to, params.id, session.orgId, from],
      )
      if (!rows[0]) throw new HttpError(409, `order not found or not ${from}`)
      const order = rows[0]
      const { rows: items } = await q.query('SELECT product_id, qty FROM order_lines WHERE order_id = $1', [order.id])
      for (const item of items) {
        const [onHand, reserved] = effect(item.qty)
        await moveStock(q, session.orgId, item.product_id, order.warehouse_id, onHand, reserved,
          reason && { reason, refType: 'order', refId: order.id, userId: session.userId })
      }
      return order
    })
}

// ---------- reporting queries (dashboard + AI share them) ----------

export async function dashboard(q: Queryable, orgId: string) {
  const { rows } = await q.query(
    `SELECT
       (SELECT coalesce(sum(total), 0)::float8 FROM orders WHERE org_id = $1 AND status IN ('pending','fulfilled') AND created_at > now() - interval '30 days') AS revenue_30d,
       (SELECT count(*)::int FROM orders WHERE org_id = $1 AND status IN ('pending','fulfilled') AND created_at > now() - interval '30 days') AS orders_30d,
       (SELECT count(*)::int FROM orders WHERE org_id = $1 AND status = 'pending') AS pending_orders,
       (SELECT coalesce(sum(s.on_hand * p.cost_price), 0)::float8 FROM stock_levels s JOIN products p ON p.id = s.product_id WHERE s.org_id = $1) AS inventory_value,
       (SELECT count(*)::int FROM products p WHERE p.org_id = $1 AND
          (SELECT coalesce(sum(on_hand - reserved), 0) FROM stock_levels WHERE product_id = p.id) <= p.reorder_point) AS low_stock_skus`,
    [orgId],
  )
  const d = rows[0]
  return { ...d, aov: d.orders_30d ? Math.round((d.revenue_30d / d.orders_30d) * 100) / 100 : 0 }
}

export async function demandRows(q: Queryable, orgId: string) {
  const { rows } = await q.query(
    `SELECT p.id AS product_id, p.sku, p.name, p.reorder_point, p.lead_time_days, p.cost_price::float8 AS cost_price,
       coalesce((SELECT sum(on_hand - reserved) FROM stock_levels WHERE product_id = p.id), 0)::int AS available,
       coalesce(sum(l.qty) FILTER (WHERE o.created_at > now() - interval '28 days'), 0)::int AS sold_28d,
       coalesce(sum(l.qty) FILTER (WHERE o.created_at > now() - interval '7 days'), 0)::int AS sold_7d
     FROM products p
     LEFT JOIN order_lines l ON l.product_id = p.id
     LEFT JOIN orders o ON o.id = l.order_id AND o.status <> 'cancelled'
     WHERE p.org_id = $1
     GROUP BY p.id`,
    [orgId],
  )
  return rows
}

const ASK_SYSTEM = `You are the operations analyst inside ATOMQUEST, an ERP for e-commerce and D2C brands.
Answer the user's question using only the JSON business snapshot that comes with it.

How to answer:
- Start with one sentence that answers the question directly. Then add at most four short bullet points.
- Use only numbers, SKUs, names and dates that appear in the snapshot. Never estimate, extrapolate or invent figures.
- Money: plain numbers with thousands separators and no currency symbol or code (the snapshot has no currency).
- Dates: write them like "4 Dec 2026"; say "today" or "tomorrow" when the date is snapshot.today or the day after.
- revenue_by_week: the last week runs up to today, so it is partial. Don't call it a drop; compare complete weeks.
- Before recommending a reorder, check open_purchase_orders: stock already on order may cover it. Say so if it does.
- If the snapshot doesn't hold what is needed, say in one sentence what is missing.
- If the question has nothing to do with this business, reply: "I can only help with your stock, orders, purchasing and sales."

Format: plain text. You may use **bold** for SKUs and key numbers, and lines starting with "- " for bullets.
No headings, tables, emoji or other markdown.`

// ---------- routes ----------

export const routes: Route[] = [
  { method: 'GET', path: '/health', perm: 'public', handler: async ({ db }) => (await db.query('SELECT 1 AS ok')).rows[0] },

  // --- auth & users ---
  {
    method: 'POST', path: '/auth/signup', perm: 'public', status: 201,
    handler: ({ db, body, config }) => {
      const orgName = str(body, 'org_name'), name = str(body, 'name'), email = str(body, 'email').toLowerCase()
      const password = str(body, 'password')
      if (password.length < 8) throw new HttpError(400, 'password must be at least 8 characters')
      return db.tx(async (q) => {
        const org = (await q.query('INSERT INTO orgs (name) VALUES ($1) RETURNING *', [orgName])).rows[0]
        const user = (await q.query(
          `INSERT INTO users (org_id, email, name, password_hash, role) VALUES ($1, $2, $3, $4, 'owner') RETURNING id, email, name, role`,
          [org.id, email, name, hashPassword(password)],
        )).rows[0]
        return { org, user, token: signToken({ userId: user.id, orgId: org.id, role: 'owner' }, config.tokenSecret) }
      })
    },
  },
  {
    method: 'POST', path: '/auth/login', perm: 'public',
    handler: async ({ db, body, config }) => {
      const { rows } = await db.query('SELECT * FROM users WHERE email = $1', [str(body, 'email').toLowerCase()])
      const user = rows[0]
      if (!user || !verifyPassword(str(body, 'password'), user.password_hash)) throw new HttpError(401, 'invalid email or password')
      return { token: signToken({ userId: user.id, orgId: user.org_id, role: user.role }, config.tokenSecret) }
    },
  },
  {
    method: 'GET', path: '/me', perm: 'read',
    handler: async ({ db, session }) =>
      (await db.query(
        'SELECT u.id, u.email, u.name, u.role, o.id AS org_id, o.name AS org_name, o.plan FROM users u JOIN orgs o ON o.id = u.org_id WHERE u.id = $1',
        [session.userId],
      )).rows[0],
  },
  {
    method: 'GET', path: '/users', perm: 'users:write',
    handler: async ({ db, session }) =>
      (await db.query('SELECT id, email, name, role, created_at FROM users WHERE org_id = $1 ORDER BY created_at', [session.orgId])).rows,
  },
  {
    method: 'POST', path: '/users', perm: 'users:write', status: 201,
    handler: async ({ db, session, body }) => {
      const role = str(body, 'role')
      if (!(ROLES as readonly string[]).includes(role)) throw new HttpError(400, `role must be one of ${ROLES.join(', ')}`)
      if (role === 'owner' && session.role !== 'owner') throw new HttpError(403, 'only an owner can add owners')
      const password = str(body, 'password')
      if (password.length < 8) throw new HttpError(400, 'password must be at least 8 characters')
      const { rows } = await db.query(
        'INSERT INTO users (org_id, email, name, password_hash, role) VALUES ($1, $2, $3, $4, $5) RETURNING id, email, name, role',
        [session.orgId, str(body, 'email').toLowerCase(), str(body, 'name'), hashPassword(password), role],
      )
      return rows[0]
    },
  },

  // --- catalog ---
  {
    method: 'GET', path: '/products', perm: 'read',
    handler: async ({ db, session }) =>
      (await db.query(
        `SELECT p.*, coalesce(sum(s.on_hand), 0)::int AS on_hand, coalesce(sum(s.reserved), 0)::int AS reserved,
           coalesce(sum(s.on_hand - s.reserved), 0)::int AS available
         FROM products p LEFT JOIN stock_levels s ON s.product_id = p.id
         WHERE p.org_id = $1 GROUP BY p.id ORDER BY p.sku`,
        [session.orgId],
      )).rows,
  },
  {
    method: 'POST', path: '/products', perm: 'catalog:write', status: 201,
    handler: async ({ db, session, body }) =>
      (await db.query(
        `INSERT INTO products (org_id, sku, name, category, cost_price, sell_price, reorder_point, lead_time_days)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
        [session.orgId, str(body, 'sku'), str(body, 'name'), str(body, 'category', true) || null, num(body, 'cost_price', 0),
          num(body, 'sell_price', 0), num(body, 'reorder_point', 0, { int: true }), num(body, 'lead_time_days', 14, { int: true })],
      )).rows[0],
  },
  {
    method: 'PATCH', path: '/products/:id', perm: 'catalog:write',
    handler: async ({ db, session, params, body }) => {
      const product = await own(db, 'products', params.id, session.orgId)
      const { rows } = await db.query(
        `UPDATE products SET name = $1, category = $2, cost_price = $3, sell_price = $4, reorder_point = $5, lead_time_days = $6
         WHERE id = $7 AND org_id = $8 RETURNING *`,
        [str(body, 'name', true) || product.name, str(body, 'category', true) || product.category,
          num(body, 'cost_price', Number(product.cost_price)), num(body, 'sell_price', Number(product.sell_price)),
          num(body, 'reorder_point', product.reorder_point, { int: true }), num(body, 'lead_time_days', product.lead_time_days, { int: true }),
          params.id, session.orgId],
      )
      return rows[0]
    },
  },
  {
    method: 'GET', path: '/warehouses', perm: 'read',
    handler: async ({ db, session }) => (await db.query('SELECT * FROM warehouses WHERE org_id = $1 ORDER BY code', [session.orgId])).rows,
  },
  {
    method: 'POST', path: '/warehouses', perm: 'warehouses:write', status: 201,
    handler: async ({ db, session, body }) =>
      (await db.query('INSERT INTO warehouses (org_id, name, code) VALUES ($1, $2, $3) RETURNING *', [session.orgId, str(body, 'name'), str(body, 'code')])).rows[0],
  },

  // --- inventory ---
  {
    method: 'GET', path: '/stock', perm: 'read',
    handler: async ({ db, session }) =>
      (await db.query(
        `SELECT s.product_id, p.sku, p.name, s.warehouse_id, w.code AS warehouse, s.on_hand, s.reserved, s.on_hand - s.reserved AS available
         FROM stock_levels s JOIN products p ON p.id = s.product_id JOIN warehouses w ON w.id = s.warehouse_id
         WHERE s.org_id = $1 ORDER BY p.sku, w.code`,
        [session.orgId],
      )).rows,
  },
  {
    method: 'POST', path: '/stock/adjust', perm: 'stock:adjust',
    handler: ({ db, session, body }) =>
      db.tx(async (q) => {
        const product = await own(q, 'products', body.product_id, session.orgId)
        const warehouse = await own(q, 'warehouses', body.warehouse_id, session.orgId)
        const delta = body.delta
        if (!Number.isInteger(delta) || delta === 0) throw new HttpError(400, 'delta must be a non-zero whole number')
        await moveStock(q, session.orgId, product.id, warehouse.id, delta, 0,
          { reason: 'adjustment', note: str(body, 'note', true) || undefined, userId: session.userId })
        return (await q.query('SELECT * FROM stock_levels WHERE product_id = $1 AND warehouse_id = $2', [product.id, warehouse.id])).rows[0]
      }),
  },
  {
    method: 'GET', path: '/stock/movements', perm: 'read',
    handler: async ({ db, session, url }) =>
      (await db.query(
        `SELECT m.*, p.sku FROM stock_movements m JOIN products p ON p.id = m.product_id
         WHERE m.org_id = $1 AND ($2::uuid IS NULL OR m.product_id = $2) ORDER BY m.created_at DESC LIMIT 200`,
        [session.orgId, url.searchParams.get('product_id')],
      )).rows,
  },

  // --- customers ---
  {
    method: 'GET', path: '/customers', perm: 'read',
    handler: async ({ db, session }) =>
      (await db.query(
        `SELECT c.*, count(o.id)::int AS orders, coalesce(sum(o.total) FILTER (WHERE o.status IN ('pending','fulfilled')), 0)::float8 AS lifetime_value
         FROM customers c LEFT JOIN orders o ON o.customer_id = c.id
         WHERE c.org_id = $1 GROUP BY c.id ORDER BY lifetime_value DESC LIMIT 500`,
        [session.orgId],
      )).rows,
  },
  {
    method: 'POST', path: '/customers', perm: 'customers:write', status: 201,
    handler: async ({ db, session, body }) =>
      (await db.query('INSERT INTO customers (org_id, email, name, phone) VALUES ($1, lower($2), $3, $4) RETURNING *',
        [session.orgId, str(body, 'email'), str(body, 'name', true) || null, str(body, 'phone', true) || null])).rows[0],
  },

  // --- orders ---
  {
    method: 'GET', path: '/orders', perm: 'read',
    handler: async ({ db, session, url }) =>
      (await db.query(
        `SELECT o.*, c.email AS customer_email FROM orders o LEFT JOIN customers c ON c.id = o.customer_id
         WHERE o.org_id = $1 AND ($2::text IS NULL OR o.status = $2) ORDER BY o.created_at DESC LIMIT 200`,
        [session.orgId, url.searchParams.get('status')],
      )).rows,
  },
  {
    method: 'GET', path: '/orders/:id', perm: 'read',
    handler: async ({ db, session, params }) => {
      const order = await own(db, 'orders', params.id, session.orgId)
      const { rows } = await db.query(
        'SELECT l.*, p.sku, p.name FROM order_lines l JOIN products p ON p.id = l.product_id WHERE l.order_id = $1', [order.id])
      return { ...order, lines: rows }
    },
  },
  {
    method: 'POST', path: '/orders', perm: 'orders:write', status: 201,
    handler: ({ db, session, body }) =>
      db.tx((q) =>
        createOrder(q, session.orgId, {
          channel: str(body, 'channel', true) || 'manual',
          externalId: str(body, 'external_id', true) || null,
          customerId: str(body, 'customer_id', true) || null,
          customer: body.customer?.email ? { email: str(body.customer, 'email'), name: str(body.customer, 'name', true) || undefined } : null,
          warehouseId: str(body, 'warehouse_id'),
          lines: orderLines(body),
        }),
      ),
  },
  { method: 'POST', path: '/orders/:id/fulfil', perm: 'orders:fulfil', handler: orderTransition('pending', 'fulfilled', (n) => [-n, -n], 'sale') },
  { method: 'POST', path: '/orders/:id/cancel', perm: 'orders:write', handler: orderTransition('pending', 'cancelled', (n) => [0, -n]) },
  { method: 'POST', path: '/orders/:id/return', perm: 'orders:write', handler: orderTransition('fulfilled', 'returned', (n) => [n, 0], 'return') },

  // --- purchasing ---
  {
    method: 'GET', path: '/suppliers', perm: 'read',
    handler: async ({ db, session }) => (await db.query('SELECT * FROM suppliers WHERE org_id = $1 ORDER BY name', [session.orgId])).rows,
  },
  {
    method: 'POST', path: '/suppliers', perm: 'purchasing:write', status: 201,
    handler: async ({ db, session, body }) =>
      (await db.query('INSERT INTO suppliers (org_id, name, email, lead_time_days) VALUES ($1, $2, $3, $4) RETURNING *',
        [session.orgId, str(body, 'name'), str(body, 'email', true) || null, num(body, 'lead_time_days', 14, { int: true })])).rows[0],
  },
  {
    method: 'GET', path: '/purchase-orders', perm: 'read',
    handler: async ({ db, session }) =>
      (await db.query(
        `SELECT po.*, s.name AS supplier, (SELECT coalesce(sum(qty * unit_cost), 0)::float8 FROM po_lines WHERE po_id = po.id) AS total
         FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id WHERE po.org_id = $1 ORDER BY po.created_at DESC LIMIT 200`,
        [session.orgId],
      )).rows,
  },
  {
    method: 'GET', path: '/purchase-orders/:id', perm: 'read',
    handler: async ({ db, session, params }) => {
      const po = await own(db, 'purchase_orders', params.id, session.orgId)
      const { rows } = await db.query('SELECT l.*, p.sku, p.name FROM po_lines l JOIN products p ON p.id = l.product_id WHERE l.po_id = $1', [po.id])
      return { ...po, lines: rows }
    },
  },
  {
    method: 'POST', path: '/purchase-orders', perm: 'purchasing:write', status: 201,
    handler: ({ db, session, body }) =>
      db.tx(async (q) => {
        await own(q, 'suppliers', body.supplier_id, session.orgId)
        await own(q, 'warehouses', body.warehouse_id, session.orgId)
        const items = lines(body)
        const po = (await q.query('INSERT INTO purchase_orders (org_id, supplier_id, warehouse_id, expected_at) VALUES ($1, $2, $3, $4) RETURNING *',
          [session.orgId, body.supplier_id, body.warehouse_id, str(body, 'expected_at', true) || null])).rows[0]
        for (const line of items) {
          const product = await own(q, 'products', line.product_id, session.orgId)
          await q.query('INSERT INTO po_lines (po_id, product_id, qty, unit_cost) VALUES ($1, $2, $3, $4)',
            [po.id, product.id, num(line, 'qty', undefined, { int: true, min: 1 }), num(line, 'unit_cost', Number(product.cost_price))])
        }
        return po
      }),
  },
  {
    method: 'POST', path: '/purchase-orders/:id/receive', perm: 'purchasing:receive',
    handler: ({ db, session, params }) =>
      db.tx(async (q) => {
        const { rows } = await q.query(
          `UPDATE purchase_orders SET status = 'received' WHERE id = $1 AND org_id = $2 AND status = 'open' RETURNING *`, [params.id, session.orgId])
        if (!rows[0]) throw new HttpError(409, 'purchase order not found or not open')
        const po = rows[0]
        const { rows: items } = await q.query('SELECT product_id, qty FROM po_lines WHERE po_id = $1', [po.id])
        for (const item of items)
          await moveStock(q, session.orgId, item.product_id, po.warehouse_id, item.qty, 0,
            { reason: 'receipt', refType: 'purchase_order', refId: po.id, userId: session.userId })
        return po
      }),
  },
  {
    method: 'POST', path: '/purchase-orders/:id/cancel', perm: 'purchasing:write',
    handler: async ({ db, session, params }) => {
      const { rows } = await db.query(
        `UPDATE purchase_orders SET status = 'cancelled' WHERE id = $1 AND org_id = $2 AND status = 'open' RETURNING *`, [params.id, session.orgId])
      if (!rows[0]) throw new HttpError(409, 'purchase order not found or not open')
      return rows[0]
    },
  },

  // --- dashboard & AI ---
  { method: 'GET', path: '/dashboard', perm: 'read', handler: ({ db, session }) => dashboard(db, session.orgId) },
  {
    method: 'GET', path: '/ai/reorder-suggestions', perm: 'read',
    handler: async ({ db, session }) => suggestReorders(await demandRows(db, session.orgId)),
  },
  {
    method: 'POST', path: '/ai/ask', perm: 'ai',
    handler: async ({ db, session, body, config }) => {
      const question = str(body, 'question')
      const rows = await demandRows(db, session.orgId)
      const { rows: incoming } = await db.query(
        `SELECT s.name AS supplier, po.expected_at, p.sku, l.qty
         FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id JOIN po_lines l ON l.po_id = po.id JOIN products p ON p.id = l.product_id
         WHERE po.org_id = $1 AND po.status = 'open' ORDER BY po.expected_at NULLS LAST LIMIT 50`,
        [session.orgId],
      )
      const { rows: weekly } = await db.query(
        `SELECT date_trunc('week', created_at)::date::text AS week_starting, sum(total)::float8 AS revenue, count(*)::int AS orders
         FROM orders WHERE org_id = $1 AND status IN ('pending','fulfilled') AND created_at > now() - interval '8 weeks'
         GROUP BY 1 ORDER BY 1`,
        [session.orgId],
      )
      const snapshot = {
        today: new Date().toISOString().slice(0, 10),
        kpis: await dashboard(db, session.orgId),
        revenue_by_week: weekly,
        open_purchase_orders: incoming,
        reorder_suggestions: suggestReorders(rows).slice(0, 20),
        top_sellers_28d: rows.filter((r) => r.sold_28d > 0).sort((a, b) => b.sold_28d - a.sold_28d).slice(0, 20)
          .map(({ sku, name, sold_28d, sold_7d, available }) => ({ sku, name, sold_28d, sold_7d, available })),
      }
      return { answer: await config.ask(ASK_SYSTEM, `<snapshot>\n${JSON.stringify(snapshot)}\n</snapshot>\n\nQuestion: ${question}`) }
    },
  },

  // --- integrations ---
  {
    method: 'POST', path: '/integrations/shopify', perm: 'integrations:write', status: 201,
    handler: async ({ db, session, body }) => {
      const warehouse = await own(db, 'warehouses', body.warehouse_id, session.orgId)
      const { rows } = await db.query(
        // ponytail: webhook secret stored in plaintext (needed for HMAC); encrypt with a KMS key before enterprise plans
        `INSERT INTO integrations (org_id, provider, shop_domain, secret, default_warehouse_id) VALUES ($1, 'shopify', lower($2), $3, $4)
         RETURNING id, provider, shop_domain, default_warehouse_id`,
        [session.orgId, str(body, 'shop_domain'), str(body, 'secret'), warehouse.id],
      )
      return rows[0]
    },
  },
  {
    // Shopify "orders/create" webhook. Always 200 once authenticated, so Shopify does not retry orders we can't take.
    method: 'POST', path: '/webhooks/shopify/orders-create', perm: 'public',
    handler: async ({ db, headers, raw, body }) => {
      const shop = String(headers['x-shopify-shop-domain'] ?? '').toLowerCase()
      const { rows } = await db.query(`SELECT * FROM integrations WHERE provider = 'shopify' AND shop_domain = $1`, [shop])
      const integration = rows[0]
      if (!integration || !verifyShopifyHmac(raw, headers['x-shopify-hmac-sha256'] as string | undefined, integration.secret))
        throw new HttpError(401, 'invalid webhook signature')
      const externalId = String(body.id ?? '')
      const exists = await db.query(`SELECT id FROM orders WHERE org_id = $1 AND channel = 'shopify' AND external_id = $2`, [integration.org_id, externalId])
      if (exists.rows[0]) return { ok: true, duplicate: true, order_id: exists.rows[0].id }
      try {
        const email = body.email ?? body.customer?.email
        const order = await db.tx((q) =>
          createOrder(q, integration.org_id, {
            channel: 'shopify',
            externalId,
            customerId: null,
            customer: email ? { email, name: [body.customer?.first_name, body.customer?.last_name].filter(Boolean).join(' ') || undefined } : null,
            warehouseId: integration.default_warehouse_id,
            lines: (body.line_items ?? []).map((l: any) => ({ sku: String(l.sku ?? ''), qty: Number(l.quantity), unitPrice: Number(l.price) })),
          }),
        )
        return { ok: true, order_id: order.id }
      } catch (err) {
        // ponytail: unknown SKU / short stock is dropped with a log; add a review queue + backorders in v1.1
        if (!(err instanceof HttpError)) throw err
        console.warn(`shopify order ${externalId} from ${shop} not imported: ${err.message}`)
        return { ok: false, error: err.message }
      }
    },
  },
]
