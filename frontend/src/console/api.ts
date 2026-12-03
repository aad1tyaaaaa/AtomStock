import { useCallback, useEffect, useState } from 'react'

const BASE = import.meta.env.VITE_API_URL ?? 'http://localhost:4000'
const KEY = 'atomquest.token'

export const getToken = () => {
  try {
    return localStorage.getItem(KEY)
  } catch {
    return null
  }
}
export const setToken = (token: string | null) => {
  try {
    if (token) localStorage.setItem(KEY, token)
    else localStorage.removeItem(KEY)
  } catch {
    // private mode: the session lasts until reload
  }
}

export async function api<T = any>(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<T> {
  const token = getToken()
  const res = await fetch(BASE + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (res.status === 401 && token) {
    setToken(null)
    location.reload()
  }
  if (!res.ok) throw Error(data.error ?? `request failed (${res.status})`)
  return data
}

// GET `path` on mount and on reload(); `error` is the last failure, cleared on success.
export function useLoad<T = any[]>(path: string) {
  const [data, setData] = useState<T>()
  const [error, setError] = useState('')
  const reload = useCallback(
    () =>
      api<T>(path).then(
        (d) => (setData(d), setError('')),
        (e: Error) => setError(e.message),
      ),
    [path],
  )
  useEffect(() => {
    reload()
  }, [reload])
  return { data, error, reload }
}

export const money = (n: unknown) => Number(n ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
// 'YYYY-MM-DD' is a calendar date: read it as local midnight (new Date('2026-12-20') would be UTC and show the 19th
// west of Greenwich). Full timestamps parse as they are.
export const date = (s: string) =>
  new Date(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T00:00:00` : s).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

// Optional number field: '' -> undefined so the API applies its default.
export const optNum = (v: string) => (v === '' ? undefined : Number(v))

// "SKU x qty" or "SKU x qty @ price", one per line.
export function parseLines(text: string) {
  return text
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => {
      const m = /^\s*(\S+)\s*[x×*]\s*(\d+)\s*(?:@\s*([\d.]+))?\s*$/i.exec(l)
      if (!m) throw Error(`can't read line "${l.trim()}"; use "SKU x qty" or "SKU x qty @ price"`)
      return { sku: m[1], qty: Number(m[2]), price: m[3] === undefined ? undefined : Number(m[3]) }
    })
}
