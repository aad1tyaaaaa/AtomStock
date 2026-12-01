import { readFileSync } from 'node:fs'
import pg from 'pg'

// The one thing routes need from a database. pg.Pool (production) and PGlite (tests) both fit it.
export type Queryable = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> }
export type Db = Queryable & { tx: <T>(fn: (q: Queryable) => Promise<T>) => Promise<T> }

export const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8')

export function pgDb(connectionString: string): Db & { pool: pg.Pool } {
  const pool = new pg.Pool({ connectionString })
  return {
    pool,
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
  }
}

// `npm run migrate`
if (import.meta.main) {
  const url = process.env.DATABASE_URL
  if (!url) throw Error('DATABASE_URL is not set (see .env.example)')
  const db = pgDb(url)
  await db.query(schema)
  await db.pool.end()
  console.log('schema applied')
}
