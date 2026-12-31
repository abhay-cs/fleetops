// Bank of Canada USD/CAD: the Valet API, series FXUSDCAD, no key. Public data, so nothing about the client
// leaves the system. Runs on the weekday cron after the ~16:30 ET publish, and on demand (POST /api/fx/sync).
// Stored as INTEGER micro-units (CAD per 1 USD x 1,000,000), parsed from the decimal string without floats.
import type { FxLatest } from '../../shared/types'
import { moneyFor } from '../lib/money'
import { recomputeShares } from '../orders/repo'
import { addDays, localDay } from '../lib/time'
import { uuidv7 } from '../lib/ids'
import { changeStmt } from '../lib/changes'

const VALET = 'https://www.bankofcanada.ca/valet/observations/FXUSDCAD/json'
/** History kept for the Excel imports and for old dispatches; the first run backfills from here. */
export const FX_HISTORY_START = '2024-01-01'
const TIMEOUT_MS = 10_000
/** 3 bound values per row; D1 allows 100 per statement. */
const ROWS_PER_INSERT = 30

export class FxSyncError extends Error {}

interface ValetResponse {
  observations?: { d: string; FXUSDCAD?: { v: string } }[]
}

/** "1.3712" → 1371200. Null for anything that isn't a plain positive decimal. */
export function parseRateMicro(v: string): number | null {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(v.trim())
  if (!m) return null
  const frac = (m[2] ?? '').padEnd(7, '0')
  // Round half up on the 7th decimal; Valet publishes 4, so this is only a guard.
  const micro = Number(m[1]) * 1_000_000 + Number(frac.slice(0, 6)) + (Number(frac[6]) >= 5 ? 1 : 0)
  return micro > 0 ? micro : null
}

/** Fetch and store every published rate after the latest one we have. Returns how many new rates were stored. */
export async function syncFxRates(db: D1Database, opts: { fetch?: typeof fetch; today?: string } = {}): Promise<number> {
  const doFetch = opts.fetch ?? fetch
  const today = opts.today ?? localDay(Date.now())
  const latest = await db.prepare(`SELECT MAX(rate_date) AS d FROM fx_rates WHERE pair = 'USDCAD'`).first<{ d: string | null }>()
  const start = latest?.d ? addDays(latest.d, 1) : FX_HISTORY_START
  if (start > today) return 0

  let res: Response
  try {
    res = await doFetch(`${VALET}?${new URLSearchParams({ start_date: start, end_date: today })}`, { signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch (err) {
    throw new FxSyncError(`Bank of Canada didn’t answer (${err instanceof Error ? err.name : 'network error'})`)
  }
  if (!res.ok) throw new FxSyncError(`Bank of Canada answered ${res.status}`)
  const body = (await res.json()) as ValetResponse
  const rows = (body.observations ?? [])
    .map((o) => ({ date: o.d, micro: o.FXUSDCAD?.v ? parseRateMicro(o.FXUSDCAD.v) : null }))
    .filter((r): r is { date: string; micro: number } => /^\d{4}-\d{2}-\d{2}$/.test(r.date) && r.micro != null)
  if (!rows.length) return 0

  const stmts: D1PreparedStatement[] = []
  for (let i = 0; i < rows.length; i += ROWS_PER_INSERT) {
    const chunk = rows.slice(i, i + ROWS_PER_INSERT)
    stmts.push(
      db
        .prepare(`INSERT OR IGNORE INTO fx_rates (pair, rate_date, rate_micro, source) VALUES ${chunk.map(() => `('USDCAD', ?, ?, ?)`).join(', ')}`)
        .bind(...chunk.flatMap((r) => [r.date, r.micro, 'bank_of_canada'])),
    )
  }
  stmts.push(changeStmt(db, 'fx'))
  await db.batch(stmts)
  await refreshProvisionalDispatches(db)
  return rows.length
}

/**
 * A USD dispatch saved before that day's rate was published was converted at the latest rate and marked provisional.
 * Once the real rate exists, convert again (the one time a frozen amount changes on its own) and log it.
 */
export async function refreshProvisionalDispatches(db: D1Database): Promise<number> {
  const { results } = await db
    .prepare(
      `SELECT id, amount_original_minor AS amount, pickup_on AS pickupOn, amount_cad_minor AS cad
         FROM dispatches WHERE fx_provisional = 1 AND currency_original = 'USD' AND id NOT IN (SELECT dispatch_id FROM order_trips)`,
    )
    .all<{ id: string; amount: number; pickupOn: string; cad: number | null }>()
  const orders = await refreshProvisionalOrders(db)
  const stmts: D1PreparedStatement[] = []
  for (const d of results) {
    const m = await moneyFor(db, d.amount, 'USD', 'explicit', d.pickupOn)
    if (m.fxProvisional) continue // still waiting for that day's rate
    stmts.push(
      db
        .prepare(`UPDATE dispatches SET amount_cad_minor = ?, fx_rate_micro = ?, fx_rate_date = ?, fx_provisional = 0 WHERE id = ?`)
        .bind(m.amountCadMinor, m.fxRateMicro, m.fxRateDate, d.id),
      db
        .prepare(`INSERT INTO dispatch_edits (id, dispatch_id, field, old_value, new_value, edited_by) VALUES (?, ?, 'rate', ?, ?, ?)`)
        .bind(uuidv7(), d.id, d.cad == null ? null : `CAD ${(d.cad / 100).toFixed(2)} (provisional rate)`, `CAD ${((m.amountCadMinor ?? 0) / 100).toFixed(2)} (Bank of Canada ${m.fxRateDate})`, 'Bank of Canada rate'),
      changeStmt(db, 'dispatch', d.id),
    )
  }
  if (stmts.length) await db.batch(stmts)
  return stmts.length / 3 + orders
}

/**
 * Orders: a USD customer line or extra charge converted at a provisional rate is converted again once its
 * day's rate is out, logged on the order; then the trips' money is written again (recomputeShares logs each trip's change).
 */
async function refreshProvisionalOrders(db: D1Database): Promise<number> {
  const [lines, charges] = await db.batch([
    db.prepare(
      `SELECT oc.id, oc.order_id AS orderId, oc.amount_original_minor AS amount, oc.amount_cad_minor AS cad, o.pickup_on AS day
         FROM order_customers oc JOIN orders o ON o.id = oc.order_id WHERE oc.fx_provisional = 1 AND oc.currency_original = 'USD'`,
    ),
    db.prepare(
      `SELECT dc.id, dc.dispatch_id AS dispatchId, dc.amount_original_minor AS amount, d.pickup_on AS day
         FROM dispatch_charges dc JOIN dispatches d ON d.id = dc.dispatch_id WHERE dc.fx_provisional = 1 AND dc.currency_original = 'USD'`,
    ),
  ])
  const stmts: D1PreparedStatement[] = []
  const touched = new Set<string>()
  let n = 0
  for (const l of lines!.results as { id: string; orderId: string; amount: number; cad: number | null; day: string }[]) {
    const m = await moneyFor(db, l.amount, 'USD', 'explicit', l.day)
    if (m.fxProvisional) continue
    n++
    touched.add(l.orderId)
    stmts.push(
      db.prepare(`UPDATE order_customers SET amount_cad_minor = ?, fx_rate_micro = ?, fx_rate_date = ?, fx_provisional = 0 WHERE id = ?`).bind(m.amountCadMinor, m.fxRateMicro, m.fxRateDate, l.id),
      db
        .prepare(`INSERT INTO order_edits (id, order_id, field, old_value, new_value, edited_by) VALUES (?, ?, 'rate', ?, ?, 'Bank of Canada rate')`)
        .bind(uuidv7(), l.orderId, l.cad == null ? null : `CAD ${(l.cad / 100).toFixed(2)} (provisional rate)`, `CAD ${((m.amountCadMinor ?? 0) / 100).toFixed(2)} (Bank of Canada ${m.fxRateDate})`),
    )
  }
  const chargeTrips: string[] = []
  for (const ch of charges!.results as { id: string; dispatchId: string; amount: number; day: string }[]) {
    const m = await moneyFor(db, ch.amount, 'USD', 'explicit', ch.day)
    if (m.fxProvisional) continue
    n++
    chargeTrips.push(ch.dispatchId)
    stmts.push(db.prepare(`UPDATE dispatch_charges SET amount_cad_minor = ?, fx_rate_micro = ?, fx_rate_date = ?, fx_provisional = 0 WHERE id = ?`).bind(m.amountCadMinor, m.fxRateMicro, m.fxRateDate, ch.id))
  }
  if (!stmts.length) return 0
  await db.batch(stmts)
  if (chargeTrips.length) {
    const marks = chargeTrips.slice(0, 80).map(() => '?').join(',')
    const { results } = await db.prepare(`SELECT DISTINCT order_id FROM order_trips WHERE dispatch_id IN (${marks})`).bind(...chargeTrips.slice(0, 80)).all<{ order_id: string }>()
    for (const r of results) touched.add(r.order_id)
  }
  await recomputeShares(db, [...touched], 'Bank of Canada rate')
  return n
}

/** Latest rate + the last 90 for the top-bar chip and its sparkline. Null before the first sync. */
export async function fxLatest(db: D1Database, today = localDay(Date.now())): Promise<FxLatest | null> {
  const { results } = await db
    .prepare(`SELECT rate_date AS date, rate_micro AS rateMicro, fetched_at AS fetchedAt FROM fx_rates WHERE pair = 'USDCAD' ORDER BY rate_date DESC LIMIT 90`)
    .all<{ date: string; rateMicro: number; fetchedAt: string }>()
  const last = results[0]
  if (!last) return null
  const lastSyncAt = results.reduce((m, r) => (r.fetchedAt > m ? r.fetchedAt : m), last.fetchedAt)
  // Weekends and holidays use the earlier rate for good (§4); only a weekday whose rate isn't out yet is provisional.
  const dow = new Date(`${today}T12:00:00Z`).getUTCDay()
  const provisional = last.date < today && dow !== 0 && dow !== 6
  return { rateDate: last.date, rateMicro: last.rateMicro, provisional, lastSyncAt, series: results.reverse().map(({ date, rateMicro }) => ({ date, rateMicro })) }
}
