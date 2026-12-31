// Trips on D1: load the rows a trip is made of into the shared `TripRow`, save them back, and build the `TripWorld` the shared
// model asks for (units, drivers, linked dispatches, attached purchases, open flags). The view itself (km, earnings, legs,
// driver pay, monthly report) is computed by shared/tripModel.ts.
import { dispatchNumber } from '../../shared/dispatch'
import {
  SAMSARA_RULES,
  type MonthlyWorld,
  type TieOut,
  type TripExpenseRow,
  type TripFuelRow,
  type TripPurchase,
  type TripRow,
  type TripStopRow,
  type TripWorld,
} from '../../shared/tripModel'
import type { Dispatch, ExpenseCategory, FuelKind, Money, ReviewStatus, StopMark, UnitKind, UnitRef } from '../../shared/types'
import { uuidv7 } from '../lib/ids'
import { withDeadMiles } from '../dispatch/deadMiles'
import { loadDispatchesByIds } from '../dispatch/rows'
import { addDays, localDay } from '../lib/time'
import { ENVELOPE_GRACE_DAYS } from './tieOut'

interface TripDb {
  id: string
  unit_id: string | null
  raw_unit_text: string
  start_date: string
  end_date: string
  start_at: string
  end_at: string
  odometer_start_km: number | null
  odometer_end_km: number | null
  personal_km: number
  rate_minor_per_mile: number | null
  samsara_km: number | null
  document_id: string | null
  review_status: ReviewStatus
}

const group = <T extends { trip_id: string }>(rows: T[]) => {
  const m = new Map<string, T[]>()
  for (const r of rows) (m.get(r.trip_id) ?? m.set(r.trip_id, []).get(r.trip_id)!).push(r)
  return m
}

/** Trips matching `where` (an SQL condition on alias `t`, e.g. `WHERE t.id = ?`), newest first, with everything on them. */
export async function loadTripRows(db: D1Database, where = '', binds: unknown[] = []): Promise<TripRow[]> {
  const { results } = await db.prepare(`SELECT t.* FROM trips t ${where} ORDER BY t.end_date DESC, t.start_at DESC`).bind(...binds).all<TripDb>()
  if (!results.length) return []
  const sub = `IN (SELECT t.id FROM trips t ${where})`
  const q = (sql: string) => db.prepare(sql).bind(...binds)
  const [nums, drvs, disp, fuel, stops, exps, expUnits, lays] = await db.batch([
    q(`SELECT trip_id, number FROM trip_numbers WHERE trip_id ${sub} ORDER BY trip_id, position`),
    q(`SELECT trip_id, driver_id, read_text, confidence FROM trip_drivers WHERE trip_id ${sub} ORDER BY trip_id, position`),
    q(`SELECT trip_id, dispatch_id FROM trip_dispatches WHERE trip_id ${sub}`),
    q(`SELECT trip_id, id, kind, line_date, at, station, city, region, qty, qty_unit, lat, lon FROM trip_fuel_lines WHERE trip_id ${sub} ORDER BY trip_id, position`),
    q(`SELECT trip_id, id, stop_date, city, region, customer, trailer_id, raw_trailer_text, marks FROM trip_stops WHERE trip_id ${sub} ORDER BY trip_id, position`),
    q(`SELECT * FROM trip_expenses WHERE trip_id ${sub} ORDER BY trip_id, position`),
    q(`SELECT u.expense_id, u.unit_id FROM trip_expense_units u WHERE u.expense_id IN (SELECT e.id FROM trip_expenses e WHERE e.trip_id ${sub}) ORDER BY u.expense_id, u.position`),
    q(`SELECT trip_id, id, from_date, to_date, location FROM trip_layovers WHERE trip_id ${sub} ORDER BY trip_id, position`),
  ])
  const numsBy = group(nums!.results as { trip_id: string; number: string }[])
  const drvBy = group(drvs!.results as { trip_id: string; driver_id: string | null; read_text: string | null; confidence: number | null }[])
  const dispBy = group(disp!.results as { trip_id: string; dispatch_id: string }[])
  const fuelBy = group(fuel!.results as { trip_id: string; id: string; kind: FuelKind; line_date: string; at: string; station: string; city: string; region: string; qty: number; qty_unit: 'L' | 'gal'; lat: number; lon: number }[])
  const stopBy = group(stops!.results as { trip_id: string; id: string; stop_date: string; city: string; region: string; customer: string; trailer_id: string | null; raw_trailer_text: string; marks: string }[])
  type ExpDb = { trip_id: string; id: string; expense_date: string; raw_unit_text: string; description: string; category: ExpenseCategory; cad_written_minor: number | null; usd_written_minor: number | null; location: string } & Record<string, unknown>
  const expBy = group(exps!.results as ExpDb[])
  const unitsBy = new Map<string, string[]>()
  for (const r of expUnits!.results as { expense_id: string; unit_id: string }[]) (unitsBy.get(r.expense_id) ?? unitsBy.set(r.expense_id, []).get(r.expense_id)!).push(r.unit_id)
  const layBy = group(lays!.results as { trip_id: string; id: string; from_date: string; to_date: string; location: string }[])

  return results.map((r): TripRow => ({
    id: r.id,
    tripNumbers: (numsBy.get(r.id) ?? []).map((x) => x.number),
    unitId: r.unit_id,
    rawUnitText: r.raw_unit_text,
    drivers: (drvBy.get(r.id) ?? []).map((d) => ({ id: d.driver_id, read: d.read_text, confidence: d.confidence })),
    startDate: r.start_date,
    endDate: r.end_date,
    startAt: r.start_at,
    endAt: r.end_at,
    odometerStartKm: r.odometer_start_km,
    odometerEndKm: r.odometer_end_km,
    personalKm: r.personal_km,
    rateMinorPerMile: r.rate_minor_per_mile,
    dispatchIds: (dispBy.get(r.id) ?? []).map((d) => d.dispatch_id),
    fuel: (fuelBy.get(r.id) ?? []).map((f): TripFuelRow => ({ id: f.id, kind: f.kind, date: f.line_date, at: f.at, station: f.station, city: f.city, region: f.region, qty: f.qty, qtyUnit: f.qty_unit, lat: f.lat, lon: f.lon })),
    stops: (stopBy.get(r.id) ?? []).map((s): TripStopRow => ({ id: s.id, date: s.stop_date, city: s.city, region: s.region, customer: s.customer, trailerId: s.trailer_id, rawTrailerText: s.raw_trailer_text, marks: JSON.parse(s.marks || '[]') as StopMark[] })),
    expenses: (expBy.get(r.id) ?? []).map((e): TripExpenseRow => {
      const money: Money = {
        amountOriginalMinor: e.amount_original_minor as number | null,
        currencyOriginal: e.currency_original as Money['currencyOriginal'],
        currencySource: e.currency_source as Money['currencySource'],
        amountCadMinor: e.amount_cad_minor as number | null,
        fxRateMicro: e.fx_rate_micro as number | null,
        fxRateDate: e.fx_rate_date as string | null,
        fxProvisional: e.fx_provisional === 1,
      }
      return { id: e.id, date: e.expense_date, unitIds: unitsBy.get(e.id) ?? [], rawUnitText: e.raw_unit_text, description: e.description, category: e.category, cadWrittenMinor: e.cad_written_minor, usdWrittenMinor: e.usd_written_minor, money, location: e.location }
    }),
    layovers: (layBy.get(r.id) ?? []).map((l) => ({ id: l.id, from: l.from_date, to: l.to_date, location: l.location })),
    samsaraKm: r.samsara_km,
    reviewStatus: r.review_status,
    documentId: r.document_id,
  }))
}

/** All the statements that make D1 match this row: the trip itself, then its lists replaced wholesale. One batch = atomic. */
export function tripSaveStmts(db: D1Database, t: TripRow): D1PreparedStatement[] {
  const p = (sql: string, ...binds: unknown[]) => db.prepare(sql).bind(...binds)
  const stmts: D1PreparedStatement[] = [
    p(
      `INSERT INTO trips (id, unit_id, raw_unit_text, start_date, end_date, start_at, end_at, odometer_start_km, odometer_end_km, personal_km, rate_minor_per_mile, samsara_km, document_id, review_status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET unit_id = excluded.unit_id, raw_unit_text = excluded.raw_unit_text, start_date = excluded.start_date, end_date = excluded.end_date,
         start_at = excluded.start_at, end_at = excluded.end_at, odometer_start_km = excluded.odometer_start_km, odometer_end_km = excluded.odometer_end_km,
         personal_km = excluded.personal_km, rate_minor_per_mile = excluded.rate_minor_per_mile, samsara_km = excluded.samsara_km, document_id = excluded.document_id,
         review_status = excluded.review_status, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
      t.id, t.unitId, t.rawUnitText, t.startDate, t.endDate, t.startAt, t.endAt, t.odometerStartKm, t.odometerEndKm, t.personalKm, t.rateMinorPerMile, t.samsaraKm, t.documentId, t.reviewStatus,
    ),
    p(`DELETE FROM trip_expense_units WHERE expense_id IN (SELECT id FROM trip_expenses WHERE trip_id = ?)`, t.id),
    p(`DELETE FROM trip_expenses WHERE trip_id = ?`, t.id),
    p(`DELETE FROM trip_numbers WHERE trip_id = ?`, t.id),
    p(`DELETE FROM trip_drivers WHERE trip_id = ?`, t.id),
    p(`DELETE FROM trip_fuel_lines WHERE trip_id = ?`, t.id),
    p(`DELETE FROM trip_stops WHERE trip_id = ?`, t.id),
    p(`DELETE FROM trip_layovers WHERE trip_id = ?`, t.id),
  ]
  t.tripNumbers.forEach((n, i) => stmts.push(p(`INSERT INTO trip_numbers (trip_id, position, number) VALUES (?, ?, ?)`, t.id, i, n)))
  t.drivers.forEach((d, i) => stmts.push(p(`INSERT INTO trip_drivers (trip_id, position, driver_id, read_text, confidence) VALUES (?, ?, ?, ?, ?)`, t.id, i, d.id, d.read, d.confidence)))
  t.fuel.forEach((f, i) =>
    stmts.push(p(`INSERT INTO trip_fuel_lines (id, trip_id, position, kind, line_date, at, station, city, region, qty, qty_unit, lat, lon) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, f.id, t.id, i, f.kind, f.date, f.at, f.station, f.city, f.region, f.qty, f.qtyUnit, f.lat, f.lon)),
  )
  t.stops.forEach((s, i) =>
    stmts.push(p(`INSERT INTO trip_stops (id, trip_id, position, stop_date, city, region, customer, trailer_id, raw_trailer_text, marks) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, s.id, t.id, i, s.date, s.city, s.region, s.customer, s.trailerId, s.rawTrailerText, JSON.stringify(s.marks))),
  )
  t.expenses.forEach((e, i) => {
    const m = e.money
    stmts.push(
      p(
        `INSERT INTO trip_expenses (id, trip_id, position, expense_date, raw_unit_text, description, category, cad_written_minor, usd_written_minor, location,
           amount_original_minor, currency_original, currency_source, amount_cad_minor, fx_rate_micro, fx_rate_date, fx_provisional)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        e.id, t.id, i, e.date, e.rawUnitText, e.description, e.category, e.cadWrittenMinor, e.usdWrittenMinor, e.location,
        m.amountOriginalMinor, m.currencyOriginal, m.currencySource, m.amountCadMinor, m.fxRateMicro, m.fxRateDate, m.fxProvisional ? 1 : 0,
      ),
    )
    e.unitIds.forEach((u, k) => stmts.push(p(`INSERT OR IGNORE INTO trip_expense_units (expense_id, unit_id, position) VALUES (?, ?, ?)`, e.id, u, k)))
  })
  t.layovers.forEach((l, i) => stmts.push(p(`INSERT INTO trip_layovers (id, trip_id, position, from_date, to_date, location) VALUES (?, ?, ?, ?, ?, ?)`, l.id, t.id, i, l.from, l.to, l.location)))
  return stmts
}

/** Replace the dispatches on an envelope. A dispatch can be on one envelope only (UNIQUE), so a clash fails the batch. */
export function tripLinkStmts(db: D1Database, tripId: string, dispatchIds: string[], linkedBy: 'trip_number' | 'confirmed'): D1PreparedStatement[] {
  return [
    db.prepare(`DELETE FROM trip_dispatches WHERE trip_id = ?`).bind(tripId),
    ...dispatchIds.map((d) => db.prepare(`INSERT INTO trip_dispatches (trip_id, dispatch_id, linked_by) VALUES (?, ?, ?)`).bind(tripId, d, linkedBy)),
  ]
}

export const newTripId = () => uuidv7()

// ------------------------------------------------------------------ the world

interface UnitDb {
  id: string
  unit_number: string
  kind: UnitKind
  status: string
}

async function lookups(db: D1Database) {
  const [units, drivers, flags, purchases] = await db.batch([
    db.prepare(`SELECT id, unit_number, kind, status FROM units`),
    db.prepare(`SELECT id, name, pay_per_mile_minor FROM drivers`),
    db.prepare(`SELECT record_id, rule FROM data_flags WHERE record_table = 'trips' AND status = 'open'`),
    db.prepare(
      `SELECT p.id, p.trip_id, p.trip_line_id, p.purchased_at, p.kind, p.litres, p.amount_cad_minor, p.check_status, p.unit_id, u.kind AS unit_kind
         FROM fuel_purchases p LEFT JOIN units u ON u.id = p.unit_id WHERE p.trip_id IS NOT NULL`,
    ),
  ])
  return {
    units: units!.results as unknown as UnitDb[],
    drivers: drivers!.results as unknown as { id: string; name: string; pay_per_mile_minor: number | null }[],
    flags: flags!.results as unknown as { record_id: string; rule: string }[],
    purchases: purchases!.results as unknown as { id: string; trip_id: string; trip_line_id: string | null; purchased_at: string; kind: string; litres: number; amount_cad_minor: number | null; check_status: string | null; unit_id: string | null; unit_kind: UnitKind | null }[],
  }
}

function worldFrom(l: Awaited<ReturnType<typeof lookups>>, dispatches: Map<string, Dispatch>): TripWorld & { unitNumber(id: string): string | undefined; units: Map<string, UnitDb> } {
  const unitMap = new Map(l.units.map((u) => [u.id, u]))
  const driverMap = new Map(l.drivers.map((d) => [d.id, { id: d.id, name: d.name, payPerMileMinor: d.pay_per_mile_minor }]))
  const open = new Map<string, number>()
  const samsara = new Set<string>()
  for (const f of l.flags) {
    open.set(f.record_id, (open.get(f.record_id) ?? 0) + 1)
    if (SAMSARA_RULES.includes(f.rule)) samsara.add(f.record_id)
  }
  const byTrip = new Map<string, TripPurchase[]>()
  const byLine = new Map<string, string>()
  for (const p of l.purchases) {
    if (p.check_status === 'duplicate') continue
    // A card in a trailer is the reefer card: its diesel is reefer fuel charged to that trailer.
    const product: FuelKind = p.kind === 'def' ? 'def' : p.unit_kind === 'trailer' ? 'reefer' : 'diesel'
    const row: TripPurchase = { id: p.id, at: p.purchased_at, product, litres: p.litres, cadMinor: p.amount_cad_minor ?? 0, trailerId: product === 'reefer' ? p.unit_id : null }
    ;(byTrip.get(p.trip_id) ?? byTrip.set(p.trip_id, []).get(p.trip_id)!).push(row)
    if (p.trip_line_id) byLine.set(p.trip_line_id, p.id)
  }
  const unitRef = (id: string): UnitRef => {
    const u = unitMap.get(id)
    return { id, unitNumber: u?.unit_number ?? '?', kind: u?.kind ?? 'truck' }
  }
  return {
    hasUnit: (id) => unitMap.has(id),
    unitRef,
    unitNumber: (id) => unitMap.get(id)?.unit_number,
    units: unitMap,
    driver: (id) => driverMap.get(id),
    dispatchViews: (ids) => ids.map((id) => dispatches.get(id)).filter((d): d is Dispatch => !!d),
    purchasesFor: (tripId) => byTrip.get(tripId) ?? [],
    purchaseIdForLine: (lineId) => byLine.get(lineId) ?? null,
    openFlags: (id) => open.get(id) ?? 0,
    samsaraFlagged: (id) => samsara.has(id),
  }
}

/** Everything a view of these trips needs, loaded up front so the shared (synchronous) model can run. */
export async function buildTripWorld(db: D1Database, trips: readonly TripRow[]) {
  const l = await lookups(db)
  const ids = [...new Set(trips.flatMap((t) => t.dispatchIds))]
  const dispatches = new Map((await withDeadMiles(db, await loadDispatchesByIds(db, ids))).map((d) => [d.id, d]))
  return worldFrom(l, dispatches)
}

/** The world for monthly reports: all trips, cost rows, counts and the dispatch tie-out. */
export async function buildMonthlyWorld(db: D1Database): Promise<MonthlyWorld & { allTrips: TripRow[] }> {
  const allTrips = await loadTripRows(db)
  const base = await buildTripWorld(db, allTrips)
  const [pos, wos, dispatches] = await db.batch([
    db.prepare(`SELECT unit_id, po_date, amount_cad_minor FROM purchase_orders WHERE review_status = 'approved' AND po_status = 'filled' AND po_date IS NOT NULL`),
    db.prepare(`SELECT wu.unit_id, w.opened_on FROM work_orders w JOIN work_order_units wu ON wu.work_order_id = w.id WHERE w.review_status = 'approved' AND w.rejected_at IS NULL AND w.opened_on IS NOT NULL`),
    db.prepare(`SELECT d.id, d.seq, c.name AS customer, d.pickup_on, d.delivery_on, d.unit_id FROM dispatches d JOIN customers c ON c.id = d.customer_id`),
  ])
  const poRows = pos!.results as unknown as { unit_id: string | null; po_date: string; amount_cad_minor: number | null }[]
  const woRows = wos!.results as unknown as { unit_id: string; opened_on: string }[]
  const dRows = dispatches!.results as unknown as { id: string; seq: number; customer: string; pickup_on: string; delivery_on: string | null; unit_id: string | null }[]
  const today = localDay(Date.now()) // business days are Winnipeg days
  const inR = (d: string, r: { from: string; to: string }) => d >= r.from && d <= r.to

  const tieOut = (range: { from: string; to: string }): TieOut => {
    const known = new Set(dRows.map((d) => dispatchNumber(d.seq)))
    const linked = new Set(allTrips.flatMap((t) => t.dispatchIds))
    const written = new Set(allTrips.flatMap((t) => t.tripNumbers))
    const cutoff = addDays(today, -ENVELOPE_GRACE_DAYS)
    return {
      numbersWithoutDispatch: allTrips.filter((t) => t.reviewStatus === 'approved' && inR(t.endDate, range)).flatMap((t) => t.tripNumbers.filter((n) => !known.has(n)).map((number) => ({ number, tripId: t.id }))),
      dispatchesWithoutEnvelope: dRows
        .filter((d) => !linked.has(d.id) && !written.has(dispatchNumber(d.seq)) && (d.delivery_on ?? d.pickup_on) < cutoff && inR(d.pickup_on, range))
        .map((d) => ({ id: d.id, number: dispatchNumber(d.seq), customer: { name: d.customer }, pickupOn: d.pickup_on, unit: d.unit_id ? { id: d.unit_id } : null })),
    }
  }

  return {
    ...base,
    allTrips,
    today,
    trips: () => allTrips,
    activeUnits: () => [...base.units.values()].filter((u) => u.status === 'active'),
    approvedSpendRows: (range) => poRows.filter((p) => p.amount_cad_minor != null && inR(p.po_date, range)).map((p) => ({ unitId: p.unit_id, date: p.po_date, cadMinor: p.amount_cad_minor! })),
    workOrderCount: (unitId, range) => woRows.filter((w) => w.unit_id === unitId && inR(w.opened_on, range)).length,
    purchaseOrderCount: (unitId, range) => poRows.filter((p) => p.unit_id === unitId && inR(p.po_date, range)).length,
    tieOut,
  }
}
