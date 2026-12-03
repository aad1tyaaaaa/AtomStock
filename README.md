# ATOMQUEST

The AI-native ERP for e-commerce and D2C brands: inventory, orders, purchasing, forecasting and an AI operator
in one place. Product spec, schema, architecture, roadmap and pricing: **[docs/PRODUCT.md](docs/PRODUCT.md)**.

| Folder | What |
|--------|------|
| [frontend/](frontend/) | Landing page (`/`) and the ERP web console (`/console/`), Vite + React |
| [backend/](backend/) | ERP REST API (Node 24 + PostgreSQL + Claude) |
| [docs/](docs/) | Product and technical spec |

## Run the API

```bash
cd backend
npm install
cp .env.example .env   # fill in DATABASE_URL, TOKEN_SECRET, GROQ_API_KEY
npm run migrate        # creates tables (safe to re-run)
npm run seed           # optional: demo workspace with 4 weeks of data
                       #   sign in with demo@atomquest.app / atomquest-demo (dev builds show a one-click button)
                       # no Postgres yet? DATABASE_URL=pglite:./.data runs an embedded one on disk (dev only)
npm run dev            # http://localhost:4000
npm test               # end-to-end + regression suite on an in-process Postgres, no setup needed
npm run check          # typecheck
```

The regression suite ([backend/test/](backend/test/)) covers auth, RBAC, validation, tenant isolation, order/PO
state machines, the Shopify webhook and the Groq client. Set `TEST_DATABASE_URL` to an empty, throwaway Postgres
database (for example `.../atomquest_test`, never your real one) to also run the parallel-orders oversell test.
CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs all of it plus the frontend lint and build on every push and pull request.

## Run the landing page and web console

```bash
cd frontend && npm install && npm run dev
# landing: http://localhost:5173/    console: http://localhost:5173/console/
```

The console talks to the API at `VITE_API_URL` (default `http://localhost:4000`, see
[frontend/.env.example](frontend/.env.example)). Create a workspace from its sign-in screen.

Console URLs are real paths: `/console/login`, `/console/signup`, `/console/dashboard`, `/console/orders`, … and
they survive a refresh or a shared link. When hosting `frontend/dist`, every `/console/*` path must serve
`console/index.html`. [frontend/public/_redirects](frontend/public/_redirects) does that on Netlify and
Cloudflare Pages, and [vercel.json](vercel.json) on Vercel; on other hosts add the same rewrite (nginx: `try_files ... /console/index.html`).

## Deploy: API on Render, site on Vercel

**1. Database on Neon.** The app uses Neon project `holy-star-79519952`, branch `production` ([backend/neon.ts](backend/neon.ts)).
From `backend/`: `neon login`, then `neon deploy` applies `neon.ts` and pulls `DATABASE_URL` (pooled, for the API) and
`DATABASE_URL_UNPOOLED` (direct, for `npm run migrate` / `npm run seed`) into `backend/.env`.

**API on Render.** Dashboard → **New → Blueprint** → pick this repo. [render.yaml](render.yaml) creates the
`atomquest-api` web service (Node 24, `backend/`) and generates `TOKEN_SECRET`. It asks you for:

| Variable | Value |
|---|---|
| `DATABASE_URL` | Neon's pooled connection string (host contains `-pooler`) |
| `DATABASE_URL_UNPOOLED` | Neon's direct connection string (same, without `-pooler`) |
| `GROQ_API_KEY` | your key from https://console.groq.com/keys |
| `CORS_ORIGIN` | your Vercel URL, e.g. `https://atomquest.vercel.app` (fill in after step 2; comma-separate several) |

Tables are created on every start (`npm run migrate && npm start`, idempotent, over the direct URL). Health check:
`/health`. The free web service sleeps when idle, so the first request takes about a minute.

**2. Site on Vercel.** **Add New → Project** → import this repo, keep the **Root Directory as the repo root**
([vercel.json](vercel.json) builds `frontend/` and routes `/console/*`). Under **Environment Variables** add:

| Variable | Value |
|---|---|
| `VITE_API_URL` | your Render API URL, e.g. `https://atomquest-api.onrender.com` (no trailing slash) |

The build stops with a clear message if `VITE_API_URL` is missing, so a deploy can't silently point at localhost.

**3. Connect them.** Put the Vercel URL into `CORS_ORIGIN` on Render (it redeploys), then open
`https://<your-vercel-url>/console/signup`.

## API overview

All routes except signup/login/health/webhooks need `Authorization: Bearer <token>`. Permissions per role are in
[backend/src/auth.ts](backend/src/auth.ts).

| Area | Routes |
|------|--------|
| Auth | `POST /auth/signup` `POST /auth/login` `GET /me` `GET/POST /users` |
| Catalog | `GET/POST /products` `PATCH /products/:id` `GET/POST /warehouses` |
| Inventory | `GET /stock` `POST /stock/adjust` `GET /stock/movements?product_id=` |
| Customers | `GET/POST /customers` |
| Orders | `GET /orders?status=` `GET /orders/:id` `POST /orders` `POST /orders/:id/fulfil\|cancel\|return` |
| Purchasing | `GET/POST /suppliers` `GET/POST /purchase-orders` `GET /purchase-orders/:id` `POST /purchase-orders/:id/receive\|cancel` |
| Insights | `GET /dashboard` `GET /ai/reorder-suggestions` `POST /ai/ask {question}` |
| Integrations | `POST /integrations/shopify` `POST /webhooks/shopify/orders-create` |
| Ops | `GET /health` |

Quick start:

```bash
TOKEN=$(curl -s localhost:4000/auth/signup -H 'content-type: application/json' \
  -d '{"org_name":"Chai Co","name":"Asha","email":"asha@chai.co","password":"password123"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).token')
curl -s localhost:4000/warehouses -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{"name":"Mumbai","code":"BOM"}'
```
