import { HttpError } from './server.ts'

export type DemandRow = {
  product_id: string; sku: string; name: string; available: number; reorder_point: number
  lead_time_days: number; sold_28d: number; sold_7d: number; cost_price: number
}

const SAFETY_DAYS = 7
const COVER_DAYS = 30 // a reorder should last this long after it lands

// Forecast = blend of the 28-day and 7-day daily averages, so recent spikes count without whipsawing.
// ponytail: no seasonality; add year-over-year + festival calendars once orgs have 12+ months of history.
export function forecastDaily(row: Pick<DemandRow, 'sold_28d' | 'sold_7d'>): number {
  return 0.5 * (row.sold_28d / 28) + 0.5 * (row.sold_7d / 7)
}

export function suggestReorders(rows: DemandRow[], today = new Date()) {
  return rows
    .map((row) => {
      const daily = forecastDaily(row)
      const coverDays = daily > 0 ? row.available / daily : Infinity
      const due = row.available <= row.reorder_point || coverDays < row.lead_time_days + SAFETY_DAYS
      const target = Math.max(Math.ceil(daily * (row.lead_time_days + COVER_DAYS)), row.reorder_point * 2)
      const qty = target - row.available
      if (!due || qty <= 0) return null
      const stockout = Number.isFinite(coverDays) ? new Date(today.getTime() + Math.floor(coverDays) * 86_400_000) : null
      return {
        product_id: row.product_id,
        sku: row.sku,
        name: row.name,
        available: row.available,
        forecast_daily: Math.round(daily * 100) / 100,
        days_of_cover: Number.isFinite(coverDays) ? Math.floor(coverDays) : null,
        stockout_date: stockout?.toISOString().slice(0, 10) ?? null,
        suggested_qty: qty,
        estimated_cost: Math.round(qty * row.cost_price * 100) / 100,
        urgency: coverDays < row.lead_time_days ? 'critical' : 'soon',
      }
    })
    .filter((s) => s !== null)
    .sort((a, b) => (a.days_of_cover ?? Infinity) - (b.days_of_cover ?? Infinity))
}

export type Ask = (system: string, prompt: string) => Promise<string>

// Groq-backed Q&A over its OpenAI-compatible endpoint. Key is read per call so the API boots without it.
// ponytail: no retries; add backoff on 429 if Groq rate limits bite.
export function groqAsk(): Ask {
  return async (system, prompt) => {
    const key = process.env.GROQ_API_KEY
    if (!key) throw new HttpError(503, 'Ask ATOMQUEST is not set up: add GROQ_API_KEY to backend/.env and restart the API')
    let res: Response
    try {
      res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: process.env.GROQ_MODEL ?? 'openai/gpt-oss-120b',
          max_tokens: 4096,
          temperature: 0.2, // factual answers over a snapshot: keep it steady
          messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }],
        }),
      })
    } catch (err) {
      console.error('Ask ATOMQUEST failed:', err)
      throw new HttpError(502, 'Ask ATOMQUEST is temporarily unavailable, try again shortly')
    }
    if (!res.ok) {
      console.error('Ask ATOMQUEST failed:', res.status, await res.text())
      if (res.status === 401 || res.status === 403)
        throw new HttpError(503, 'Ask ATOMQUEST is not set up: add a valid GROQ_API_KEY to backend/.env and restart the API')
      if (res.status === 429) throw new HttpError(503, 'Ask ATOMQUEST is busy right now, try again in a minute')
      throw new HttpError(502, 'Ask ATOMQUEST is temporarily unavailable, try again shortly')
    }
    const data = (await res.json()) as { choices: { message: { content: string | null } }[] }
    return data.choices[0]?.message.content ?? ''
  }
}
