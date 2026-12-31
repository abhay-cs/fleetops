import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeEach, describe, expect, it } from 'vitest'
import type { TripRow } from '../../shared/tripModel'
import type { Customer, Dispatch, DocumentDetail, DocumentSummary, Location, Trip } from '../../shared/types'
import worker from '../../worker/index'
import { newTripId, tripLinkStmts, tripSaveStmts } from '../../worker/trips/repo'

async function call(path: string, method = 'GET', body?: unknown, form?: FormData) {
  const ctx = createExecutionContext()
  const res = await worker.fetch(
    new Request(`https://fleet.test/api${path}`, form ? { method, body: form } : { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }) as Request<unknown, IncomingRequestCfProperties>,
    { ...env, ENVIRONMENT: 'development', DEV_USER_EMAIL: 'ops@example.com', ORS_API_KEY: '', GOOGLE_PLACES_KEY: '' },
    ctx,
  )
  await waitOnExecutionContext(ctx)
  return res
}
const json = async <T>(res: Response) => (await res.json()) as T

const WPG = { address: '1000 Logan Ave, Winnipeg, MB', city: 'Winnipeg', region: 'MB', country: 'CA', lat: 49.91, lon: -97.2, placeId: 'g-wpg', precision: 'address' }
const REG = { address: '200 Ring Rd, Regina, SK', city: 'Regina', region: 'SK', country: 'CA', lat: 50.45, lon: -104.62, placeId: null, precision: 'city' }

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
    env.DB.prepare(`DELETE FROM trips`),
    env.DB.prepare(`DELETE FROM data_flags WHERE record_table = 'trips'`),
    env.DB.prepare(`DELETE FROM field_corrections WHERE record_table = 'trips'`),
    env.DB.prepare(`DELETE FROM field_corrections WHERE document_id IN (SELECT id FROM documents WHERE doc_type = 'trip_sheet')`),
    env.DB.prepare(`DELETE FROM extractions WHERE document_id IN (SELECT id FROM documents WHERE doc_type = 'trip_sheet')`),
    env.DB.prepare(`DELETE FROM document_pages WHERE document_id IN (SELECT id FROM documents WHERE doc_type = 'trip_sheet')`),
    env.DB.prepare(`DELETE FROM documents WHERE doc_type = 'trip_sheet'`),
    env.DB.prepare(`DELETE FROM meter_readings`),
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
    env.DB.prepare(`DELETE FROM work_order_units`),
    env.DB.prepare(`DELETE FROM work_orders`),
    env.DB.prepare(`DELETE FROM drivers`),
    env.DB.prepare(`DELETE FROM unit_aliases`),
    env.DB.prepare(`DELETE FROM units`),
    env.DB.prepare(`DELETE FROM fx_rates`),
    env.DB.prepare(`INSERT INTO units (id, unit_number, kind, status) VALUES ('u1', '7102', 'truck', 'active'), ('u2', '7107', 'truck', 'active'), ('t1', 'R5007', 'trailer', 'active')`),
    env.DB.prepare(`INSERT INTO drivers (id, name, status, pay_per_mile_minor) VALUES ('d1', 'Ravi Patel', 'active', 55), ('d2', 'Chen Wei', 'active', NULL)`),
    env.DB.prepare(`INSERT INTO fx_rates (pair, rate_date, rate_micro) VALUES ('USDCAD', '2026-10-05', 1370000), ('USDCAD', '2026-10-06', 1380000)`),
  ])
})

const blank = (over: Partial<TripRow> = {}): TripRow => {
  const id = newTripId()
  return base(id, over)
}
const base = (id: string, over: Partial<TripRow>): TripRow => ({
  id,
  tripNumbers: ['1'],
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
  fuel: [{ id: `fl-${id}`, kind: 'diesel', date: '2026-10-06', at: '2026-10-06T15:00:00.000Z', station: 'Co-op', city: 'Brandon', region: 'MB', qty: 400, qtyUnit: 'L', lat: 0, lon: 0 }],
  stops: [{ id: `st-${id}`, date: '2026-10-05', city: 'Winnipeg', region: 'MB', customer: 'Prairie Cold Foods', trailerId: 't1', rawTrailerText: 'R5007', marks: ['loaded'] }],
  expenses: [],
  layovers: [],
  samsaraKm: null,
  reviewStatus: 'needs_review',
  documentId: null,
  ...over,
})

const save = (t: TripRow) => env.DB.batch(tripSaveStmts(env.DB, t))

async function dispatch(price = 250_000) {
  const customer = await json<Customer>(await call('/customers', 'POST', { name: 'Prairie Cold Foods', defaultCurrency: 'CAD', defaultRateType: 'flat' }))
  const wpg = await json<Location>(await call('/locations', 'POST', WPG))
  const reg = await json<Location>(await call('/locations', 'POST', REG))
  return json<Dispatch>(
    await call('/dispatches', 'POST', { customerId: customer.id, originId: wpg.id, destinationId: reg.id, portId: null, rateType: 'flat', unitPriceMinor: price, currency: 'CAD', driverId: 'd1', unitId: 'u1', pickupOn: '2026-10-05', deliveryOn: '2026-10-08' }),
  )
}

describe('trips on D1', () => {
  it('builds the same view as the demo: km, miles, earnings from the linked dispatch, fuel and km/L', async () => {
    const d = await dispatch(250_000)
    const t = blank({ tripNumbers: [d.number] })
    await save(t)
    await env.DB.batch(tripLinkStmts(env.DB, t.id, [d.id], 'trip_number'))
    const [trip] = await json<Trip[]>(await call('/trips?from=2026-10-01&to=2026-10-31'))
    expect(trip).toMatchObject({ id: t.id, km: 1000, unit: { unitNumber: '7102' }, earningsCadMinor: 250_000, reviewStatus: 'needs_review' })
    expect(trip!.miles).toBeCloseTo(621.37, 1)
    expect(trip!.loads[0]).toMatchObject({ number: d.number, linkedBy: 'trip_number' })
    expect(trip!.totals.dieselL).toBe(400)
    expect(trip!.totals.kmPerL).toBeCloseTo(2.5, 2)
    expect(trip!.trailers.map((x) => x.unitNumber)).toEqual(['R5007'])
    expect(trip!.driverPay.teamTrip).toBe(false)
  })

  it('lists approved trips in range and everything waiting for review, and filters by truck', async () => {
    await save(blank({ tripNumbers: ['1'], endDate: '2026-10-08' }))
    await save(blank({ tripNumbers: ['2'], endDate: '2026-08-01', startDate: '2026-07-30', reviewStatus: 'approved' })) // approved, out of range
    await save(blank({ tripNumbers: ['3'], endDate: '2026-08-02', startDate: '2026-07-31', reviewStatus: 'needs_review', unitId: 'u2', rawUnitText: '7107', stops: [] }))
    const numbers = async (qs: string) => (await json<Trip[]>(await call(`/trips?${qs}`))).flatMap((t) => t.tripNumbers).sort()
    expect(await numbers('from=2026-10-01&to=2026-10-31')).toEqual(['1', '3']) // 2 is approved and out of range; 3 still waits
    expect(await numbers('from=2026-10-01&to=2026-10-31&unit=u2')).toEqual(['3'])
    expect(await numbers('from=2026-10-01&to=2026-10-31&unit=t1')).toEqual(['1']) // a trailer finds the trips that pulled it
  })

  it('edits a header field, logs the correction and settles the flag on that field', async () => {
    const t = blank({ odometerEndKm: 90_000 })
    await save(t)
    await env.DB.prepare(`INSERT INTO data_flags (id, record_table, record_id, rule, severity, detail, evidence) VALUES ('f1', 'trips', ?, 'odometer_not_after_start', 'error', 'End is before start', ?)`).bind(t.id, JSON.stringify({ field: 'odometerEndKm' })).run()
    const res = await call(`/trips/${t.id}`, 'PATCH', { field: 'odometerEndKm', value: '101,500' })
    expect(res.status).toBe(200)
    expect(await json<Trip>(res)).toMatchObject({ odometerEndKm: 101_500, km: 1500, openFlags: 0 })
    const log = await env.DB.prepare(`SELECT field, old_value AS oldV, new_value AS newV, corrected_by AS by FROM field_corrections WHERE record_id = ?`).bind(t.id).first<{ field: string; oldV: string; newV: string; by: string }>()
    expect(log).toMatchObject({ field: 'odometerEndKm', oldV: '90000', newV: '101500', by: 'ops@example.com' })
    expect((await call(`/trips/${t.id}`, 'PATCH', { field: 'odometerEndKm', value: 'abc' })).status).toBe(422)
  })

  it('replaces a list, converts gallons to litres in code, and moves a trailer that is not on the list to a flag', async () => {
    const t = blank()
    await save(t)
    const fuel = await call(`/trips/${t.id}`, 'PATCH', {
      section: 'fuel',
      lines: [{ id: `fl-${t.id}`, kind: 'diesel', date: '2026-10-06', station: 'TA', city: 'Grand Forks', region: 'nd', qty: '100', qtyUnit: 'gal' }],
    })
    const view = await json<Trip>(fuel)
    expect(view.fuel[0]).toMatchObject({ qtyUnit: 'gal', litres: 378.54, region: 'ND' })
    expect(view.totals.dieselL).toBeCloseTo(378.54, 1)

    const stops = await call(`/trips/${t.id}`, 'PATCH', { section: 'stops', lines: [{ date: '2026-10-05', city: 'Winnipeg', region: 'MB', customer: 'X', rawTrailerText: 'R5020', marks: ['loaded'] }] })
    const withStops = await json<Trip>(stops)
    expect(withStops.stops[0]).toMatchObject({ trailer: null, rawTrailerText: 'R5020' })
    expect(withStops.openFlags).toBe(1)
    const flag = await env.DB.prepare(`SELECT rule, json_extract(evidence, '$.field') AS field FROM data_flags WHERE record_id = ? AND status = 'open'`).bind(t.id).first<{ rule: string; field: string }>()
    expect(flag).toEqual({ rule: 'trailer_unresolved', field: 'stops.0.trailer' })
    const bad = await call(`/trips/${t.id}`, 'PATCH', { section: 'fuel', lines: [{ date: '2026-10-06', qty: '' }] })
    expect(bad.status).toBe(422)
  })

  it('converts a USD expense at the day rate and shares a two-unit expense between the units', async () => {
    const t = blank()
    await save(t)
    const res = await call(`/trips/${t.id}`, 'PATCH', {
      section: 'expenses',
      lines: [{ date: '2026-10-06', rawUnitText: '7102/R5007', description: 'Scale', category: 'scale', usdWrittenMinor: '100.00' }],
    })
    const view = await json<Trip>(res)
    expect(view.expenses[0]!.money).toMatchObject({ currencyOriginal: 'USD', amountCadMinor: 13_800, fxRateMicro: 1_380_000 })
    expect(view.expenses[0]!.units.map((u) => u.unitNumber)).toEqual(['7102', 'R5007'])
    expect(view.totals.tollsCadMinor).toBe(6_900) // the truck's half
  })

  it('links dispatches at review, and refuses one that is already on another trip sheet', async () => {
    const d = await dispatch()
    const a = blank({ tripNumbers: ['10'] })
    const b = blank({ tripNumbers: ['11'] })
    await save(a)
    await save(b)
    const linked = await json<Trip>(await call(`/trips/${a.id}`, 'PATCH', { section: 'loads', lines: [d.id] }))
    expect(linked.loads[0]).toMatchObject({ dispatchId: d.id, linkedBy: 'confirmed' })
    expect(linked.earningsCadMinor).toBe(250_000)
    const clash = await call(`/trips/${b.id}`, 'PATCH', { section: 'loads', lines: [d.id] })
    expect(clash.status).toBe(422)
    const suggestions = await json<{ dispatchId: string }[]>(await call(`/trips/${b.id}/load-suggestions`))
    expect(suggestions.map((s) => s.dispatchId)).not.toContain(d.id) // taken by the other trip
  })

  it('approves only with a truck, a load or a rate, and no open errors; approving updates the document', async () => {
    const doc = 'doc-approve'
    await env.DB.prepare(`INSERT INTO documents (id, doc_type, source_channel, status) VALUES (?, 'trip_sheet', 'web', 'needs_review')`).bind(doc).run()
    const t = blank({ documentId: doc })
    await save(t)
    const noLoad = await call('/trips/review-status', 'POST', { ids: [t.id], status: 'approved' })
    expect(noLoad.status).toBe(422)
    expect((await json<{ error: string }>(noLoad)).error).toMatch(/no load/)

    await call(`/trips/${t.id}`, 'PATCH', { field: 'rateMinorPerMile', value: '2.85' })
    await env.DB.prepare(`INSERT INTO data_flags (id, record_table, record_id, rule, severity, detail) VALUES ('fe', 'trips', ?, 'x', 'error', 'bad')`).bind(t.id).run()
    expect((await call('/trips/review-status', 'POST', { ids: [t.id], status: 'approved' })).status).toBe(422)
    await env.DB.prepare(`UPDATE data_flags SET status = 'dismissed' WHERE id = 'fe'`).run()

    const ok = await call('/trips/review-status', 'POST', { ids: [t.id], status: 'approved' })
    expect(await json(ok)).toEqual({ changed: 1 })
    const row = await env.DB.prepare(`SELECT t.review_status AS s, t.approved_by AS by, d.status AS ds FROM trips t JOIN documents d ON d.id = t.document_id WHERE t.id = ?`).bind(t.id).first<{ s: string; by: string; ds: string }>()
    expect(row).toEqual({ s: 'approved', by: 'ops@example.com', ds: 'approved' })
  })

  it('approves with blank odometer when Samsara has day readings, filling both and logging corrections', async () => {
    const doc = 'doc-odo-fill'
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO documents (id, doc_type, source_channel, status) VALUES (?, 'trip_sheet', 'web', 'needs_review')`).bind(doc),
      // First on start day, last on end day (Winnipeg). Midday UTC is safely inside both days.
      env.DB.prepare(`INSERT INTO meter_readings (id, unit_id, meter_type, value, unit, read_at, source) VALUES
        ('mr1', 'u1', 'odometer', 200000, 'km', '2026-10-05T18:00:00.000Z', 'samsara'),
        ('mr2', 'u1', 'odometer', 201500, 'km', '2026-10-08T18:00:00.000Z', 'samsara')`),
    ])
    const t = blank({ documentId: doc, odometerStartKm: null, odometerEndKm: null, rateMinorPerMile: 285 })
    await save(t)

    const ok = await call('/trips/review-status', 'POST', { ids: [t.id], status: 'approved' })
    expect(ok.status).toBe(200)
    expect(await json(ok)).toEqual({ changed: 1 })

    const row = await env.DB.prepare(`SELECT odometer_start_km AS s, odometer_end_km AS e, review_status AS st FROM trips WHERE id = ?`).bind(t.id).first<{ s: number; e: number; st: string }>()
    expect(row).toEqual({ s: 200_000, e: 201_500, st: 'approved' })

    const { results: corrections } = await env.DB.prepare(`SELECT field, old_value, new_value, corrected_by FROM field_corrections WHERE record_table = 'trips' AND record_id = ? AND field LIKE 'odometer%' ORDER BY field`).bind(t.id).all<{ field: string; old_value: string | null; new_value: string; corrected_by: string }>()
    expect(corrections).toEqual([
      { field: 'odometerEndKm', old_value: null, new_value: '201500', corrected_by: 'samsara' },
      { field: 'odometerStartKm', old_value: null, new_value: '200000', corrected_by: 'samsara' },
    ])
    const { results: flags } = await env.DB.prepare(`SELECT rule, severity, json_extract(evidence, '$.field') AS field FROM data_flags WHERE record_id = ? AND rule = 'odometer_from_samsara' ORDER BY field`).bind(t.id).all<{ rule: string; severity: string; field: string }>()
    expect(flags).toEqual([
      { rule: 'odometer_from_samsara', severity: 'warning', field: 'odometerEndKm' },
      { rule: 'odometer_from_samsara', severity: 'warning', field: 'odometerStartKm' },
    ])
  })

  it('approves with blank odometer when Samsara has nothing for those days', async () => {
    const t = blank({ odometerStartKm: null, odometerEndKm: null, rateMinorPerMile: 285 })
    await save(t)
    const ok = await call('/trips/review-status', 'POST', { ids: [t.id], status: 'approved' })
    expect(ok.status).toBe(200)
    expect(await json(ok)).toEqual({ changed: 1 })
    const row = await env.DB.prepare(`SELECT odometer_start_km AS s, odometer_end_km AS e, review_status AS st FROM trips WHERE id = ?`).bind(t.id).first<{ s: number | null; e: number | null; st: string }>()
    expect(row).toEqual({ s: null, e: null, st: 'approved' })
  })

  it('POST /trips/:id/fill-odometer fills blanks from Samsara and refuses when none exist', async () => {
    const t = blank({ odometerStartKm: null, odometerEndKm: null })
    await save(t)
    const none = await call(`/trips/${t.id}/fill-odometer`, 'POST')
    expect(none.status).toBe(422)
    expect((await json<{ error: string }>(none)).error).toMatch(/No Samsara odometer/)

    await env.DB.prepare(`INSERT INTO meter_readings (id, unit_id, meter_type, value, unit, read_at, source) VALUES
      ('mr-f1', 'u1', 'odometer', 99000, 'km', '2026-10-05T17:00:00.000Z', 'samsara'),
      ('mr-f2', 'u1', 'odometer', 100200, 'km', '2026-10-08T20:00:00.000Z', 'samsara')`).run()
    const filled = await json<Trip>(await call(`/trips/${t.id}/fill-odometer`, 'POST'))
    expect(filled).toMatchObject({ odometerStartKm: 99_000, odometerEndKm: 100_200 })

    // Idempotent when already filled
    const again = await json<Trip>(await call(`/trips/${t.id}/fill-odometer`, 'POST'))
    expect(again).toMatchObject({ odometerStartKm: 99_000, odometerEndKm: 100_200 })
  })

  it('shows a trip sheet in the review queue with its trip, flags by field and the back photo', async () => {
    const doc = 'doc-review'
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO documents (id, doc_type, source_channel, status, r2_key) VALUES (?, 'trip_sheet', 'telegram', 'needs_review', 'documents/doc-review/front')`).bind(doc),
      env.DB.prepare(`INSERT INTO document_pages (id, document_id, page_no, side, r2_key, mime) VALUES ('p1', ?, 1, 'front', 'documents/doc-review/front', 'image/jpeg'), ('p2', ?, 2, 'back', 'documents/doc-review/back', 'image/jpeg')`).bind(doc, doc),
      env.DB.prepare(`INSERT INTO extractions (id, document_id, model, raw_output, field_confidence) VALUES ('e1', ?, 'test-model', ?, ?)`).bind(doc, JSON.stringify({ model: {}, read: { odometerEndKm: '101000' } }), JSON.stringify({ odometerEndKm: 0.4, 'fuel.0.qty': 0.95 })),
    ])
    const t = blank({ documentId: doc })
    await save(t)
    await env.DB.prepare(`INSERT INTO data_flags (id, record_table, record_id, rule, severity, detail, evidence) VALUES ('fr', 'trips', ?, 'driver_odometer', 'warning', 'check', ?)`).bind(t.id, JSON.stringify({ field: 'odometerEndKm' })).run()

    const list = await json<DocumentSummary[]>(await call('/documents?status=queue'))
    expect(list.find((d) => d.id === doc)).toMatchObject({ docType: 'trip_sheet', recordTable: 'trips', recordId: t.id, recordLabel: 'Trip 1 · 7102', openFlags: 1, lowConfidenceFields: 1 })
    const detail = await json<DocumentDetail>(await call(`/documents/${doc}`))
    expect(detail.trip).toMatchObject({ id: t.id, km: 1000 })
    expect(detail.backImageUrl).toBe(`/api/documents/${doc}/photo?page=2`)
    expect(detail.tripConfidence).toEqual({ odometerEndKm: 0.4, 'fuel.0.qty': 0.95 })
    expect(detail.tripRead).toEqual({ odometerEndKm: '101000' })
    expect(detail.flags[0]).toMatchObject({ rule: 'driver_odometer', field: 'odometerEndKm' })
  })

  it('creates an empty draft trip for manual entry', async () => {
    const form = new FormData()
    form.set('docType', 'trip_sheet')
    form.set('channel', 'manual')
    const res = await call('/documents', 'POST', undefined, form)
    expect(res.status).toBe(201)
    const doc = await json<DocumentSummary>(res)
    expect(doc).toMatchObject({ docType: 'trip_sheet', sourceChannel: 'manual', recordTable: 'trips' })
    const trip = await json<Trip>(await call(`/trips/${doc.recordId}`))
    expect(trip).toMatchObject({ unit: null, reviewStatus: 'draft', documentId: doc.id })
  })
})

describe('auto-linking by exact trip number', () => {
  const links = async () => (await env.DB.prepare(`SELECT trip_id AS tripId, dispatch_id AS dispatchId, linked_by AS linkedBy FROM trip_dispatches`).all()).results

  it('links a dispatch saved after its envelope came in', async () => {
    const t = blank({ tripNumbers: ['#1'] }) // the first dispatch is number 1; the driver wrote "#1"
    await save(t)
    const d = await dispatch()
    expect(d.number).toBe('1')
    expect(await links()).toEqual([{ tripId: t.id, dispatchId: d.id, linkedBy: 'trip_number' }])
    const [trip] = await json<Trip[]>(await call('/trips?from=2026-10-01&to=2026-10-31'))
    expect(trip!.earningsCadMinor).toBe(250_000)
  })

  it('leaves an approved envelope alone, and does not guess when two envelopes carry the number', async () => {
    await save(blank({ tripNumbers: ['1'], reviewStatus: 'approved' }))
    await dispatch()
    expect(await links()).toEqual([])
    await env.DB.batch([env.DB.prepare(`DELETE FROM dispatch_edits`), env.DB.prepare(`DELETE FROM order_edits`), env.DB.prepare(`DELETE FROM dispatch_charges`), env.DB.prepare(`DELETE FROM order_trips`), env.DB.prepare(`DELETE FROM order_customers`), env.DB.prepare(`DELETE FROM orders`), env.DB.prepare(`DELETE FROM dispatches`)])
    await save(blank({ tripNumbers: ['2'] }))
    await save(blank({ tripNumbers: ['2'], unitId: 'u2', rawUnitText: '7107' }))
    await env.DB.prepare(`INSERT INTO app_settings (key, value) VALUES ('first_trip_number', '2')`).run()
    const res = await call('/dispatches', 'POST', { customerId: (await env.DB.prepare(`SELECT id FROM customers`).first<{ id: string }>())!.id, originId: (await env.DB.prepare(`SELECT id FROM locations LIMIT 1`).first<{ id: string }>())!.id, destinationId: (await env.DB.prepare(`SELECT id FROM locations LIMIT 1 OFFSET 1`).first<{ id: string }>())!.id, portId: null, rateType: 'flat', unitPriceMinor: 100_000, currency: 'CAD', driverId: 'd1', unitId: 'u1', pickupOn: '2026-10-05', deliveryOn: '2026-10-08' })
    expect((await json<Dispatch>(res)).number).toBe('2')
    expect(await links()).toEqual([]) // a person picks from the suggestions
  })

  it('links when a trip number is corrected at review, drops the link when it is corrected away, and keeps a confirmed one', async () => {
    const d = await dispatch()
    const t = blank({ tripNumbers: ['7'] }) // misread
    await save(t)
    expect((await call(`/trips/${t.id}`, 'PATCH', { field: 'tripNumbers', value: '1' })).status).toBe(200)
    expect(await links()).toEqual([{ tripId: t.id, dispatchId: d.id, linkedBy: 'trip_number' }])
    await call(`/trips/${t.id}`, 'PATCH', { field: 'tripNumbers', value: '8' })
    expect(await links()).toEqual([])
    // A person links it by hand: a later number change leaves it.
    await call(`/trips/${t.id}`, 'PATCH', { section: 'loads', lines: [d.id] })
    await call(`/trips/${t.id}`, 'PATCH', { field: 'tripNumbers', value: '9' })
    expect(await links()).toEqual([{ tripId: t.id, dispatchId: d.id, linkedBy: 'confirmed' }])
  })
})

describe('trip numbers', () => {
  it('continues from the fleet’s last trip number', async () => {
    expect(await json(await call('/settings/trip-numbers'))).toEqual({ firstTripNumber: null, lastIssued: null, next: 1 })
    const set = await call('/settings/trip-numbers', 'PUT', { lastNumberUsed: 6411 })
    expect(await json(set)).toMatchObject({ firstTripNumber: 6412, next: 6412 })
    const d = await dispatch()
    expect(d.number).toBe('6412')
    const next = await json<Dispatch>(
      await call('/dispatches', 'POST', { customerId: d.customer.id, originId: d.origin.id, destinationId: d.destination.id, portId: null, rateType: 'flat', unitPriceMinor: 1000, currency: 'CAD', driverId: 'd1', unitId: 'u1', pickupOn: '2026-10-05', deliveryOn: null }),
    )
    expect(next.number).toBe('6413')
    expect((await call('/settings/trip-numbers', 'PUT', { lastNumberUsed: -2 })).status).toBe(422)
  })
})
