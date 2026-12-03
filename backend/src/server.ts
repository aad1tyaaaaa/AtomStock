import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { can, verifyToken, type Permission, type Session } from './auth.ts'
import { openDb, type Db } from './db.ts'
import { routes } from './routes.ts'
import { groqAsk, type Ask } from './ai.ts'

export class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export type Config = { tokenSecret: string; ask: Ask }
export type Ctx = {
  db: Db
  config: Config
  session: Session // empty for public routes
  params: Record<string, string>
  url: URL
  body: any
  raw: Buffer
  headers: IncomingMessage['headers']
}
export type Route = {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE'
  path: string // '/products/:id'
  perm: Permission | 'public'
  status?: number
  handler: (ctx: Ctx) => Promise<unknown>
}

const MAX_BODY = 1_000_000

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY) reject(new HttpError(413, 'body too large'))
      else chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

const compiled = routes.map((route) => ({
  ...route,
  regex: new RegExp(`^${route.path.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`),
}))

// CORS_ORIGIN: '*' (default) or a comma-separated list such as "https://atomquest.vercel.app,http://localhost:5173".
// A listed origin is echoed back; anything else gets the first entry, which the browser then refuses.
function allowOrigin(origin: string | undefined) {
  const allowed = (process.env.CORS_ORIGIN || '*').split(',').map((o) => o.trim().replace(/\/$/, ''))
  if (allowed.includes('*')) return '*'
  return origin && allowed.includes(origin) ? origin : allowed[0]
}

export function createApp(db: Db, config: Config) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    const cors = { 'access-control-allow-origin': allowOrigin(req.headers.origin), vary: 'Origin' }
    const send = (status: number, data: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json', ...cors })
      res.end(JSON.stringify(data))
    }
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          ...cors,
          'access-control-allow-headers': 'authorization, content-type',
          'access-control-allow-methods': 'GET, POST, PATCH, DELETE',
        })
        return res.end()
      }
      const url = new URL(req.url ?? '/', 'http://localhost')
      let params: Record<string, string> | undefined
      const route = compiled.find((r) => {
        const m = r.method === req.method && r.regex.exec(url.pathname)
        if (m) params = { ...m.groups }
        return m
      })
      if (!route) throw new HttpError(404, 'not found')

      let session = {} as Session
      if (route.perm !== 'public') {
        const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1]
        const found = token && verifyToken(token, config.tokenSecret)
        if (!found) throw new HttpError(401, 'unauthorized')
        if (!can(found.role, route.perm)) throw new HttpError(403, `role '${found.role}' cannot ${route.perm}`)
        session = found
      }

      const raw = await readBody(req)
      let body: any = {}
      if (raw.length) {
        try {
          body = JSON.parse(raw.toString())
        } catch {
          throw new HttpError(400, 'invalid JSON body')
        }
      }
      const data = await route.handler({ db, config, session, params: params!, url, body, raw, headers: req.headers })
      send(route.status ?? 200, data)
    } catch (err) {
      if (err instanceof HttpError) return send(err.status, { error: err.message })
      const code = (err as { code?: string }).code
      // Postgres constraint violations are client errors, not crashes.
      if (code === '23505') return send(409, { error: 'already exists' })
      if (code === '23503' || code === '23514' || code === '22P02') return send(400, { error: 'invalid reference or value' })
      console.error(err)
      send(500, { error: 'internal error' })
    }
  }
}

if (import.meta.main) {
  const { DATABASE_URL, TOKEN_SECRET, PORT = '4000' } = process.env
  if (!DATABASE_URL || !TOKEN_SECRET || TOKEN_SECRET.length < 32)
    throw Error('Set DATABASE_URL and TOKEN_SECRET (32+ chars) in backend/.env — see .env.example')
  createServer(createApp(await openDb(DATABASE_URL), { tokenSecret: TOKEN_SECRET, ask: groqAsk() })).listen(Number(PORT), () =>
    console.log(`ATOMQUEST API on http://localhost:${PORT}`),
  )
}
