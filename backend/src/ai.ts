import Anthropic from '@anthropic-ai/sdk'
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

// Claude-backed Q&A. Client is created on first use so the API boots without AI credentials.
export function claudeAsk(): Ask {
  let client: Anthropic | undefined
  return async (system, prompt) => {
    let response
    try {
      client ??= new Anthropic()
      response = await client.beta.messages.create({
        model: process.env.ANTHROPIC_MODEL ?? 'claude-opus-5-5',
        max_tokens: 16000,
        output_config: { effort: 'medium' },
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default', // on a safety decline, the API retries on a fallback model in the same call
        system,
        messages: [{ role: 'user', content: prompt }],
      })
    } catch (err) {
      console.error('Ask ATOMQUEST failed:', err)
      // The SDK retries 429/5xx itself; whatever is left is reported to the caller in plain words.
      if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError || !(err instanceof Anthropic.APIError))
        throw new HttpError(503, 'Ask ATOMQUEST is not set up: add a valid ANTHROPIC_API_KEY to backend/.env and restart the API')
      if (err instanceof Anthropic.RateLimitError) throw new HttpError(503, 'Ask ATOMQUEST is busy right now, try again in a minute')
      throw new HttpError(502, 'Ask ATOMQUEST is temporarily unavailable, try again shortly')
    }
    if (response.stop_reason === 'refusal') return 'Sorry, I can’t help with that question.'
    return response.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
  }
}
