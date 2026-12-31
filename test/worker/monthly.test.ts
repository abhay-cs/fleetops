import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeEach, describe, expect, it } from 'vitest'
import { kmToMiles } from '../../shared/units'
import type { TripRow } from '../../shared/tripModel'
import type { Customer, Dispatch, DispatchDetail, FleetMilesSplit, FleetMonthly, LaneSummary, Location, Money, Trip, UnitMonthlyReport, UnitMonthlySeries } from '../../shared/types'
import worker from '../../worker/index'
import { newTripId, tripLinkStmts, tripSaveStmts } from '../../worker/trips/repo'
import { tieOutItems } from '../../worker/trips/tieOut'

async function call(path: string, method = 'GET', body?: unknown) {
  const ctx = createExecutionContext()
  const res = await worker.fetch(
    new Request(`https://fleet.test/api${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }) as Request<unknown, IncomingRequestCfProperties>,
    { ...env, ENVIRONMENT: 'development', DEV_USER_EMAIL: 'ops@example.com', ORS_API_KEY: '', GOOGLE_PLACES_KEY: '' },
    ctx,
  )
  await waitOnExecutionContext(ctx)
  return res
}
const json = async <T>(res: Response) => (await res.json()) as T

const WPG = { address: '1000 Logan Ave, Winnipeg, MB', city: 'Winnipeg', region: 'MB', country: 'CA', lat: 49.91, lon: -97.2, placeId: 'g-wpg', precision: 'address' }
const REG = { address: '200 Ring Rd, Regina, SK', city: 'Regina', region: 'SK', country: 'CA', lat: 50.45, lon: -104.62, placeId: null, precision: 'city' }

const cad = (minor: number): Money => ({ amountOriginalMinor: minor, currencyOriginal: 'CAD', currencySource: 'explicit', amountCadMinor: minor, fxRateMicro: null, fxRateDate: null, fxProvisional: false })

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM trip_dispatches`),
    env.DB.prepare(`DELETE FROM trip_expense_units`),
    env.DB.prepare(`DELETE FROM trip_expenses`),
    env.DB.prepare(`DELETE FROM trip_numbers`),
    env.DB.prepare(`DELETE FROM trip_drivers`),
    env.DB.prepare(`DELETE FROM trip_fuel_lines`),
    env.DB.prepare(`DELETE FROM trip_stops`),
    env.DB.prepare(`DELETE FROM trip_layovers`),
    env.DB.prepare(`DELETE FROM fuel_purchases`),
    env.DB.prepare(`DELETE FROM fuel_uploads`),
    env.DB.prepare(`DELETE FROM trips`),
    env.DB.prepare(`DELETE FROM data_flags WHERE record_table = 'trips'`),
    env.DB.prepare(`DELETE FROM app_settings`),
    env.DB.prepare(`DELETE FROM dispatch_edits`),
    env.DB.prepare(`DELETE FROM order_edits`),
    env.DB.prepare(`DELETE FROM dispatch_charges`),
    env.DB.prepare(`DELETE FROM order_trips`),
    env.DB.prepare(`DELETE FROM order_customers`),
    env.DB.prepare(`DELETE FROM orders`),
    env.DB.prepare(`DELETE FROM dispatch_dead_miles`),
    env.DB.prepare(`DELETE FROM dispatches`),
    env.DB.prepare(`DELETE FROM locations`),
    env.DB.prepare(`DELETE FROM customers`),
    env.DB.prepare(`DELETE FROM route_cache`),
    env.DB.prepare(`DELETE FROM purchase_order_lines`),
    env.DB.prepare(`DELETE FROM purchase_orders`),
    env.DB.prepare(`DELETE FROM work_order_units`),
    env.DB.prepare(`DELETE FROM work_orders`),
    env.DB.prepare(`DELETE FROM drivers`),
    env.DB.prepare(`DELETE FROM unit_aliases`),
    env.DB.prepare(`DELETE FROM units`),
    env.DB.prepare(`DELETE FROM fx_rates`),
    env.DB.prepare(`INSERT INTO units (id, unit_number, kind, status) VALUES ('u1', '7102', 'truck', 'active'), ('u2', '7107', 'truck', 'active'), ('u3', '7111', 'truck', 'active'), ('t1', 'R5007', 'trailer', 'active')`),
    env.DB.prepare(`INSERT INTO drivers (id, name, status, pay_per_mile_minor) VALUES ('d1', 'Ravi Patel', 'active', 55), ('d2', 'Chen Wei', 'active', 50)`),
  ])
})

const trip = (over: Partial<TripRow> = {}): TripRow => ({
  id: newTripId(),
  tripNumbers: [],
  unitId: 'u1',
  rawUnitText: '7102',
  drivers: [{ id: 'd1', read: 'Ravi Patel', confidence: 0.9 }],
  startDate: '2026-10-05',
  endDate: '2026-10-08',
  startAt: '2026-10-05T13:00:00.000Z',
  endAt: '2026-10-08T23:00:00.000Z',
  odometerStartKm: 100_000,
  odometerEndKm: 101_000,
  personalKm: 0,
  rateMinorPerMile: null,
  dispatchIds: [],
  fuel: [],
  stops: [],
  expenses: [],
  layovers: [],
  samsaraKm: null,
  reviewStatus: 'approved',
  documentId: null,
  ...over,
})

const save = (t: TripRow) => env.DB.batch(tripSaveStmts(env.DB, t))
const stop = (id: string, date: string, trailerId: string | null = 't1'): TripRow['stops'][number] => ({ id, date, city: 'Winnipeg', region: 'MB', customer: 'Prairie Cold Foods', trailerId, rawTrailerText: trailerId ? 'R5007' : '', marks: ['loaded'] })
const fuelLine = (id: string, kind: 'diesel' | 'reefer' | 'def', qty: number, qtyUnit: 'L' | 'gal' = 'L'): TripRow['fuel'][number] => ({ id, kind, date: '2026-10-06', at: '2026-10-06T15:00:00.000Z', station: 'Co-op', city: 'Brandon', region: 'MB', qty, qtyUnit, lat: 0, lon: 0 })
const expense = (id: string, category: 'toll' | 'border' | 'scale' | 'other', date: string, minor: number, unitIds: string[] = ['u1']): TripRow['expenses'][number] => ({
  id, date, unitIds, rawUnitText: unitIds.join('/'), description: category, category, cadWrittenMinor: minor, usdWrittenMinor: null, money: cad(minor), location: '',
})

let uploads = 0
/** A Petro-Pass purchase already attached to a trip: a truck's diesel/DEF, or (card in a trailer) reefer fuel. */
async function purchase(tripId: string, unitId: string, kind: 'diesel' | 'def', litres: number, cadMinor: number, at = '2026-10-06T15:00:00.000Z') {
  const id = `fp-${++uploads}`
  await env.DB.prepare(`INSERT OR IGNORE INTO fuel_uploads (id, filename, sha256, status) VALUES ('fu-1', 'f', 'x', 'applied')`).run()
  await env.DB.prepare(
    `INSERT INTO fuel_purchases (id, upload_id, card, unit_id, purchased_at, local_date, station, city, region, country, product_raw, kind, litres, gross_minor, dedupe_key, amount_original_minor, currency_original, amount_cad_minor, trip_id, check_status)
     VALUES (?, 'fu-1', '0003', ?, ?, ?, 'Co-op', 'Brandon', 'MB', 'CA', ?, ?, ?, ?, ?, ?, 'CAD', ?, ?, 'matched')`,
  )
    .bind(id, unitId, at, at.slice(0, 10), kind.toUpperCase(), kind, litres, cadMinor, `k-${id}`, cadMinor, cadMinor, tripId)
    .run()
}

async function approvedPo(id: string, unitId: string | null, date: string, cadMinor: number | null, status = 'filled', review = 'approved') {
  await env.DB.prepare(
    `INSERT INTO purchase_orders (id, ledger, po_number, po_date, charge_target, unit_id, po_status, review_status, amount_original_minor, currency_original, currency_source, amount_cad_minor)
     VALUES (?, 'main', ?, ?, 'unit', ?, ?, ?, ?, 'CAD', 'explicit', ?)`,
  )
    .bind(id, id, date, unitId, status, review, cadMinor, cadMinor)
    .run()
}

async function dispatch(o: { price: number; pay: number; km: number; pickupOn: string; deliveryOn: string; driverId?: string; unitId?: string }) {
  const customers = await json<Customer[]>(await call('/customers'))
  const customer = customers[0] ?? (await json<Customer>(await call('/customers', 'POST', { name: 'Prairie Cold Foods', defaultCurrency: 'CAD', defaultRateType: 'flat' })))
  const wpg = await json<Location>(await call('/locations', 'POST', WPG))
  const reg = await json<Location>(await call('/locations', 'POST', REG))
  const res = await call('/dispatches', 'POST', {
    customerId: customer.id, originId: wpg.id, destinationId: reg.id, portId: null, rateType: 'flat', unitPriceMinor: o.price, currency: 'CAD',
    driverId: o.driverId ?? 'd1', driverPayType: 'flat', driverPayMinor: o.pay, unitId: o.unitId ?? 'u1', pickupOn: o.pickupOn, deliveryOn: o.deliveryOn,
  })
  expect(res.status).toBe(201)
  const d = await json<Dispatch>(res)
  await env.DB.prepare(`UPDATE dispatches SET planned_km = ? WHERE id = ?`).bind(o.km, d.id).run() // a known distance: the route estimate would make the arithmetic hard to follow
  return { ...d, plannedKm: o.km }
}
const link = (t: TripRow, ...ids: string[]) => env.DB.batch(tripLinkStmts(env.DB, t.id, ids, 'trip_number'))

/**
 * October 2026 for truck 7102 (+ trailer R5007, truck 7107 and 7111):
 *  trip A: load D-a (flat $2,500, pays $900, 800 km planned = 497 mi), 1,000 km on the odometer = 621 mi → 124 empty mi.
 *  trip B: load D-b (flat $1,800, pays $600, 400 km planned = 249 mi), 600 km = 373 mi → 124 empty mi.
 *  trip C: waiting for review (never added up).
 */
async function october() {
  const da = await dispatch({ price: 250_000, pay: 90_000, km: 800, pickupOn: '2026-10-05', deliveryOn: '2026-10-08' })
  const db = await dispatch({ price: 180_000, pay: 60_000, km: 400, pickupOn: '2026-10-12', deliveryOn: '2026-10-14' })
  const a = trip({
    tripNumbers: [da.number],
    dispatchIds: [da.id],
    fuel: [fuelLine('fa1', 'diesel', 400), fuelLine('fa2', 'reefer', 100), fuelLine('fa3', 'def', 20)],
    stops: [stop('sa', '2026-10-05')],
    expenses: [expense('ea1', 'toll', '2026-10-06', 5_000), expense('ea2', 'other', '2026-10-07', 2_000)],
  })
  const b = trip({
    tripNumbers: [db.number],
    dispatchIds: [db.id],
    startDate: '2026-10-12',
    endDate: '2026-10-14',
    startAt: '2026-10-12T13:00:00.000Z',
    endAt: '2026-10-14T23:00:00.000Z',
    odometerStartKm: 101_000,
    odometerEndKm: 101_600,
    fuel: [fuelLine('fb1', 'diesel', 100, 'gal')],
    stops: [stop('sb', '2026-10-12')],
    expenses: [expense('eb1', 'border', '2026-10-13', 3_000, ['u1', 't1'])],
  })
  const c = trip({ tripNumbers: ['9999'], reviewStatus: 'needs_review', startDate: '2026-10-15', endDate: '2026-10-16', startAt: '2026-10-15T13:00:00.000Z', endAt: '2026-10-16T23:00:00.000Z', rateMinorPerMile: 285 })
  const september = trip({ tripNumbers: ['9998'], startDate: '2026-09-20', endDate: '2026-09-22', startAt: '2026-09-20T13:00:00.000Z', endAt: '2026-09-22T23:00:00.000Z', rateMinorPerMile: 300 })
  for (const t of [a, b, c, september]) await save(t)
  await link(a, da.id)
  await link(b, db.id)
  await purchase(a.id, 'u1', 'diesel', 400, 40_000)
  await purchase(a.id, 'u1', 'def', 20, 1_500)
  await purchase(a.id, 't1', 'diesel', 100, 10_000) // the card in the trailer: reefer fuel, charged to R5007
  await purchase(b.id, 'u1', 'diesel', 378.54, 30_000, '2026-10-13T15:00:00.000Z')
  // Repairs: only approved, filled POs dated in the month and on the unit.
  await approvedPo('po-1', 'u1', '2026-10-10', 12_345)
  await approvedPo('po-2', 'u1', '2026-10-11', 5_000, 'filled', 'needs_review') // not approved
  await approvedPo('po-3', 'u1', '2026-09-30', 7_000) // last month
  await approvedPo('po-4', 'u1', '2026-10-12', null, 'issued', 'draft') // a blank, pre-issued number
  await approvedPo('po-5', 'u2', '2026-10-12', 9_999) // another truck
  await approvedPo('po-6', 't1', '2026-10-03', 2_000) // the trailer's own repair
  await approvedPo('po-7', 'u3', '2026-10-09', 4_000) // a truck with repairs and no trips
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO work_orders (id, opened_on, repairs_text, review_status) VALUES ('w1', '2026-10-09', 'Brakes', 'approved'), ('w2', '2026-10-09', 'Tires', 'needs_review')`),
    env.DB.prepare(`INSERT INTO work_order_units (work_order_id, unit_id) VALUES ('w1', 'u1'), ('w2', 'u1')`),
  ])
  return { da, db, a, b, c }
}

const monthly = async (unit: string, qs = 'month=2026-10') => json<UnitMonthlyReport>(await call(`/units/${unit}/monthly?${qs}`))

describe('GET /api/units/:id/monthly', () => {
  it('adds up two approved trips: earnings from the linked dispatches, fuel, tolls, driver pay and approved-PO repairs', async () => {
    const { da, db, a, b } = await october()
    const r = await monthly('u1')
    expect(r.unit).toMatchObject({ unitNumber: '7102', kind: 'truck' })
    expect(r.month).toBe('2026-10')
    expect(r.rows.map((x) => x.tripId)).toEqual([a.id, b.id]) // oldest first
    expect(r.rows[0]).toMatchObject({ tripNumbers: [da.number], startKm: 100_000, endKm: 101_000, km: 1000, earningsCadMinor: 250_000, fuelL: 400, reeferL: 100, defL: 20, fuelCadMinor: 41_500, tollsCadMinor: 5_000, otherCadMinor: 2_000, reviewStatus: 'approved' })
    expect(r.rows[1]).toMatchObject({ tripNumbers: [db.number], km: 600, earningsCadMinor: 180_000, fuelCadMinor: 30_000, tollsCadMinor: 1_500, otherCadMinor: 0 }) // the border fee is split with the trailer
    expect(r.rows[1]!.fuelL).toBeCloseTo(378.54, 2) // 100 US gallons, converted in code
    expect(r.totals).toMatchObject({ km: 1600, earningsCadMinor: 430_000, fuelCadMinor: 71_500, tollsCadMinor: 6_500, otherCadMinor: 2_000, reeferL: 100, defL: 20 })
    expect(r.totals.miles).toBeCloseTo(kmToMiles(1600), 5)
    expect(r.totals.earningsPerMileMinor).toBeCloseTo(430_000 / kmToMiles(1600), 3)
    expect(r.totals.kmPerL).toBeCloseTo(1600 / (400 + 378.54), 3)
    // Driver pay: each load's pay from its dispatch, plus the 124 empty miles on each trip at Ravi's 55¢.
    expect(r.rows.map((x) => x.driverPayCadMinor)).toEqual([90_000 + 124 * 55, 60_000 + 124 * 55])
    expect(r.costs).toMatchObject({ fuelCadMinor: 71_500, repairsCadMinor: 12_345, tollsCadMinor: 6_500, otherCadMinor: 2_000, driverPayCadMinor: 163_640, workOrders: 1, purchaseOrders: 1 })
    expect(r.costs.totalCadMinor).toBe(71_500 + 12_345 + 6_500 + 2_000 + 163_640)
    expect(r.marginCadMinor).toBe(430_000 - r.costs.totalCadMinor)
    expect(r.costPerKmMinor).toBeCloseTo(r.costs.totalCadMinor / 1600, 5)
    expect(r.excludedTrips).toBe(1) // trip C is still waiting for review
    expect(r.months).toEqual(expect.arrayContaining(['2026-10', '2026-09']))
  })

  it('counts only approved filled POs as repairs, the same spend the unit page shows as maintenance', async () => {
    await october()
    const profile = await json<{ spendByMonth: { month: string; values: Record<string, number> }[] }>(await call('/units/u1?to=2026-10-31'))
    const oct = profile.spendByMonth.find((m) => m.month === '2026-10')!
    const sep = profile.spendByMonth.find((m) => m.month === '2026-09')!
    const sum = (m: { values: Record<string, number> }) => Object.values(m.values).reduce((x, y) => x + y, 0)
    expect((await monthly('u1')).costs.repairsCadMinor).toBe(sum(oct))
    expect((await monthly('u1', 'month=2026-09')).costs.repairsCadMinor).toBe(sum(sep))
    expect(sum(oct)).toBe(12_345)
    expect(sum(sep)).toBe(7_000)
  })

  it('shows a trailer the trips that pulled it: its reefer fuel, the truck that pulled it, and its own repairs', async () => {
    const { a, b } = await october()
    const r = await monthly('t1')
    expect(r.unit).toMatchObject({ unitNumber: 'R5007', kind: 'trailer' })
    expect(r.rows.map((x) => x.tripId)).toEqual([a.id, b.id])
    expect(r.rows.map((x) => x.truck?.unitNumber)).toEqual(['7102', '7102'])
    expect(r.rows[0]).toMatchObject({ reeferL: 100, fuelCadMinor: 10_000, earningsCadMinor: 0, driverPayCadMinor: 0, fuelL: 0 })
    expect(r.rows[1]).toMatchObject({ reeferL: 0, fuelCadMinor: 0, tollsCadMinor: 1_500 }) // half of the shared border fee
    expect(r.totals).toMatchObject({ reeferL: 100, fuelCadMinor: 10_000, tollsCadMinor: 1_500, earningsCadMinor: 0 })
    expect(r.costs).toMatchObject({ repairsCadMinor: 2_000, totalCadMinor: 10_000 + 2_000 + 1_500 })
    expect(r.marginCadMinor).toBeNull()
    expect(r.tieOut).toBeNull()
  })

  it('splits a team trip’s driver pay equally on the trip, while the report carries the whole pay for the run', async () => {
    const d = await dispatch({ price: 200_000, pay: 80_000, km: 800, pickupOn: '2026-10-05', deliveryOn: '2026-10-08' })
    const t = trip({ tripNumbers: [d.number], dispatchIds: [d.id], drivers: [{ id: 'd1', read: 'Ravi Patel', confidence: 1 }, { id: 'd2', read: 'Chen Wei', confidence: 1 }] })
    await save(t)
    await link(t, d.id)
    const view = await json<Trip>(await call(`/trips/${t.id}`))
    expect(view.driverPay).toMatchObject({ teamTrip: true, loadsCadMinor: 80_000, emptyMiles: 124, emptyRateMinor: 55 })
    expect(view.driverPay.totalCadMinor).toBe(80_000 + 124 * 55)
    expect(view.driverPay.perDriverCadMinor).toBe(Math.round((80_000 + 124 * 55) / 2))
    const r = await monthly('u1')
    expect(r.rows[0]!.driverPayCadMinor).toBe(80_000 + 124 * 55)
    expect(r.costs.driverPayCadMinor).toBe(80_000 + 124 * 55)
  })

  it('lists a trip number with no dispatch and a delivered dispatch with no envelope on the truck’s report', async () => {
    const d = await dispatch({ price: 100_000, pay: 40_000, km: 400, pickupOn: '2026-10-01', deliveryOn: '2026-10-02', unitId: 'u2' })
    await save(trip({ unitId: 'u2', rawUnitText: '7107', tripNumbers: ['7777'], rateMinorPerMile: 285 }))
    const r = await monthly('u2')
    expect(r.tieOut?.numbersWithoutDispatch).toEqual([expect.objectContaining({ number: '7777' })])
    expect(r.tieOut?.dispatchesWithoutEnvelope).toEqual([expect.objectContaining({ id: d.id, number: d.number, customer: 'Prairie Cold Foods', pickupOn: '2026-10-01' })])
  })

  it('answers 404 with the plain message for an unknown unit, 422 for a bad month, and an empty report for a unit with nothing yet', async () => {
    const missing = await call('/units/nope/monthly?month=2026-10')
    expect(missing.status).toBe(404)
    expect(await json(missing)).toEqual({ error: 'No trips or spend recorded for this unit yet.' })
    expect((await call('/units/u1/monthly?month=2026-13')).status).toBe(422)
    expect((await call('/units/u1/monthly?month=october')).status).toBe(422)
    const empty = await monthly('u2')
    expect(empty).toMatchObject({ month: '2026-10', rows: [], excludedTrips: 0, marginCadMinor: 0 })
    expect(empty.totals).toMatchObject({ earningsCadMinor: 0, km: 0 })
  })

  it('without a month, opens on the last complete month that has data', async () => {
    await october()
    const r = await json<UnitMonthlyReport>(await call('/units/u1/monthly'))
    expect(r.months[0]).toBeDefined()
    expect(r.month).toMatch(/^\d{4}-\d{2}$/)
    expect(r.months).toContain(r.month)
  })
})

describe('GET /api/units/:id/monthly-series', () => {
  it('has one point per month of the range, and a whole month adds up to that month’s report', async () => {
    const { b } = await october()
    const series = await json<UnitMonthlySeries>(await call('/units/u1/monthly-series?from=2026-09-01&to=2026-10-31'))
    expect(series.points.map((p) => p.month)).toEqual(['2026-09', '2026-10'])
    for (const p of series.points) {
      const r = await monthly('u1', `month=${p.month}`)
      expect(p).toMatchObject({ trips: r.rows.length, earningsCadMinor: r.totals.earningsCadMinor, km: r.totals.km, fuelCadMinor: r.totals.fuelCadMinor, repairsCadMinor: r.costs.repairsCadMinor, totalCostCadMinor: r.costs.totalCadMinor, marginCadMinor: r.marginCadMinor })
    }
    expect(series.points[0]!.partial).toBe(false)
    // A range starting mid-month counts only the days inside it: trip A (ended Oct 8) drops out, trip B stays.
    const cut = await json<UnitMonthlySeries>(await call('/units/u1/monthly-series?from=2026-10-09&to=2026-10-31'))
    expect(cut.points).toHaveLength(1)
    expect(cut.points[0]).toMatchObject({ month: '2026-10', partial: true, trips: 1, km: 600, earningsCadMinor: 180_000, repairsCadMinor: 12_345 })
    expect(b.endDate).toBe('2026-10-14')
  })

  it('refuses a bad range and an unknown unit', async () => {
    expect((await call('/units/u1/monthly-series?from=2026-10-31&to=2026-10-01')).status).toBe(422)
    expect((await call('/units/u1/monthly-series?from=oct&to=2026-10-01')).status).toBe(422)
    expect((await call('/units/nope/monthly-series?from=2026-10-01&to=2026-10-31')).status).toBe(404)
  })
})

describe('GET /api/analytics/fleet-monthly', () => {
  it('has one row per unit with trips or repairs, and every row matches that unit’s own report', async () => {
    await october()
    await save(trip({ unitId: 'u2', rawUnitText: '7107', tripNumbers: ['6001'], rateMinorPerMile: 285, startDate: '2026-10-20', endDate: '2026-10-21', startAt: '2026-10-20T13:00:00.000Z', endAt: '2026-10-21T20:00:00.000Z' }))
    const fleet = await json<FleetMonthly>(await call('/analytics/fleet-monthly?month=2026-10'))
    expect(fleet.month).toBe('2026-10')
    expect(fleet.rows.map((x) => x.unit.unitNumber)).toEqual(['7102', '7107', '7111', 'R5007']) // trucks first, then trailers; 7111 has repairs only
    for (const row of fleet.rows) {
      const r = await monthly(row.unit.id)
      expect(row).toMatchObject({
        trips: r.rows.length,
        km: r.totals.km,
        earningsCadMinor: r.totals.earningsCadMinor,
        fuelCadMinor: r.totals.fuelCadMinor,
        tollsCadMinor: r.totals.tollsCadMinor,
        otherCadMinor: r.totals.otherCadMinor,
        driverPayCadMinor: r.totals.driverPayCadMinor,
        repairsCadMinor: r.costs.repairsCadMinor,
        totalCostCadMinor: r.costs.totalCadMinor,
        marginCadMinor: r.marginCadMinor,
      })
      expect(row.miles).toBeCloseTo(r.totals.miles, 6)
    }
    const u1 = fleet.rows.find((x) => x.unit.unitNumber === '7102')!
    expect(u1).toMatchObject({ trips: 2, earningsCadMinor: 430_000, repairsCadMinor: 12_345 })
    expect(fleet.rows.find((x) => x.unit.unitNumber === '7111')).toMatchObject({ trips: 0, repairsCadMinor: 4_000, totalCostCadMinor: 4_000 })
  })

  it('filters by truck or trailer', async () => {
    await october()
    const numbers = async (kind: string) => (await json<FleetMonthly>(await call(`/analytics/fleet-monthly?month=2026-10&kind=${kind}`))).rows.map((x) => x.unit.unitNumber)
    expect(await numbers('trailer')).toEqual(['R5007'])
    expect(await numbers('truck')).toEqual(['7102', '7107', '7111'])
    expect((await call('/analytics/fleet-monthly?month=bad')).status).toBe(422)
  })

  it('stays quick with a few hundred trips', async () => {
    const t0 = Date.now()
    const trips: TripRow[] = []
    for (let i = 0; i < 300; i++) {
      const day = String(1 + (i % 27)).padStart(2, '0')
      trips.push(
        trip({
          unitId: i % 2 ? 'u1' : 'u2',
          rawUnitText: i % 2 ? '7102' : '7107',
          tripNumbers: [String(5000 + i)],
          startDate: `2026-10-${day}`,
          endDate: `2026-10-${day}`,
          startAt: `2026-10-${day}T13:00:00.000Z`,
          endAt: `2026-10-${day}T23:00:00.000Z`,
          odometerStartKm: 100_000 + i * 500,
          odometerEndKm: 100_450 + i * 500,
          rateMinorPerMile: 285,
          fuel: [fuelLine(`pf-${i}`, 'diesel', 150)],
          stops: [stop(`ps-${i}`, `2026-10-${day}`)],
          expenses: [expense(`pe-${i}`, 'toll', `2026-10-${day}`, 1_000, [i % 2 ? 'u1' : 'u2'])],
        }),
      )
    }
    for (let i = 0; i < trips.length; i += 15) await env.DB.batch(trips.slice(i, i + 15).flatMap((t) => tripSaveStmts(env.DB, t)))
    const seeded = Date.now()
    const r = await monthly('u1')
    const fleet = await json<FleetMonthly>(await call('/analytics/fleet-monthly?month=2026-10'))
    const done = Date.now()
    expect(r.rows).toHaveLength(150)
    expect(r.totals.km).toBe(150 * 450)
    expect(fleet.rows.map((x) => x.unit.unitNumber)).toEqual(['7102', '7107', 'R5007'])
    expect(fleet.rows.find((x) => x.unit.unitNumber === 'R5007')!.trips).toBe(300) // the trailer was on every one
    console.info(`monthly: seeded 300 trips in ${seeded - t0} ms; unit report + fleet report in ${done - seeded} ms`)
    expect(done - seeded).toBeLessThan(15_000)
  })
})

describe('loaded vs dead miles', () => {
  it('splits approved sheets into loaded, dead, other empty and not linked, adding up to the odometer', async () => {
    const { da } = await october()
    // A drive to that load of 100 mi: part of the 124 empty miles on its sheet.
    await env.DB.prepare(
      `INSERT INTO dispatch_dead_miles (dispatch_id, unit_id, from_location_id, to_location_id, km, provider, source, updated_by)
       SELECT id, unit_id, destination_id, origin_id, 160.9344, 'ors', 'typed', 'x' FROM dispatches WHERE id = ?`,
    ).bind(da.id).run()
    const r = await monthly('u1')
    const s = r.milesSplit!
    expect(s.loaded + s.dead + s.otherEmpty + s.notLinked).toBe(s.miles)
    expect(Math.abs(s.miles - r.totals.miles)).toBeLessThanOrEqual(r.rows.length)
    expect(s.dead).toBe(100)
    expect((await monthly('t1')).milesSplit).toBeNull()

    // A sheet with only a typed rate has no load to split by: not called empty.
    await save(trip({ unitId: 'u2', rawUnitText: '7107', tripNumbers: ['6001'], rateMinorPerMile: 285, startDate: '2026-10-20', endDate: '2026-10-21', startAt: '2026-10-20T13:00:00.000Z', endAt: '2026-10-21T20:00:00.000Z' }))
    const fleet = await json<FleetMilesSplit>(await call('/analytics/miles-split?from=2026-10-01&to=2026-10-31'))
    const row = (n: string) => fleet.rows.find((x) => x.unit.unitNumber === n)!
    expect(row('7102')).toMatchObject(s)
    expect(row('7107')).toMatchObject({ loaded: 0, dead: 0, otherEmpty: 0, notLinked: row('7107').miles })
    expect(fleet.total.miles).toBe(row('7102').miles + row('7107').miles)
    expect((await json<FleetMilesSplit>(await call('/analytics/miles-split?from=2026-10-01&to=2026-10-31&unit=u2'))).rows).toHaveLength(1)
    expect((await json<FleetMilesSplit>(await call('/analytics/miles-split?from=2026-11-01&to=2026-11-30'))).rows).toEqual([])
    expect((await call('/analytics/miles-split?from=bad&to=2026-10-31')).status).toBe(422)
  })
})

describe('dispatch ↔ trip: tripSheetIds and actual', () => {
  it('shows the leg a dispatch ran on its envelope: miles, fuel, tolls/other and margin, the same as the trip review', async () => {
    const { da, db, a, b } = await october()
    const detail = await json<DispatchDetail>(await call(`/dispatches/${da.id}`))
    expect(detail.tripSheetIds).toEqual([a.id])
    const view = await json<Trip>(await call(`/trips/${a.id}`))
    const leg = view.legs.find((l) => l.dispatchId === da.id)!
    expect(detail.actual).toEqual({
      tripId: a.id,
      tripLabel: `Trip ${da.number} · 7102`,
      reviewStatus: 'approved',
      documentId: null,
      miles: 497, // the load's planned miles; the other 124 are the empty leg
      fuelCadMinor: leg.fuelCadMinor + leg.reeferCadMinor,
      tollsOtherCadMinor: 5_000 + 2_000, // both fall inside the load's dates
      deadMilesCadMinor: null,
      deadMilesPayCadMinor: null,
      marginCadMinor: leg.marginCadMinor,
    })
    expect(detail.actual!.marginCadMinor).toBe(250_000 - detail.actual!.fuelCadMinor - detail.actual!.tollsOtherCadMinor - 90_000)
    expect(detail.actual!.fuelCadMinor).toBeGreaterThan(10_000) // the reefer fuel went to this load
    const second = await json<DispatchDetail>(await call(`/dispatches/${db.id}`))
    expect(second.tripSheetIds).toEqual([b.id])
    expect(second.actual).toMatchObject({ tripId: b.id, miles: 249, tripLabel: `Trip ${db.number} · 7102` })
  })

  it('fills the list, and a dispatch with no envelope stays plain', async () => {
    const { da, db, a } = await october()
    const lonely = await dispatch({ price: 90_000, pay: 30_000, km: 300, pickupOn: '2026-10-20', deliveryOn: '2026-10-21' })
    const list = await json<Dispatch[]>(await call('/dispatches?from=2026-10-01&to=2026-10-31'))
    const by = new Map(list.map((d) => [d.id, d]))
    expect(by.get(da.id)).toMatchObject({ tripSheetIds: [a.id], actual: { miles: 497, reviewStatus: 'approved' } })
    expect(by.get(db.id)!.actual!.miles).toBe(249)
    expect(by.get(lonely.id)).toMatchObject({ tripSheetIds: [], actual: null })
    // The edit page of an unlinked dispatch and a PUT on a linked one both work, and the PUT keeps the link.
    const put = await call(`/dispatches/${da.id}`, 'PUT', {
      customerId: da.customer.id, originId: da.origin.id, destinationId: da.destination.id, portId: null, rateType: 'flat', unitPriceMinor: 250_000, currency: 'CAD',
      driverId: 'd1', driverPayType: 'flat', driverPayMinor: 90_000, unitId: 'u1', pickupOn: '2026-10-05', deliveryOn: '2026-10-09',
    })
    expect(put.status).toBe(200)
    expect((await json<DispatchDetail>(put)).tripSheetIds).toEqual([a.id])
  })

  it('keeps the lane summary working, with the actual $/mile from the linked dispatches', async () => {
    const { da } = await october()
    const lonely = await dispatch({ price: 90_000, pay: 30_000, km: 300, pickupOn: '2026-10-20', deliveryOn: '2026-10-21' })
    const lane = await json<{ lane: LaneSummary }>(await call(`/dispatches/lane?origin=${da.origin.id}&destination=${da.destination.id}`))
    expect(lane.lane.stats.trips).toBe(3)
    expect(lane.lane.stats.actualPerMileCadMinor).toBeCloseTo((250_000 + 180_000) / (497 + 249), 5) // only the two that ran
    expect(lane.lane.stats.marginPerMileCadMinor).not.toBeNull()
    const lanes = await json<LaneSummary[]>(await call(`/customers/${da.customer.id}/lanes`))
    expect(lanes).toHaveLength(1)
    expect(lanes[0]!.stats.actualPerMileCadMinor).toBeCloseTo((250_000 + 180_000) / (497 + 249), 5)
    expect(lanes[0]!.stats.last?.amountCadMinor).toBe(lonely.rate.amountCadMinor) // newest pickup
  })

  it('shows an unapproved envelope’s status on its dispatch', async () => {
    const d = await dispatch({ price: 100_000, pay: 40_000, km: 400, pickupOn: '2026-10-05', deliveryOn: '2026-10-08' })
    const t = trip({ tripNumbers: [d.number], dispatchIds: [d.id], reviewStatus: 'needs_review' })
    await save(t)
    await link(t, d.id)
    const detail = await json<DispatchDetail>(await call(`/dispatches/${d.id}`))
    expect(detail.actual).toMatchObject({ tripId: t.id, reviewStatus: 'needs_review' })
  })
})

describe('tieOutItems', () => {
  const TODAY = '2026-10-20'

  it('is quiet when nothing is out of step', async () => {
    expect(await tieOutItems(env.DB, TODAY)).toEqual([])
    const d = await dispatch({ price: 100_000, pay: 40_000, km: 400, pickupOn: '2026-10-05', deliveryOn: '2026-10-08' })
    const t = trip({ tripNumbers: [d.number], dispatchIds: [d.id] })
    await save(t)
    await link(t, d.id)
    expect(await tieOutItems(env.DB, TODAY)).toEqual([])
  })

  it('lists trip sheets with no load, trip numbers with no dispatch, and delivered dispatches with no envelope', async () => {
    const linked = await dispatch({ price: 100_000, pay: 40_000, km: 400, pickupOn: '2026-10-01', deliveryOn: '2026-10-02' })
    const old = await dispatch({ price: 100_000, pay: 40_000, km: 400, pickupOn: '2026-10-03', deliveryOn: '2026-10-04' }) // no envelope at all
    const recent = await dispatch({ price: 100_000, pay: 40_000, km: 400, pickupOn: '2026-10-18', deliveryOn: '2026-10-19' }) // within the week
    const written = await dispatch({ price: 100_000, pay: 40_000, km: 400, pickupOn: '2026-10-05', deliveryOn: '2026-10-06' }) // on an envelope that isn't linked yet
    const a = trip({ tripNumbers: [linked.number], dispatchIds: [linked.id] })
    const b = trip({ tripNumbers: [written.number], reviewStatus: 'needs_review' }) // no load, no rate
    const c = trip({ tripNumbers: ['7001', '7002'], rateMinorPerMile: 285 }) // approved, numbers dispatch never issued
    const d = trip({ tripNumbers: ['7003'], reviewStatus: 'needs_review', rateMinorPerMile: 285 }) // not approved yet: its number isn't called out
    for (const t of [a, b, c, d]) await save(t)
    await link(a, linked.id)

    const items = await tieOutItems(env.DB, TODAY)
    expect(items.map((x) => x.id)).toEqual(['trips_no_load', 'trip_number_no_dispatch', 'dispatch_no_envelope'])
    expect(items[0]).toEqual({
      id: 'trips_no_load', rule: 'trip_no_load', severity: 'warning', title: '1 trip sheet needs its dispatch linked', detail: 'Earnings come from the dispatch prices. Confirm the suggested loads at review.',
      to: '/trips', search: { status: 'needs_review' }, count: 1,
    })
    expect(items[1]).toMatchObject({ rule: 'trip_number_no_dispatch', title: '2 trip numbers on envelopes with no dispatch', count: 2, to: '/trips' })
    expect(items[1]!.detail).toMatch(/7001/)
    expect(items[1]!.detail).toMatch(/7002/)
    expect(items[1]!.detail).not.toMatch(/7003/)
    expect(items[2]).toEqual({
      id: 'dispatch_no_envelope', rule: 'dispatch_no_envelope', severity: 'warning', title: '1 dispatch delivered over a week ago with no envelope', detail: `Trip ${old.number}: the trip sheet hasn't come in.`,
      to: '/dispatch', search: { all: 'true' }, count: 1,
    })
    expect(items[2]!.detail).not.toContain(recent.number)
  })

  it('shows the first three and counts them all', async () => {
    for (let i = 0; i < 5; i++) await dispatch({ price: 100_000, pay: 40_000, km: 400, pickupOn: '2026-10-01', deliveryOn: '2026-10-02' })
    const items = await tieOutItems(env.DB, TODAY)
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ rule: 'dispatch_no_envelope', count: 5, title: '5 dispatches delivered over a week ago with no envelope' })
    expect(items[0]!.detail.match(/\d+/g)).toHaveLength(3)
  })
})
