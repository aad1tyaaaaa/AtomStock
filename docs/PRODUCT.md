# ATOMQUEST — the AI-native ERP for e-commerce and D2C brands

> One source of truth for stock, orders, purchasing and margin — for brands doing $200k to $50M a year across
> Shopify, Amazon, marketplaces and their own website.

## 1. The problem

A typical D2C brand at $1–10M GMV runs on Shopify + a marketplace or two + a 3PL + spreadsheets. Each channel
holds its own idea of inventory, purchasing happens in Google Sheets, and nobody knows true contribution margin
per SKU until the accountant closes the month. The results are predictable:

- **Stockouts on winners and dead stock on losers.** Reordering is gut feel plus a spreadsheet.
- **Overselling** because channel inventories drift.
- **Margin blindness**: ad spend, shipping, returns and payment fees are never joined back to the SKU.
- Legacy ERPs (NetSuite, SAP B1, Odoo) are built for manufacturers and distributors: 3–9 month implementations,
  consultants, and per-seat pricing that punishes growing teams.

## 2. Unique selling proposition

**"Your ERP should tell you what to do next, not just record what happened."**

1. **D2C-native data model.** Channels, SKUs, bundles, returns and 3PL warehouses are first-class, not
   customisations bolted onto a manufacturing ERP.
2. **AI operator on top of the ledger.** Demand forecasts per SKU, reorder suggestions with quantities and
   dates, and plain-English answers ("Which SKUs will stock out before Diwali?") grounded in the brand's own data.
3. **Live in a day, not a quarter.** Connect Shopify, import products, and stock/orders sync immediately.
   No consultants.
4. **Priced on order volume, not seats.** The whole team (warehouse, support, finance) gets access; cost
   scales with the business, not the org chart.
5. **Stock ledger you can trust.** Every unit change is an immutable movement row: on-hand is always explainable.

Positioning: below NetSuite in cost and complexity, above Shopify apps (Inventory Planner, Stocky) in scope.

## 3. Modules

| # | Module | What it does | MVP? |
|---|--------|-------------|------|
| 1 | **Organisation & access** | Multi-tenant workspaces, users, role-based permissions, API tokens | ✅ |
| 2 | **Product catalog** | SKUs, categories, cost/sell price, reorder point, supplier lead time | ✅ |
| 3 | **Inventory** | Multi-warehouse stock levels, on-hand vs reserved vs available, immutable movement ledger, manual adjustments | ✅ |
| 4 | **Order management (OMS)** | Orders from every channel, reservation on create, fulfil / cancel / return flows | ✅ |
| 5 | **Customers (light CRM)** | Customer records linked to orders, lifetime value | ✅ |
| 6 | **Purchasing** | Suppliers, purchase orders, receiving into a warehouse | ✅ |
| 7 | **Channel integrations** | Shopify order webhooks (HMAC verified) with SKU mapping | ✅ (Shopify) |
| 8 | **Dashboard & analytics** | Revenue, orders, AOV, inventory value, low-stock alerts | ✅ |
| 9 | **AI operator** | Demand forecasting, reorder suggestions, natural-language business Q&A | ✅ |
| 10 | Bundles & kits | Virtual SKUs that consume component stock | v1.1 |
| 11 | Stock transfers | Warehouse-to-warehouse with in-transit state | v1.1 |
| 12 | Returns (RMA) portal | Customer-initiated returns, inspection, restock or write-off | v1.1 |
| 13 | Finance | Landed cost, COGS, contribution margin per SKU/channel, Xero/QuickBooks/Tally sync, GST invoices | v1.2 |
| 14 | More channels | Amazon SP-API, Flipkart, WooCommerce, Meta/Google ads cost import | v1.2 |
| 15 | 3PL / shipping | Shiprocket, ShipBob, EasyPost label + tracking sync | v1.2 |
| 16 | Workflow automation | "When stock < X, draft PO and notify Slack" rules | v1.3 |
| 17 | B2B / wholesale | Price lists, credit terms, wholesale portal | v2 |

## 4. User roles

Permissions are enforced server-side on every route (`backend/src/auth.ts`).

| Role | Typical person | Can |
|------|---------------|-----|
| `owner` | Founder | Everything, incl. billing and deleting the workspace |
| `admin` | Head of ops | Everything except billing; invites users |
| `ops` | Ops / supply-chain manager | Catalog, inventory, orders, purchasing, AI |
| `warehouse` | Warehouse / 3PL staff | View catalog, adjust stock, receive POs, fulfil orders |
| `finance` | Finance / accountant | Read everything, dashboard, purchase orders |
| `support` | Customer support | Customers and orders (create, cancel, return) |
| `viewer` | Investor, agency | Read-only |

## 5. MVP scope

**In:** everything marked ✅ above, as a REST API with a Postgres ledger, delivered with an end-to-end test.

**Success criteria for the MVP (first 10 design partners):**
- Shopify store connected and orders flowing in under 30 minutes.
- Zero unexplained stock differences: every on-hand number reconciles to the movement ledger.
- Reorder suggestions accepted (turned into POs) at least 50% of the time.

**Out (deliberately):** bundles, transfers,
accounting sync, marketplaces other than Shopify, mobile scanning app.

## 6. Database schema

PostgreSQL 15+. Full DDL: [`backend/schema.sql`](../backend/schema.sql). Every business table carries `org_id`
(tenant isolation; every query filters on it). Money is `numeric(14,2)`; quantities are integers.

```
orgs ─┬─< users
      ├─< warehouses ─┐
      ├─< products ───┼─< stock_levels (product × warehouse: on_hand, reserved)
      │               └─< stock_movements (immutable ledger: qty delta, reason, ref)
      ├─< customers ──< orders ──< order_lines >── products
      ├─< suppliers ──< purchase_orders ──< po_lines >── products
      └─< integrations (shopify shop domain + webhook secret)
```

| Table | Key columns |
|-------|------------|
| `orgs` | id, name, plan, created_at |
| `users` | id, org_id, email (unique), name, password_hash, role |
| `warehouses` | id, org_id, name, code (unique per org) |
| `products` | id, org_id, sku (unique per org), name, category, cost_price, sell_price, reorder_point, lead_time_days |
| `stock_levels` | org_id, product_id, warehouse_id (PK), on_hand, reserved — `available = on_hand − reserved` |
| `stock_movements` | id, org_id, product_id, warehouse_id, qty (signed), reason (`receipt`/`sale`/`adjustment`/`return`), ref_type, ref_id, note, created_by, created_at |
| `customers` | id, org_id, email (unique per org), name, phone |
| `orders` | id, org_id, number, channel (`shopify`/`amazon`/`website`/`manual`…), external_id (unique per org+channel), customer_id, warehouse_id, status (`pending`/`fulfilled`/`cancelled`/`returned`), total, created_at |
| `order_lines` | id, order_id, product_id, qty, unit_price |
| `suppliers` | id, org_id, name, email, lead_time_days |
| `purchase_orders` | id, org_id, supplier_id, warehouse_id, status (`open`/`received`/`cancelled`), expected_at, created_at |
| `po_lines` | id, po_id, product_id, qty, unit_cost |
| `integrations` | id, org_id, provider, shop_domain (unique), secret, default_warehouse_id |

**Stock invariants** (enforced in transactions in `backend/src/routes.ts`):
- order created → `reserved += qty` (rejected if available < qty)
- order fulfilled → `on_hand -= qty, reserved -= qty`, movement `sale`
- order cancelled → `reserved -= qty`
- order returned → `on_hand += qty`, movement `return`
- PO received → `on_hand += qty`, movement `receipt`
- adjustment → `on_hand += delta`, movement `adjustment` (cannot go below reserved)

## 7. Architecture

```
            ┌──────────────┐   ┌──────────────┐
 Shopify ──▶│ /webhooks/*  │   │ Landing page │  (Vite + React, frontend/)
 (HMAC)     └──────┬───────┘   └──────────────┘
                   ▼
 Clients ──▶ Node 24 HTTP API (backend/src) ──▶ PostgreSQL (Neon / RDS / Supabase)
 (console,    • auth: scrypt + HMAC-signed tokens, RBAC
  scripts,    • routes: catalog, inventory, OMS, purchasing, dashboard
  Zapier)     • ai: forecast (in-process) + Claude API (Q&A)
                   │
                   └──▶ Anthropic API (claude-opus-5-5)
```

- **Runtime:** Node 24 runs TypeScript directly (type stripping) — no build step. Two runtime dependencies:
  `pg` (Groq is called with built-in `fetch`).
- **Stateless API** → scale horizontally behind a load balancer; Postgres is the only state.
- **Tenancy:** shared database, `org_id` on every row, the token carries `org_id`, every query filters by it.
  Upgrade path: Postgres row-level security when the team grows.
- **Ledger-first inventory:** `stock_levels` is a cache of `sum(stock_movements)`, both written in one transaction.
- **Security:** scrypt password hashing, HMAC-SHA256 tokens with expiry, Shopify webhook HMAC verification with
  timing-safe compare, parameterised SQL everywhere, request body size limit.
- **Scale path:** move webhooks onto a queue (SQS / pg-boss) when a single store exceeds ~50 orders/sec; add read
  replicas for analytics; materialise daily sales for forecasting.

## 8. AI features

| Feature | How | Status |
|---------|-----|--------|
| **Demand forecast** | Per-SKU daily sales over the last 28 days, weighted toward the last 7 days → forecast daily demand | ✅ MVP |
| **Reorder suggestions** | Days of cover = available ÷ daily demand. Suggest when cover < lead time + safety days, or available ≤ reorder point; quantity covers lead time + 30 days | ✅ MVP |
| **Ask ATOMQUEST** | `POST /ai/ask` — an LLM (Groq) answers business questions grounded in a live snapshot (KPIs, low stock, top sellers, reorder list). Read-only by design: the model never writes SQL or data | ✅ MVP |
| Product copy generator | Titles, descriptions and SEO tags from attributes | v1.1 |
| Anomaly alerts | Sudden sales drops, return spikes, margin erosion per SKU | v1.2 |
| PO drafting agent | Turns accepted suggestions into supplier-grouped draft POs and emails | v1.2 |
| Seasonality-aware forecasting | Year-over-year + festival calendars (Diwali, BFCM) | v1.3 |

## 9. Development roadmap

| Phase | Scope | Status |
|-------|-------|--------|
| 1 | Product spec, landing page copy | ✅ done |
| 2 | Backend foundation: schema, db layer, auth, RBAC, HTTP server | ✅ done |
| 3 | Core ERP: catalog, warehouses, inventory ledger, customers, orders, suppliers, POs, dashboard | ✅ done |
| 4 | AI forecast + reorder + Ask ATOMQUEST; Shopify order webhook | ✅ done |
| 5 | End-to-end test, `.env.example`, docs | ✅ done |
| 6 | Web console at `/console/`: sign-in/sign-up, dashboard with Ask ATOMQUEST and reorder suggestions, orders, products, inventory and ledger, purchasing, customers, team and Shopify settings | ✅ done |
| 7 | Billing (Stripe / Razorpay), plan limits, onboarding wizard, Shopify app listing | +4 weeks |
| 8 | Bundles, transfers, returns portal, CSV import/export | +6 weeks |
| 9 | Finance: landed cost, margin per SKU/channel, Xero/QuickBooks/Tally | +8 weeks |
| 10 | Amazon, Flipkart, WooCommerce; ad-spend import; 3PL connectors | +10 weeks |

## 10. Monetization

Priced on **monthly orders**, unlimited users on every plan.

| Plan | Price (USD / INR per month) | Orders / mo | Includes |
|------|------------------|------------|----------|
| **Starter** | $49 / ₹3,999 | 1,000 | 1 channel, 2 warehouses, forecasts, reorder suggestions |
| **Growth** | $199 / ₹15,999 | 10,000 | 3 channels, 10 warehouses, Ask ATOMQUEST (500 questions), POs |
| **Scale** | $599 / ₹47,999 | 50,000 | Unlimited channels and warehouses, finance module, priority support |
| **Enterprise** | from $1,500 | custom | SSO, SLA, dedicated success manager, custom integrations |

Additional revenue:
- **Overage:** $0.02 per order above plan.
- **AI credits:** extra Ask ATOMQUEST questions in packs.
- **Onboarding:** one-time $500–2,000 data migration for brands leaving spreadsheets/legacy ERPs.
- **Marketplace:** revenue share on 3PL / lending partners (inventory financing using our stock data).

Unit economics target: gross margin > 80% (Postgres + Claude cost per Growth account ≈ $15–25/mo),
CAC payback < 6 months via Shopify App Store + founder-led sales to D2C communities.
14-day free trial, no card.
