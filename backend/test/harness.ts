// Shared test harness: the real HTTP app on a real Postgres (in-process PGlite by default).
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import assert from 'node:assert/strict'
import { openDb, schema } from '../src/db.ts'
import { createApp } from '../src/server.ts'
import type { Ask } from '../src/ai.ts'

export const SECRET = 'x'.repeat(32)

export async function startApp({ url = 'pglite:', ask = (async () => 'stub answer') as Ask } = {}) {
  const db = await openDb(url)
  if (!url.startsWith('pglite:')) await db.query(schema)
  const server = createServer(createApp(db, { tokenSecret: SECRET, ask })).listen(0)
  await once(server, 'listening')
  const base = `http://localhost:${(server.address() as AddressInfo).port}`

  const call = async (method: string, path: string, token?: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }), ...headers },
      body: typeof body === 'string' ? body : body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await res.text()
    return { status: res.status, data: (text ? JSON.parse(text) : null) as any, headers: res.headers }
  }
  const ok = async (method: string, path: string, token?: string, body?: unknown) => {
    const r = await call(method, path, token, body)
    assert.ok(r.status < 300, `${method} ${path} -> ${r.status} ${JSON.stringify(r.data)}`)
    return r.data
  }

  // A fresh workspace with one warehouse and one product holding `stock` units. Emails are unique so a shared DB is fine.
  const workspace = async (stock = 10) => {
    const email = `owner-${randomUUID()}@test.co`
    const { token } = await ok('POST', '/auth/signup', undefined, { org_name: 'Org', name: 'Owner', email, password: 'password123' })
    const wh = await ok('POST', '/warehouses', token, { name: 'Main', code: 'MAIN' })
    const product = await ok('POST', '/products', token, { sku: 'SKU-1', name: 'Widget', cost_price: 10, sell_price: 25, reorder_point: 2 })
    if (stock) await ok('POST', '/stock/adjust', token, { product_id: product.id, warehouse_id: wh.id, delta: stock })
    const addUser = async (role: string) => {
      const userEmail = `${role}-${randomUUID()}@test.co`
      await ok('POST', '/users', token, { email: userEmail, name: role, password: 'password123', role })
      return (await ok('POST', '/auth/login', undefined, { email: userEmail, password: 'password123' })).token as string
    }
    const product0 = async () => (await ok('GET', '/products', token)).find((p: any) => p.id === product.id)
    return { token, email, wh, product, addUser, product0 }
  }

  return { db, base, call, ok, workspace, close: async () => { server.close(); await db.close() } }
}
