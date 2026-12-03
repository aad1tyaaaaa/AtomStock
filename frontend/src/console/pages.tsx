import { useState } from 'react'
import { api, date, money, optNum, parseLines, useLoad } from './api'
import { Answer, Badge, Form, Kpi, Note, Panel, Table, type Field } from './ui'
import styles from './Console.module.css'

const BASE = import.meta.env.VITE_API_URL ?? 'http://localhost:4000'

// Row actions (fulfil, receive…): run, then reload; failures land in the page's error note.
function useAction(reload: () => unknown) {
  const [error, setError] = useState('')
  const act = (path: string) => () => api(path, {}).then(() => (setError(''), reload()), (e: Error) => setError(e.message))
  return { error, act }
}

const options = (rows: any[] | undefined, label: (r: any) => string) => (rows ?? []).map((r) => ({ value: r.id, label: label(r) }))

// ---------- Dashboard ----------

const QUESTIONS = ['What should I reorder this week?', 'Which products are selling fastest?', 'How is revenue trending?']

export function Dashboard() {
  const { data: kpi, error } = useLoad<any>('/dashboard')
  const { data: suggestions } = useLoad('/ai/reorder-suggestions')
  const [question, setQuestion] = useState('')
  const [answer, setAnswer] = useState<{ question: string; text: string }>()
  const [asking, setAsking] = useState(false)
  const [askError, setAskError] = useState('')

  async function ask(q: string) {
    if (!q.trim()) return
    setQuestion(q)
    setAsking(true)
    setAskError('')
    try {
      setAnswer({ question: q, text: (await api<{ answer: string }>('/ai/ask', { question: q })).answer })
    } catch (e) {
      setAskError((e as Error).message)
    } finally {
      setAsking(false)
    }
  }

  return (
    <>
      <Note error={error} />
      <div className={styles.kpis}>
        <Kpi label="Revenue · 30 days" value={kpi ? money(kpi.revenue_30d) : '—'} />
        <Kpi label="Orders · 30 days" value={kpi?.orders_30d ?? '—'} />
        <Kpi label="Average order" value={kpi ? money(kpi.aov) : '—'} />
        <Kpi label="Pending orders" value={kpi?.pending_orders ?? '—'} />
        <Kpi label="Inventory value" value={kpi ? money(kpi.inventory_value) : '—'} />
        <Kpi label="Low-stock SKUs" value={kpi?.low_stock_skus ?? '—'} />
      </div>

      <Panel title="Ask ATOMQUEST">
        <form className={styles.ask} onSubmit={(e) => (e.preventDefault(), ask(question))}>
          <input value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="Ask anything about your stock, orders or sales…" aria-label="Question" />
          <button className={styles.button} disabled={asking}>{asking ? 'Thinking…' : 'Ask'}</button>
        </form>
        <div className={styles.chips}>
          {QUESTIONS.map((q) => (
            <button key={q} type="button" className={styles.chip} onClick={() => ask(q)} disabled={asking}>{q}</button>
          ))}
        </div>
        <Note error={askError} />
        {asking && <p className={styles.thinking} role="status">Reading your numbers…</p>}
        {answer && !asking && (
          <div className={styles.answer} aria-live="polite">
            <small className={styles.asked}>{answer.question}</small>
            <Answer text={answer.text} />
          </div>
        )}
      </Panel>

      <Panel title="Reorder suggestions">
        <Table
          rows={suggestions}
          empty="Nothing to reorder. Every SKU has enough cover for its lead time."
          cols={[
            { label: 'SKU', render: (r: any) => r.sku },
            { label: 'Product', render: (r: any) => r.name },
            { label: 'Available', render: (r: any) => r.available, num: true },
            { label: 'Per day', render: (r: any) => r.forecast_daily, num: true },
            { label: 'Days left', render: (r: any) => r.days_of_cover ?? '∞', num: true },
            { label: 'Stockout', render: (r: any) => (r.stockout_date ? date(r.stockout_date) : '—') },
            { label: 'Reorder qty', render: (r: any) => <strong>{r.suggested_qty}</strong>, num: true },
            { label: 'Est. cost', render: (r: any) => money(r.estimated_cost), num: true },
            { label: '', render: (r: any) => <Badge status={r.urgency} /> },
          ]}
        />
      </Panel>
    </>
  )
}

// ---------- Products ----------

export function Products() {
  const { data, error, reload } = useLoad('/products')
  return (
    <>
      <Panel title="Add product">
        <Form
          submit="Add product"
          fields={[
            { name: 'sku', label: 'SKU', required: true, placeholder: 'TEA-250G' },
            { name: 'name', label: 'Name', required: true },
            { name: 'category', label: 'Category' },
            { name: 'cost_price', label: 'Cost price', type: 'number' },
            { name: 'sell_price', label: 'Sell price', type: 'number' },
            { name: 'reorder_point', label: 'Reorder point', type: 'number', hint: 'units' },
            { name: 'lead_time_days', label: 'Lead time', type: 'number', hint: 'days (default 14)' },
          ]}
          onSubmit={(v) =>
            api('/products', {
              sku: v.sku, name: v.name, category: v.category, cost_price: optNum(v.cost_price), sell_price: optNum(v.sell_price),
              reorder_point: optNum(v.reorder_point), lead_time_days: optNum(v.lead_time_days),
            }).then(reload)
          }
        />
      </Panel>
      <Panel title="Catalog">
        <Note error={error} />
        <Table
          rows={data}
          empty="No products yet. Add your first SKU above."
          cols={[
            { label: 'SKU', render: (r: any) => r.sku },
            { label: 'Name', render: (r: any) => r.name },
            { label: 'Category', render: (r: any) => r.category ?? '—' },
            { label: 'Cost', render: (r: any) => money(r.cost_price), num: true },
            { label: 'Price', render: (r: any) => money(r.sell_price), num: true },
            { label: 'Margin', render: (r: any) => (Number(r.sell_price) > 0 ? `${Math.round((1 - r.cost_price / r.sell_price) * 100)}%` : '—'), num: true },
            { label: 'On hand', render: (r: any) => r.on_hand, num: true },
            { label: 'Reserved', render: (r: any) => r.reserved, num: true },
            { label: 'Available', render: (r: any) => <span className={r.available <= r.reorder_point ? styles.low : undefined}>{r.available}</span>, num: true },
            { label: 'Reorder at', render: (r: any) => r.reorder_point, num: true },
          ]}
        />
      </Panel>
    </>
  )
}

// ---------- Inventory ----------

export function Inventory() {
  const stock = useLoad('/stock')
  const moves = useLoad('/stock/movements')
  const warehouses = useLoad('/warehouses')
  const products = useLoad('/products')
  const reloadStock = () => (stock.reload(), moves.reload())
  return (
    <>
      <div className={styles.split}>
        <Panel title="Adjust stock">
          <Form
            submit="Record adjustment"
            fields={[
              { name: 'product_id', label: 'Product', type: 'select', required: true, options: options(products.data, (p) => `${p.sku} · ${p.name}`) },
              { name: 'warehouse_id', label: 'Warehouse', type: 'select', required: true, options: options(warehouses.data, (w) => `${w.code} · ${w.name}`) },
              { name: 'delta', label: 'Change', type: 'number', required: true, hint: '+ to add, − to remove' },
              { name: 'note', label: 'Reason', placeholder: 'cycle count, damage…' },
            ]}
            onSubmit={(v) => api('/stock/adjust', { product_id: v.product_id, warehouse_id: v.warehouse_id, delta: Number(v.delta), note: v.note }).then(reloadStock)}
          />
        </Panel>
        <Panel title="Warehouses">
          <Table rows={warehouses.data} empty="No warehouses yet." cols={[{ label: 'Code', render: (r: any) => r.code }, { label: 'Name', render: (r: any) => r.name }]} />
          <Form
            submit="Add warehouse"
            fields={[
              { name: 'code', label: 'Code', required: true, placeholder: 'BOM' },
              { name: 'name', label: 'Name', required: true, placeholder: 'Mumbai 3PL' },
            ]}
            onSubmit={(v) => api('/warehouses', v).then(warehouses.reload)}
          />
        </Panel>
      </div>
      <Panel title="Stock levels">
        <Note error={stock.error} />
        <Table
          rows={stock.data}
          empty="No stock yet. Receive a purchase order or record an adjustment."
          cols={[
            { label: 'SKU', render: (r: any) => r.sku },
            { label: 'Product', render: (r: any) => r.name },
            { label: 'Warehouse', render: (r: any) => r.warehouse },
            { label: 'On hand', render: (r: any) => r.on_hand, num: true },
            { label: 'Reserved', render: (r: any) => r.reserved, num: true },
            { label: 'Available', render: (r: any) => r.available, num: true },
          ]}
        />
      </Panel>
      <Panel title="Stock ledger">
        <Table
          rows={moves.data}
          empty="Every unit received, sold, returned or adjusted will be listed here."
          cols={[
            { label: 'When', render: (r: any) => new Date(r.created_at).toLocaleString() },
            { label: 'SKU', render: (r: any) => r.sku },
            { label: 'Reason', render: (r: any) => <Badge status={r.reason} /> },
            { label: 'Qty', render: (r: any) => (r.qty > 0 ? `+${r.qty}` : r.qty), num: true },
            { label: 'Note', render: (r: any) => r.note ?? (r.ref_type ? r.ref_type.replace('_', ' ') : '') },
          ]}
        />
      </Panel>
    </>
  )
}

// ---------- Orders ----------

const STATUSES = ['', 'pending', 'fulfilled', 'cancelled', 'returned']

export function Orders() {
  const [status, setStatus] = useState('')
  const orders = useLoad(`/orders${status ? `?status=${status}` : ''}`)
  const warehouses = useLoad('/warehouses')
  const { error, act } = useAction(orders.reload)
  return (
    <>
      <Panel title="New order">
        <Form
          submit="Create order"
          fields={[
            { name: 'warehouse_id', label: 'Ship from', type: 'select', required: true, options: options(warehouses.data, (w) => `${w.code} · ${w.name}`) },
            { name: 'channel', label: 'Channel', type: 'select', options: ['manual', 'website', 'shopify', 'amazon', 'flipkart', 'wholesale'].map((c) => ({ value: c, label: c })) },
            { name: 'email', label: 'Customer email', type: 'email' },
            { name: 'name', label: 'Customer name' },
            { name: 'lines', label: 'Items', type: 'lines', required: true, placeholder: 'TEA-250G x 2\nMUG-01 x 1 @ 399', hint: 'One per line: SKU x qty, optionally @ price (defaults to the sell price)' },
          ]}
          onSubmit={(v) =>
            api('/orders', {
              warehouse_id: v.warehouse_id,
              channel: v.channel,
              customer: v.email ? { email: v.email, name: v.name } : undefined,
              lines: parseLines(v.lines).map((l) => ({ sku: l.sku, qty: l.qty, unit_price: l.price })),
            }).then(orders.reload)
          }
        />
      </Panel>
      <Panel
        title="Orders"
        actions={
          <div className={styles.tabs} role="tablist">
            {STATUSES.map((s) => (
              <button key={s} role="tab" aria-selected={s === status} className={s === status ? styles.tabOn : undefined} onClick={() => setStatus(s)}>
                {s || 'all'}
              </button>
            ))}
          </div>
        }
      >
        <Note error={orders.error || error} />
        <Table
          rows={orders.data}
          empty="No orders here."
          cols={[
            { label: '#', render: (r: any) => r.number },
            { label: 'Date', render: (r: any) => date(r.created_at) },
            { label: 'Channel', render: (r: any) => r.channel },
            { label: 'Customer', render: (r: any) => r.customer_email ?? '—' },
            { label: 'Total', render: (r: any) => money(r.total), num: true },
            { label: 'Status', render: (r: any) => <Badge status={r.status} /> },
            {
              label: '',
              render: (r: any) => (
                <div className={styles.rowActions}>
                  {r.status === 'pending' && <button onClick={act(`/orders/${r.id}/fulfil`)}>Fulfil</button>}
                  {r.status === 'pending' && <button onClick={act(`/orders/${r.id}/cancel`)}>Cancel</button>}
                  {r.status === 'fulfilled' && <button onClick={act(`/orders/${r.id}/return`)}>Return</button>}
                </div>
              ),
            },
          ]}
        />
      </Panel>
    </>
  )
}

// ---------- Purchasing ----------

export function Purchasing() {
  const pos = useLoad('/purchase-orders')
  const suppliers = useLoad('/suppliers')
  const warehouses = useLoad('/warehouses')
  const products = useLoad('/products')
  const { error, act } = useAction(pos.reload)
  const productBySku = (sku: string) => {
    const p = products.data?.find((x: any) => x.sku.toLowerCase() === sku.toLowerCase())
    if (!p) throw Error(`unknown SKU ${sku}`)
    return p
  }
  return (
    <>
      <div className={styles.split}>
        <Panel title="New purchase order">
          <Form
            submit="Create purchase order"
            fields={[
              { name: 'supplier_id', label: 'Supplier', type: 'select', required: true, options: options(suppliers.data, (s) => s.name) },
              { name: 'warehouse_id', label: 'Deliver to', type: 'select', required: true, options: options(warehouses.data, (w) => `${w.code} · ${w.name}`) },
              { name: 'expected_at', label: 'Expected', type: 'date' },
              { name: 'lines', label: 'Items', type: 'lines', required: true, placeholder: 'TEA-250G x 200 @ 95', hint: 'One per line: SKU x qty, optionally @ unit cost (defaults to the cost price)' },
            ]}
            onSubmit={async (v) =>
              api('/purchase-orders', {
                supplier_id: v.supplier_id,
                warehouse_id: v.warehouse_id,
                expected_at: v.expected_at,
                lines: parseLines(v.lines).map((l) => ({ product_id: productBySku(l.sku).id, qty: l.qty, unit_cost: l.price })),
              }).then(pos.reload)
            }
          />
        </Panel>
        <Panel title="Suppliers">
          <Table rows={suppliers.data} empty="No suppliers yet." cols={[{ label: 'Name', render: (r: any) => r.name }, { label: 'Email', render: (r: any) => r.email ?? '—' }, { label: 'Lead time', render: (r: any) => `${r.lead_time_days} d`, num: true }]} />
          <Form
            submit="Add supplier"
            fields={[
              { name: 'name', label: 'Name', required: true },
              { name: 'email', label: 'Email', type: 'email' },
              { name: 'lead_time_days', label: 'Lead time', type: 'number', hint: 'days' },
            ]}
            onSubmit={(v) => api('/suppliers', { name: v.name, email: v.email, lead_time_days: optNum(v.lead_time_days) }).then(suppliers.reload)}
          />
        </Panel>
      </div>
      <Panel title="Purchase orders">
        <Note error={pos.error || error} />
        <Table
          rows={pos.data}
          empty="No purchase orders yet. Check reorder suggestions on the dashboard."
          cols={[
            { label: 'Created', render: (r: any) => date(r.created_at) },
            { label: 'Supplier', render: (r: any) => r.supplier },
            { label: 'Expected', render: (r: any) => (r.expected_at ? date(r.expected_at) : '—') },
            { label: 'Total', render: (r: any) => money(r.total), num: true },
            { label: 'Status', render: (r: any) => <Badge status={r.status} /> },
            {
              label: '',
              render: (r: any) =>
                r.status === 'open' && (
                  <div className={styles.rowActions}>
                    <button onClick={act(`/purchase-orders/${r.id}/receive`)}>Receive</button>
                    <button onClick={act(`/purchase-orders/${r.id}/cancel`)}>Cancel</button>
                  </div>
                ),
            },
          ]}
        />
      </Panel>
    </>
  )
}

// ---------- Customers ----------

export function Customers() {
  const { data, error, reload } = useLoad('/customers')
  return (
    <>
      <Panel title="Customers">
        <Note error={error} />
        <Table
          rows={data}
          empty="Customers appear here as orders come in."
          cols={[
            { label: 'Email', render: (r: any) => r.email },
            { label: 'Name', render: (r: any) => r.name ?? '—' },
            { label: 'Phone', render: (r: any) => r.phone ?? '—' },
            { label: 'Orders', render: (r: any) => r.orders, num: true },
            { label: 'Lifetime value', render: (r: any) => money(r.lifetime_value), num: true },
          ]}
        />
      </Panel>
      <Panel title="Add customer">
        <Form
          submit="Add customer"
          fields={[
            { name: 'email', label: 'Email', type: 'email', required: true },
            { name: 'name', label: 'Name' },
            { name: 'phone', label: 'Phone' },
          ]}
          onSubmit={(v) => api('/customers', v).then(reload)}
        />
      </Panel>
    </>
  )
}

// ---------- Settings ----------

const ROLE_FIELDS: Field['options'] = ['admin', 'ops', 'warehouse', 'finance', 'support', 'viewer', 'owner'].map((r) => ({ value: r, label: r }))

export function Settings() {
  const users = useLoad('/users')
  const warehouses = useLoad('/warehouses')
  const [connected, setConnected] = useState('')
  return (
    <>
      <Panel title="Team">
        <Note error={users.error} />
        <Table rows={users.data} cols={[{ label: 'Name', render: (r: any) => r.name }, { label: 'Email', render: (r: any) => r.email }, { label: 'Role', render: (r: any) => <Badge status={r.role} /> }]} />
        <Form
          submit="Add teammate"
          fields={[
            { name: 'name', label: 'Name', required: true },
            { name: 'email', label: 'Email', type: 'email', required: true },
            { name: 'password', label: 'Temporary password', type: 'password', required: true, hint: '8+ characters' },
            { name: 'role', label: 'Role', type: 'select', options: ROLE_FIELDS },
          ]}
          onSubmit={(v) => api('/users', v).then(users.reload)}
        />
      </Panel>
      <Panel title="Connect Shopify">
        <p className={styles.muted}>
          In Shopify admin → Settings → Notifications → Webhooks, create an <strong>Order creation</strong> webhook (JSON) pointing at
          <code className={styles.code}>{BASE}/webhooks/shopify/orders-create</code>
          then paste the signing secret shown there below. Orders are matched to your products by SKU.
        </p>
        <Form
          submit="Connect store"
          fields={[
            { name: 'shop_domain', label: 'Store domain', required: true, placeholder: 'your-brand.myshopify.com' },
            { name: 'secret', label: 'Webhook signing secret', type: 'password', required: true },
            { name: 'warehouse_id', label: 'Fulfil from', type: 'select', required: true, options: options(warehouses.data, (w) => `${w.code} · ${w.name}`) },
          ]}
          onSubmit={(v) => api('/integrations/shopify', v).then((r) => setConnected(r.shop_domain))}
        />
        {connected && <p className={styles.success}>Connected {connected}. New Shopify orders will appear under Orders.</p>}
      </Panel>
    </>
  )
}
