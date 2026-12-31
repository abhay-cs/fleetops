// Put the weekly fuel purchases on the trips they belong to (shared/fuelMatch.ts decides). Runs when a trip sheet is read or
// edited, after each fuel upload, and when a card is added to a truck, so it works in either order: file first or trip sheet first.
import { planFuelAttach, type AttachPurchase, type AttachTrip } from '../../shared/fuelMatch'
import { changeStmt } from '../lib/changes'
import { loadTripRows } from '../trips/repo'
import { enqueueTripVerification } from '../verify/queue'

const CHUNK = 40

interface PurchaseDb {
  id: string
  unit_id: string | null
  unit_kind: 'truck' | 'trailer' | null
  local_date: string
  purchased_at: string
  kind: AttachPurchase['kind']
  litres: number
  net: number | null
  station: string
  trip_id: string | null
  trip_line_id: string | null
  check_status: string | null
}

const placeholders = (n: number) => Array.from({ length: n }, () => '?').join(',')

/**
 * Re-place the purchases of these units (or of the trip's truck and trailers) on their trips. Returns how many purchases
 * changed. A purchase a trip does not cover stays unattached ("waiting for trip"); a day inside two trips of one truck is
 * left for a person.
 */
export async function attachFuel(db: D1Database, scope: { tripId?: string; unitIds?: readonly string[] }, queue?: Queue): Promise<number> {
  const units = new Set<string>(scope.unitIds ?? [])
  if (scope.tripId) {
    const { results } = await db
      .prepare(`SELECT t.unit_id AS u FROM trips t WHERE t.id = ? UNION SELECT s.trailer_id FROM trip_stops s WHERE s.trip_id = ? AND s.trailer_id IS NOT NULL`)
      .bind(scope.tripId, scope.tripId)
      .all<{ u: string | null }>()
    for (const r of results) if (r.u) units.add(r.u)
  }
  if (!units.size) return 0
  const ids = [...units]

  const tripIds = (
    await db
      .prepare(`SELECT DISTINCT t.id FROM trips t LEFT JOIN trip_stops s ON s.trip_id = t.id WHERE t.unit_id IN (${placeholders(ids.length)}) OR s.trailer_id IN (${placeholders(ids.length)})`)
      .bind(...ids, ...ids)
      .all<{ id: string }>()
  ).results.map((r) => r.id)
  const rows = tripIds.length
    ? (await Promise.all(Array.from({ length: Math.ceil(tripIds.length / 80) }, (_, i) => { const part = tripIds.slice(i * 80, i * 80 + 80); return loadTripRows(db, `WHERE t.id IN (${placeholders(part.length)})`, part) }))).flat()
    : []
  const trips: AttachTrip[] = rows.map((t) => ({
    id: t.id,
    unitId: t.unitId,
    trailerIds: [...new Set(t.stops.map((s) => s.trailerId).filter((x): x is string => !!x))],
    startDate: t.startDate,
    endDate: t.endDate,
    lines: t.fuel.map((f) => ({ id: f.id, kind: f.kind, date: f.date, qty: f.qty, qtyUnit: f.qtyUnit })),
  }))

  const { results } = await db
    .prepare(
      `SELECT p.id, p.unit_id, u.kind AS unit_kind, p.local_date, p.purchased_at, p.kind, p.litres, p.amount_original_minor AS net, p.station, p.trip_id, p.trip_line_id, p.check_status
         FROM fuel_purchases p LEFT JOIN units u ON u.id = p.unit_id WHERE p.unit_id IN (${placeholders(ids.length)})`,
    )
    .bind(...ids)
    .all<PurchaseDb>()
  const purchases: AttachPurchase[] = results.map((p) => ({ id: p.id, unitId: p.unit_id, unitKind: p.unit_kind, localDate: p.local_date, at: p.purchased_at, kind: p.kind, litres: p.litres, netMinor: p.net ?? 0, station: p.station, tripId: p.trip_id, checkStatus: p.check_status }))
  const before = new Map(results.map((p) => [p.id, p]))

  const now = new Date().toISOString()
  const stmts: D1PreparedStatement[] = []
  const touchedTrips: string[] = []
  for (const r of planFuelAttach(trips, purchases)) {
    const was = before.get(r.purchaseId)!
    if (was.trip_id === r.tripId && was.trip_line_id === r.lineId && was.check_status === r.check) continue
    stmts.push(db.prepare(`UPDATE fuel_purchases SET trip_id = ?, trip_line_id = ?, check_status = ?, updated_at = ? WHERE id = ?`).bind(r.tripId, r.lineId, r.check, now, r.purchaseId))
    if (r.tripId) touchedTrips.push(r.tripId)
  }
  for (let i = 0; i < stmts.length; i += CHUNK) await db.batch(stmts.slice(i, i + CHUNK))
  if (stmts.length) await db.batch([changeStmt(db, 'fuel'), changeStmt(db, 'trips')])
  // New purchases on a trip get their Samsara check (litres vs tank, truck at the station).
  await enqueueTripVerification(queue, touchedTrips)
  return stmts.length
}

export const attachFuelToTrip = (db: D1Database, tripId: string, queue?: Queue) => attachFuel(db, { tripId }, queue)
export const attachFuelForUnits = (db: D1Database, unitIds: readonly string[], queue?: Queue) => attachFuel(db, { unitIds }, queue)
