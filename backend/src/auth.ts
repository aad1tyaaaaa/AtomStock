import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'

export const ROLES = ['owner', 'admin', 'ops', 'warehouse', 'finance', 'support', 'viewer'] as const
export type Role = (typeof ROLES)[number]

// Permission -> roles allowed. Read access (`read`) is every role.
const RULES = {
  read: ROLES,
  'users:write': ['owner', 'admin'],
  'catalog:write': ['owner', 'admin', 'ops'],
  'warehouses:write': ['owner', 'admin', 'ops'],
  'stock:adjust': ['owner', 'admin', 'ops', 'warehouse'],
  'orders:write': ['owner', 'admin', 'ops', 'support'],
  'orders:fulfil': ['owner', 'admin', 'ops', 'warehouse'],
  'customers:write': ['owner', 'admin', 'ops', 'support'],
  'purchasing:write': ['owner', 'admin', 'ops', 'finance'],
  'purchasing:receive': ['owner', 'admin', 'ops', 'warehouse'],
  'integrations:write': ['owner', 'admin'],
  ai: ['owner', 'admin', 'ops', 'finance'],
} satisfies Record<string, readonly Role[]>
export type Permission = keyof typeof RULES

export const can = (role: Role, perm: Permission) => (RULES[perm] as readonly Role[]).includes(role)

export function hashPassword(password: string): string {
  const salt = randomBytes(16)
  return `${salt.toString('hex')}:${scryptSync(password, salt, 64).toString('hex')}`
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(':')
  const expected = Buffer.from(hash, 'hex')
  return timingSafeEqual(scryptSync(password, Buffer.from(salt, 'hex'), 64), expected)
}

export type Session = { userId: string; orgId: string; role: Role }

// Compact signed token: base64url(payload).base64url(hmac). Not a JWT on purpose — no alg negotiation to get wrong.
export function signToken(session: Session, secret: string, ttlSeconds = 60 * 60 * 24 * 7): string {
  const body = Buffer.from(JSON.stringify({ ...session, exp: Math.floor(Date.now() / 1000) + ttlSeconds })).toString('base64url')
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`
}

export function verifyToken(token: string, secret: string): Session | null {
  const [body, sig] = token.split('.')
  if (!body || !sig) return null
  const expected = createHmac('sha256', secret).update(body).digest()
  const given = Buffer.from(sig, 'base64url')
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
  const { exp, userId, orgId, role } = JSON.parse(Buffer.from(body, 'base64url').toString())
  return exp > Date.now() / 1000 ? { userId, orgId, role } : null
}

// Shopify signs webhook bodies with HMAC-SHA256 (base64) in X-Shopify-Hmac-Sha256.
export function verifyShopifyHmac(rawBody: Buffer, header: string | undefined, secret: string): boolean {
  if (!header) return false
  const expected = createHmac('sha256', secret).update(rawBody).digest()
  const given = Buffer.from(header, 'base64')
  return given.length === expected.length && timingSafeEqual(given, expected)
}
