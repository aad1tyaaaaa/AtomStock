// `npm run seed`: a demo workspace with four weeks of history, so the console has something to show.
// Everything goes through the real API (validation, reservations, ledger); only order dates are backdated in SQL.
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { openDb, schema, type Db } from './db.ts'
import { createApp } from './server.ts'

export const DEMO = { email: 'demo@atomquest.app', password: 'atomquest-demo' }

const PRODUCTS = [
  // sku, name, category, cost, price, reorder point, lead days, opening stock, daily demand weight
  ['TEA-MSL-250', 'Masala Chai 250g', 'Tea', 180, 449, 40, 14, 400, 5],
  ['TEA-GRN-100', 'Kashmiri Kahwa 100g', 'Tea', 220, 549, 25, 21, 90, 4], // fast seller, thin stock: shows in reorders
  ['TEA-ASM-500', 'Assam Breakfast 500g', 'Tea', 260, 599, 30, 14, 300, 3],
  ['COF-FLT-250', 'Filter Coffee 250g', 'Coffee', 210, 499, 30, 10, 350, 4],
  ['COF-CBR-200', 'Cold Brew Bags (10)', 'Coffee', 150, 399, 20, 10, 25, 2], // nearly out
  ['ACC-MUG-01', 'Stoneware Mug', 'Accessories', 160, 449, 15, 30, 120, 1],
  ['ACC-INF-01', 'Steel Tea Infuser', 'Accessories', 60, 199, 20, 30, 200, 1],
  ['GFT-BOX-01', 'Festive Gift Box', 'Gifting', 520, 1299, 10, 21, 60, 1],
] as const

const CUSTOMERS = ['Aarav Shah', 'Diya Iyer', 'Kabir Mehta', 'Ananya Rao', 'Vihaan Gupta', 'Isha Nair', 'Arjun Verma',
  'Meera Pillai', 'Rohan Das', 'Sara Khan', 'Neel Joshi', 'Tara Menon', 'Dev Malhotra', 'Riya Kapoor']

// Seeded pseudo-random numbers, so every run builds the same demo.
function random(seed = 42) {
  return () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31)
}

export async function seedDemo(db: Db, tokenSecret: string): Promise<'created' | 'exists'> {
  if ((await db.query('SELECT 1 FROM users WHERE email = $1', [DEMO.email])).rows[0]) return 'exists'

  const server = createServer(createApp(db, { tokenSecret, ask: async () => '' })).listen(0)
  await once(server, 'listening')
  const base = `http://localhost:${(server.address() as AddressInfo).port}`
  let token = ''
  const api = async (path: string, body?: unknown) => {
    const res = await fetch(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const data = await res.json()
    if (!res.ok) throw Object.assign(Error(`${path}: ${data.error}`), { status: res.status })
    return data
  }

  try {
    token = (await api('/auth/signup', { org_name: 'Chai & Co (demo)', name: 'Demo Owner', ...DEMO })).token
    const bom = await api('/warehouses', { name: 'Mumbai Fulfilment', code: 'BOM' })
    const blr = await api('/warehouses', { name: 'Bengaluru 3PL', code: 'BLR' })
    const estates = await api('/suppliers', { name: 'Assam Estates Co-op', email: 'orders@assam-estates.example', lead_time_days: 14 })
    const roasters = await api('/suppliers', { name: 'Chikmagalur Roasters', email: 'sales@roasters.example', lead_time_days: 10 })

    const products = []
    for (const [sku, name, category, cost_price, sell_price, reorder_point, lead_time_days, stock, weight] of PRODUCTS) {
      const p = await api('/products', { sku, name, category, cost_price, sell_price, reorder_point, lead_time_days })
      products.push({ ...p, weight })
      // Opening stock arrives as received purchase orders: 80% Mumbai, the rest Bengaluru.
      const supplier = category === 'Coffee' ? roasters : estates
      for (const [wh, qty] of [[bom, Math.ceil(stock * 0.8)], [blr, Math.floor(stock * 0.2)]] as const) {
        if (!qty) continue
        const po = await api('/purchase-orders', { supplier_id: supplier.id, warehouse_id: wh.id, lines: [{ product_id: p.id, qty, unit_cost: cost_price }] })
        await api(`/purchase-orders/${po.id}/receive`, {})
      }
    }
    // One purchase order still on its way.
    await api('/purchase-orders', { supplier_id: estates.id, warehouse_id: bom.id, expected_at: new Date(Date.now() + 9 * 86_400_000).toISOString().slice(0, 10),
      lines: [{ product_id: products[1].id, qty: 120 }, { product_id: products[2].id, qty: 80 }] })

    // Four weeks of orders, busier lately. Older ones are fulfilled, a few cancelled or returned, the last two days pending.
    const rand = random()
    const pick = <T,>(list: readonly T[]) => list[Math.floor(rand() * list.length)]
    const weighted = products.flatMap((p) => Array(p.weight).fill(p))
    for (let day = 27; day >= 0; day--) {
      const count = 3 + Math.floor(rand() * (day < 7 ? 6 : 4))
      for (let i = 0; i < count; i++) {
        const name = pick(CUSTOMERS)
        const items = new Map<string, number>()
        for (let n = 1 + Math.floor(rand() * 2); n > 0; n--) {
          const p = pick(weighted)
          items.set(p.id, (items.get(p.id) ?? 0) + 1 + Math.floor(rand() * 2))
        }
        let order
        try {
          order = await api('/orders', {
            warehouse_id: rand() < 0.75 ? bom.id : blr.id,
            channel: rand() < 0.7 ? 'shopify' : 'manual',
            customer: { email: `${name.toLowerCase().replace(' ', '.')}@example.com`, name },
            lines: [...items].map(([product_id, qty]) => ({ product_id, qty })),
          })
        } catch (err) {
          if ((err as { status?: number }).status === 409) continue // that warehouse ran short: a real shop would miss it too
          throw err
        }
        await db.query(`UPDATE orders SET created_at = now() - make_interval(days => $2, mins => $3) WHERE id = $1`, [order.id, day, Math.floor(rand() * 600)])
        const roll = rand()
        if (day >= 2 && roll < 0.06) await api(`/orders/${order.id}/cancel`, {})
        else if (day >= 2) {
          await api(`/orders/${order.id}/fulfil`, {})
          if (roll > 0.97) await api(`/orders/${order.id}/return`, {})
        }
      }
    }
    return 'created'
  } finally {
    server.close()
  }
}

if (import.meta.main) {
  const { DATABASE_URL, TOKEN_SECRET } = process.env
  if (!DATABASE_URL || !TOKEN_SECRET || TOKEN_SECRET.length < 32) throw Error('Set DATABASE_URL and TOKEN_SECRET (32+ chars) in backend/.env')
  const db = await openDb(DATABASE_URL)
  try {
    if (!DATABASE_URL.startsWith('pglite:')) await db.query(schema)
    const result = await seedDemo(db, TOKEN_SECRET)
    console.log(result === 'created' ? 'Demo workspace created.' : 'Demo workspace already exists.')
    console.log(`Sign in at /console/ with ${DEMO.email} / ${DEMO.password}`)
  } finally {
    await db.close()
  }
}
