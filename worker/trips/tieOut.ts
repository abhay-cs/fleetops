// Dispatch ↔ envelope tie-out as attention items, for the dashboard's "needs attention" list: trip sheets with no load
// to earn from, trip numbers hauled on an approved envelope that dispatch never issued, and dispatches delivered over a
// week ago whose envelope hasn't come in. Straight SQL, not
// the trip model: the dashboard asks on every refresh, so this must not load every trip.
import { addDays, localDay } from '../lib/time'
import type { AttentionItem } from '../../shared/types'

/** How long after delivery the office is given to hand in the envelope. */
export const ENVELOPE_GRACE_DAYS = 7

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many)

export async function tieOutItems(db: D1Database, today = localDay(Date.now())): Promise<AttentionItem[]> {
  const cutoff = addDays(today, -ENVELOPE_GRACE_DAYS)
  const [noLoad, noDispatch, noEnvelope] = await db.batch([
    // Waiting for review with neither a dispatch nor a typed rate: nothing to calculate earnings from yet.
    db.prepare(
      `SELECT COUNT(*) AS total FROM trips t
        WHERE t.review_status <> 'approved' AND t.rate_minor_per_mile IS NULL
          AND NOT EXISTS (SELECT 1 FROM trip_dispatches td WHERE td.trip_id = t.id)`,
    ),
    // Approved envelopes: a trip number written on it that no dispatch carries.
    db.prepare(
      `SELECT tn.number, COUNT(*) OVER () AS total
         FROM trip_numbers tn JOIN trips t ON t.id = tn.trip_id
        WHERE t.review_status = 'approved' AND NOT EXISTS (SELECT 1 FROM dispatches d WHERE CAST(d.seq AS TEXT) = tn.number)
        ORDER BY t.end_date DESC, tn.number LIMIT 3`,
    ),
    // Delivered (or picked up, when there is no delivery date) more than a week ago; not linked, and its number is on no envelope.
    db
      .prepare(
        `SELECT d.seq, COUNT(*) OVER () AS total
           FROM dispatches d
          WHERE COALESCE(d.delivery_on, d.pickup_on) < ?
            AND NOT EXISTS (SELECT 1 FROM trip_dispatches td WHERE td.dispatch_id = d.id)
            AND NOT EXISTS (SELECT 1 FROM trip_numbers tn WHERE tn.number = CAST(d.seq AS TEXT))
          ORDER BY d.pickup_on DESC, d.seq DESC LIMIT 3`,
      )
      .bind(cutoff),
  ])
  const items: AttentionItem[] = []

  const loadless = (noLoad!.results[0] as { total: number } | undefined)?.total ?? 0
  if (loadless)
    items.push({
      id: 'trips_no_load',
      rule: 'trip_no_load',
      severity: 'warning',
      title: `${loadless} ${plural(loadless, 'trip sheet needs its dispatch', 'trip sheets need their dispatches')} linked`,
      detail: 'Earnings come from the dispatch prices. Confirm the suggested loads at review.',
      to: '/trips',
      search: { status: 'needs_review' },
      count: loadless,
    })

  const numbers = noDispatch!.results as { number: string; total: number }[]
  if (numbers.length) {
    const total = numbers[0]!.total
    items.push({
      id: 'trip_number_no_dispatch',
      rule: 'trip_number_no_dispatch',
      severity: 'warning',
      title: `${total} ${plural(total, 'trip number', 'trip numbers')} on envelopes with no dispatch`,
      detail: `Hauled, but maybe never entered or billed: ${numbers.map((x) => x.number).join(', ')}.`,
      to: '/trips',
      count: total,
    })
  }

  const dispatches = noEnvelope!.results as { seq: number; total: number }[]
  if (dispatches.length) {
    const total = dispatches[0]!.total
    items.push({
      id: 'dispatch_no_envelope',
      rule: 'dispatch_no_envelope',
      severity: 'warning',
      title: `${total} ${plural(total, 'dispatch', 'dispatches')} delivered over a week ago with no envelope`,
      detail: `Trip ${dispatches.map((d) => d.seq).join(', ')}: the trip sheet hasn't come in.`,
      to: '/dispatch',
      search: { all: 'true' },
      count: total,
    })
  }
  items.push(...(await orderItems(db)))
  return items
}

/** Orders, once the order screens are switched on: orders still missing their TMS number, and route gaps. */
async function orderItems(db: D1Database): Promise<AttentionItem[]> {
  const on = await db.prepare(`SELECT value FROM app_settings WHERE key = 'orders_ui'`).first<{ value: string }>()
  if (on?.value !== 'on') return []
  const [noNumber, gaps] = await db.batch([
    db.prepare(`SELECT COUNT(*) AS total FROM orders WHERE order_number IS NULL`),
    db.prepare(
      `SELECT COUNT(DISTINCT order_id) AS total FROM (
         SELECT ot.order_id, d.origin_id, LAG(d.destination_id) OVER (PARTITION BY ot.order_id ORDER BY ot.position) AS prev
           FROM order_trips ot JOIN dispatches d ON d.id = ot.dispatch_id)
        WHERE prev IS NOT NULL AND prev <> origin_id`,
    ),
  ])
  const items: AttentionItem[] = []
  const missing = (noNumber!.results[0] as { total: number } | undefined)?.total ?? 0
  if (missing)
    items.push({
      id: 'order_no_number',
      rule: 'order_no_number',
      severity: 'info',
      title: `${missing} ${plural(missing, 'order needs its', 'orders need their')} TMS number`,
      detail: 'Trips typed before orders existed. Open the order and type the TMS number in.',
      to: '/orders',
      search: { missing: 'number' },
      count: missing,
    })
  const gapCount = (gaps!.results[0] as { total: number } | undefined)?.total ?? 0
  if (gapCount)
    items.push({
      id: 'order_route_gap',
      rule: 'order_route_gap',
      severity: 'warning',
      title: `${gapCount} ${plural(gapCount, 'order has', 'orders have')} a gap in the route`,
      detail: 'A trip doesn’t start where the one before it ended. Add the missing trip or fix the stop.',
      to: '/orders',
      count: gapCount,
    })
  return items
}
