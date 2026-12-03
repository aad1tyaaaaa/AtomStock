import { readFileSync } from 'node:fs'
import pg from 'pg'

// The one thing routes need from a database. pg.Pool (production) and PGlite (local/tests) both fit it.
export type Queryable = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> }
export type Db = Queryable & { tx: <T>(fn: (q: Queryable) => Promise<T>) => Promise<T>; close: () => Promise<void> }

export const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8')

// DATE columns stay 'YYYY-MM-DD' strings. Parsed into a JS Date they'd become midnight in the *server's* time zone and
// drift a day in JSON depending on where the API runs.
const DATE_OID = 1082
pg.types.setTypeParser(DATE_OID, (v) => v)

// Hosted Postgres URLs (Neon, Render) say sslmode=require. pg 8 already verifies the certificate for that and warns
// that pg 9 will stop; asking for verify-full keeps today's stronger check after the upgrade and silences the warning.
const strictSsl = (url: string) => url.replace(/([?&]sslmode=)(prefer|require|verify-ca)\b/, '$1verify-full')

function pgDb(connectionString: string): Db {
  const pool = new pg.Pool({ connectionString: strictSsl(connectionString) })
  return {
    query: (sql, params) => pool.query(sql, params),
    async tx(fn) {
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const result = await fn(client)
        await client.query('COMMIT')
        return result
      } catch (err) {
        await client.query('ROLLBACK')
        throw err
      } finally {
        client.release()
      }
    },
    close: () => pool.end(),
  }
}

// Embedded Postgres (WASM) for local development and tests: `pglite:` = in memory, `pglite:./.data` = on disk.
// Applies the schema on open. Dev dependency, so loaded only when asked for.
async function pgliteDb(dir?: string): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite')
  const pg = new PGlite({ dataDir: dir, parsers: { [DATE_OID]: (v: string) => v } })
  await pg.exec(schema)
  return {
    query: (sql, params) => pg.query(sql, params),
    tx: (fn) => pg.transaction((tx) => fn(tx)),
    close: () => pg.close(),
  }
}

export const openDb = (url: string) => (url.startsWith('pglite:') ? pgliteDb(url.slice(7) || undefined) : pgDb(url))

// Schema changes and seeding are one-off admin work: they use the direct connection when there is one. Neon's pooled
// DATABASE_URL goes through PgBouncer in transaction mode, which is right for the API but not for session-level work.
export const adminUrl = () => process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL

// `npm run migrate`
if (import.meta.main) {
  const url = adminUrl()
  if (!url) throw Error('DATABASE_URL is not set (see .env.example)')
  const db = await openDb(url)
  if (!url.startsWith("pglite:")) await db.query(schema) // pglite applied it on open
  await db.close()
  console.log('schema applied')
}
