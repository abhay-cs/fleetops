import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeEach, describe, expect, it } from 'vitest'
import { metrics } from '../../shared/metrics'
import type { TripRow } from '../../shared/tripModel'
import type { AttentionItem, BooksHealth, MetricValue, SearchHit, Vendor } from '../../shared/types'
import { newTripId, tripSaveStmts } from '../../worker/trips/repo'
import { monthsEndingAt, previousRange, spendWindow } from '../../worker/dashboard/spend'
import { scopeOf } from '../../worker/routes/dashboard'
import worker from '../../worker/index'

async function get<T>(path: string): Promise<T> {
  const ctx = createExecutionContext()
  const res = await worker.fetch(new Request(`https://fleet.test/api${path}`) as Request<unknown, IncomingRequestCfProperties>, { ...env, ENVIRONMENT: 'development', DEV_USER_EMAIL: 'ops@example.com' }, ctx)
  await waitOnExecutionContext(ctx)
  expect(res.status).toBe(200)
  return (await res.json()) as T
}

const run = (sql: string, ...binds: unknown[]) => env.DB.prepare(sql).bind(...binds)
const daysAgo = (n: number) => `strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${n} days')`

async function wipe() {
  await env.DB.batch([
    run(`DELETE FROM trip_dispatches`),
    run(`DELETE FROM trip_expense_units`),
    run(`DELETE FROM trip_expenses`),
    run(`DELETE FROM trip_numbers`),
    run(`DELETE FROM trip_drivers`),
    run(`DELETE FROM trip_fuel_lines`),
    run(`DELETE FROM trip_stops`),
    run(`DELETE FROM trip_layovers`),
    run(`DELETE FROM fuel_purchases`),
    run(`DELETE FROM fuel_uploads`),
    run(`DELETE FROM trips`),
    run(`DELETE FROM data_flags`),
    run(`DELETE FROM import_rows`),
    run(`DELETE FROM import_batches`),
    run(`DELETE FROM purchase_order_lines`),
    run(`DELETE FROM purchase_orders`),
    run(`DELETE FROM work_order_units`),
    run(`DELETE FROM work_orders`),
    run(`DELETE FROM fuel_purchases`),
    run(`DELETE FROM fuel_cards`),
    run(`DELETE FROM fuel_uploads`),
    run(`DELETE FROM samsara_vehicle_matches`),
    run(`DELETE FROM document_pages`),
    run(`DELETE FROM documents`),
    run(`DELETE FROM vendor_aliases`),
    run(`DELETE FROM vendors`),
    run(`DELETE FROM driver_aliases`),
    run(`DELETE FROM drivers`),
    run(`DELETE FROM mechanics`),
    run(`DELETE FROM customers`),
    run(`DELETE FROM units`),
  ])
}

const UNITS = `INSERT INTO units (id, unit_number, kind, status, unit_type, make, plate) VALUES
  ('t1', '7101', 'truck', 'active', 'tractor', 'Volvo', 'AB 123'),
  ('t2', '7102', 'truck', 'active', 'tractor', 'Kenworth', NULL),
  ('tr1', 'R5001', 'trailer', 'active', 'reefer', NULL, NULL),
  ('t3', '7103', 'truck', 'inactive', NULL, NULL, NULL)`

// One filled PO: id, number, date, unit, cad, payment, review, extra columns.
const po = (id: string, number: string, date: string, unit: string | null, cad: number, payment: string, review: string, target = 'unit') =>
  run(
    `INSERT INTO purchase_orders (id, ledger, po_number, po_date, charge_target, unit_id, po_status, payment_status, amount_original_minor, currency_original, amount_cad_minor, review_status)
     VALUES (?, 'main', ?, ?, ?, ?, 'filled', ?, ?, 'CAD', ?, ?)`,
  ).bind(id, number, date, target, unit, payment, cad, cad, review)

const wo = (id: string, date: string, cad: number | null, review: string, rejected = false) =>
  run(`INSERT INTO work_orders (id, opened_on, amount_original_minor, currency_original, amount_cad_minor, review_status, rejected_at) VALUES (?, ?, ?, 'CAD', ?, ?, ?)`).bind(
    id,
    date,
    cad,
    cad,
    review,
    rejected ? '2026-10-01T00:00:00.000Z' : null,
  )

const woUnits = (id: string, ...units: string[]) => units.map((u) => run(`INSERT INTO work_order_units (work_order_id, unit_id) VALUES (?, ?)`).bind(id, u))

beforeEach(wipe)

// ------------------------------------------------------------------ metrics

describe('GET /api/metrics', () => {
  const seed = () =>
    env.DB.batch([
      run(UNITS),
      // approved, in range
      po('po1', '1001', '2026-09-10', 't1', 100000, 'paid', 'approved'),
      po('po2', '1002', '2026-10-05', 't2', 25050, 'due', 'approved'),
      po('po3', '1003', '2026-09-20', null, 5000, 'unknown', 'approved', 'shop'),
      po('po7', '1007', '2026-10-02', 'tr1', 3000, 'due', 'approved'),
      // approved, previous period
      po('po4', '1004', '2026-06-15', 't1', 40000, 'paid', 'approved'),
      // not approved: never in the numbers, counted as excluded
      po('po5', '1005', '2026-09-11', 't1', 99999, 'due', 'draft'),
      po('po6', '1006', '2026-09-12', 'tr1', 7777, 'unknown', 'needs_review'),
      // pre-issued blank and a void number are not records
      run(`INSERT INTO purchase_orders (id, ledger, po_number, po_status) VALUES ('blank', 'main', '1100', 'issued')`),
      wo('wo1', '2026-09-15', 50000, 'approved'),
      wo('wo2', '2026-09-16', 90000, 'approved'),
      wo('wo3', '2026-10-01', 10001, 'approved'),
      wo('wo4', '2026-09-20', 12345, 'draft'),
      wo('wo5', '2026-09-21', 77777, 'approved', true),
      wo('wo6', '2026-06-20', 20000, 'approved'),
      ...woUnits('wo1', 't1'),
      ...woUnits('wo2', 't1'),
      ...woUnits('wo3', 't1', 't2'),
      ...woUnits('wo4', 't2'),
      ...woUnits('wo6', 't2'),
      // wo2's cost is on po1 (a PO points at the work order), so wo2's own amount must not be counted again
      run(`UPDATE purchase_orders SET work_order_id = 'wo2' WHERE id = 'po1'`),
    ])

  const scope = '?from=2026-08-01&to=2026-10-31'
  const byId = (rows: MetricValue[], id: string) => rows.find((r) => r.id === id)!

  it('counts approved records only, never drafts or rejected work orders', async () => {
    await seed()
    const rows = await get<MetricValue[]>(`/metrics${scope}`)
    // POs 100000 + 25050 + 5000 + 3000, plus work orders with no PO: wo1 50000 and wo3 10001 (wo2 is on po1)
    expect(byId(rows, metrics.spendTotal.id)).toMatchObject({ value: 193051, previous: 60000, excludedRows: 3, approvedRows: 7 })
    expect(byId(rows, metrics.workOrders.id)).toMatchObject({ value: 3, previous: 1, excludedRows: 1 })
    expect(byId(rows, metrics.poDue.id)).toMatchObject({ value: 28050, excludedRows: 2 })
  })

  it('averages unit spend over the active units, in whole cents', async () => {
    await seed()
    const rows = await get<MetricValue[]>(`/metrics${scope}`)
    // 188051 charged to units (the shop PO is left out) / 3 active units (the inactive one is not counted)
    expect(byId(rows, metrics.perUnit.id).value).toBe(62684)
    expect(Number.isInteger(byId(rows, metrics.perUnit.id).value)).toBe(true)
  })

  it('gives a six-month trend ending at the end date, with labels', async () => {
    await seed()
    const spend = byId(await get<MetricValue[]>(`/metrics${scope}`), metrics.spendTotal.id)
    expect(spend.trend).toEqual([0, 60000, 0, 0, 155000, 38051])
    expect(spend.trendLabels).toHaveLength(6)
  })

  it('has no number for trip-based cards yet, never a made-up one', async () => {
    await seed()
    const rows = await get<MetricValue[]>(`/metrics${scope}`)
    for (const def of [metrics.earnings, metrics.margin, metrics.fuelPerMile]) {
      expect(byId(rows, def.id)).toMatchObject({ value: null, previous: null, trend: [], approvedRows: 0 })
      expect(byId(rows, def.id).note).toMatch(/trip sheets/i)
    }
    expect(rows.map((r) => r.id)).toEqual(expect.arrayContaining(Object.values(metrics).filter((m) => m.records.some((r) => r === 'trips')).map((m) => m.id)))
  })

  it('adds up approved trips for earnings, margin and fuel per mile, and leaves unapproved ones out', async () => {
    await seed()
    const trip = (over: Partial<TripRow>): TripRow => ({
      id: newTripId(), tripNumbers: ['1'], unitId: 't1', rawUnitText: '7101', drivers: [], startDate: '2026-10-06', endDate: '2026-10-08',
      startAt: '2026-10-06T13:00:00.000Z', endAt: '2026-10-08T23:00:00.000Z', odometerStartKm: 100_000, odometerEndKm: 101_000, personalKm: 0,
      rateMinorPerMile: 200, dispatchIds: [], fuel: [], stops: [], expenses: [], layovers: [], samsaraKm: null, reviewStatus: 'approved', documentId: null, ...over,
    })
    const done = trip({})
    await env.DB.batch([
      ...tripSaveStmts(env.DB, done),
      ...tripSaveStmts(env.DB, trip({ id: newTripId(), reviewStatus: 'needs_review', tripNumbers: ['2'] })),
      run(`INSERT INTO fuel_uploads (id, filename, sha256, status) VALUES ('mu', 'f', 'x', 'applied')`),
      run(
        `INSERT INTO fuel_purchases (id, upload_id, card, unit_id, purchased_at, local_date, station, city, region, country, product_raw, kind, litres, gross_minor, dedupe_key, amount_original_minor, currency_original, amount_cad_minor, trip_id, check_status)
         VALUES ('mp', 'mu', '0003', 't1', '2026-10-07T15:00:00.000Z', '2026-10-07', 's', 'c', 'MB', 'CA', 'DIESEL', 'diesel', 400, 30000, 'k', 30000, 'CAD', 30000, ?, 'no_trip_line')`,
      ).bind(done.id),
    ])
    const rows = await get<MetricValue[]>(`/metrics${scope}`)
    const miles = 1000 / 1.609344
    expect(byId(rows, metrics.earnings.id)).toMatchObject({ value: Math.round(miles * 200), approvedRows: 1, excludedRows: 1 })
    // earnings 124,274 - fuel 30,000 - the trucks' approved repairs in range (PO 100,000 + 25,050; work orders without a PO 50,000 + 10,001)
    expect(byId(rows, metrics.margin.id).value).toBe(Math.round(miles * 200) - 30_000 - 185_051)
    expect(byId(rows, metrics.fuelPerMile.id).value).toBeCloseTo(30_000 / miles, 4)
    expect(byId(rows, metrics.earnings.id).note).toBeUndefined()
    // a trailer filter has no trips of its own
    expect(byId(await get<MetricValue[]>(`/metrics${scope}&kind=trailer`), metrics.earnings.id).value).toBe(0)
  })

  it('honours the truck / trailer and unit filters', async () => {
    await seed()
    const trailers = await get<MetricValue[]>(`/metrics${scope}&kind=trailer`)
    expect(byId(trailers, metrics.spendTotal.id).value).toBe(3000)
    expect(byId(trailers, metrics.perUnit.id).value).toBe(3000) // one active trailer
    expect(byId(trailers, metrics.poDue.id).value).toBe(3000)
    const t2 = await get<MetricValue[]>(`/metrics${scope}&unit=t2`)
    // po2 25050 + t2's half of wo3 (10001 splits 5001 / 5000 in unit order)
    expect(byId(t2, metrics.spendTotal.id).value).toBe(25050 + 5000)
    expect(byId(t2, metrics.workOrders.id).value).toBe(1)
  })

  it('is all zeros on an empty database, not an error', async () => {
    const rows = await get<MetricValue[]>('/metrics')
    expect(byId(rows, metrics.spendTotal.id)).toMatchObject({ value: 0, previous: 0, approvedRows: 0, excludedRows: 0 })
    expect(byId(rows, metrics.perUnit.id).value).toBe(0)
  })

  it('moves a record into the numbers when it is approved', async () => {
    await seed()
    await run(`UPDATE purchase_orders SET review_status = 'approved' WHERE id = 'po5'`).run()
    const spend = byId(await get<MetricValue[]>(`/metrics${scope}`), metrics.spendTotal.id)
    expect(spend).toMatchObject({ value: 193051 + 99999, excludedRows: 2 })
  })
})

describe('metric dates and scope', () => {
  it('lists the months ending at a date, and the period before a range', () => {
    expect(monthsEndingAt('2026-10-31', 6)).toEqual(['2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10'])
    expect(monthsEndingAt('2026-02-10', 3)).toEqual(['2025-12', '2026-01', '2026-02'])
    expect(previousRange({ from: '2026-08-01', to: '2026-10-31' })).toEqual({ from: '2026-05-01', to: '2026-07-31' })
    expect(spendWindow({ from: '2026-08-01', to: '2026-10-31' })).toEqual({ from: '2026-05-01', to: '2026-10-31' })
  })

  it('defaults to the last six months including this one', () => {
    const s = scopeOf({}, Date.parse('2026-10-19T15:00:00Z'))
    expect(s).toEqual({ from: '2026-05-01', to: '2026-10-31', unit: undefined, kind: 'all' })
    expect(scopeOf({ from: 'junk', kind: 'x' }, Date.parse('2026-10-19T15:00:00Z'))).toMatchObject({ from: '2026-05-01', kind: 'all' })
  })
})

// ------------------------------------------------------------------ attention

describe('GET /api/attention', () => {
  const flag = (id: string, table: string, record: string, rule: string, severity: string, status = 'open') =>
    run(`INSERT INTO data_flags (id, record_table, record_id, rule, severity, status, detail) VALUES (?, ?, ?, ?, ?, ?, 'detail')`).bind(id, table, record, rule, severity, status)

  it('says a Petro-Pass file is missing, and nothing else, on an empty database', async () => {
    const items = await get<AttentionItem[]>('/attention')
    expect(items.map((i) => i.id)).toEqual(['fuel_stale'])
    expect(items[0]).toMatchObject({ severity: 'info', to: '/fuel' })
  })

  it('lists the trip envelope tie-out: no load to earn from, trip numbers never dispatched', async () => {
    const mk = (over: Partial<TripRow>): TripRow => ({
      id: newTripId(), tripNumbers: ['9999'], unitId: null, rawUnitText: '', drivers: [], startDate: '2026-10-06', endDate: '2026-10-08', startAt: '2026-10-06T13:00:00.000Z', endAt: '2026-10-08T23:00:00.000Z',
      odometerStartKm: null, odometerEndKm: null, personalKm: 0, rateMinorPerMile: null, dispatchIds: [], fuel: [], stops: [], expenses: [], layovers: [], samsaraKm: null, reviewStatus: 'needs_review', documentId: null, ...over,
    })
    await env.DB.batch([...tripSaveStmts(env.DB, mk({})), ...tripSaveStmts(env.DB, mk({ tripNumbers: ['8888'], reviewStatus: 'approved', rateMinorPerMile: 200 }))])
    const items = await get<AttentionItem[]>('/attention')
    expect(items.find((i) => i.id === 'trips_no_load')).toMatchObject({ severity: 'warning', count: 1, to: '/trips' })
    expect(items.find((i) => i.id === 'trip_number_no_dispatch')).toMatchObject({ count: 1, detail: expect.stringContaining('8888') })
  })

  it('lists documents waiting for review and unreadable photos', async () => {
    await env.DB.batch([
      run(`INSERT INTO documents (id, doc_type, source_channel, status, created_at) VALUES ('d1', 'work_order', 'web', 'needs_review', '2026-10-01T10:00:00.000Z'), ('d2', 'work_order', 'web', 'needs_review', '2026-10-03T10:00:00.000Z'), ('d3', 'work_order', 'web', 'failed', '2026-10-02T10:00:00.000Z'), ('d4', 'work_order', 'web', 'approved', '2026-10-02T10:00:00.000Z')`),
    ])
    const items = await get<AttentionItem[]>('/attention')
    expect(items.find((i) => i.id === 'queue')).toMatchObject({ severity: 'warning', count: 2, to: '/review', title: '2 photos waiting for review', detail: 'Oldest from 2026-10-01' })
    expect(items.find((i) => i.id === 'failed_documents')).toMatchObject({ severity: 'error', count: 1 })
  })

  it('shows each error flag with a link to the record or its photo, and groups the rest by rule', async () => {
    await env.DB.batch([
      run(UNITS),
      run(`INSERT INTO documents (id, doc_type, source_channel, status) VALUES ('d1', 'work_order', 'web', 'needs_review')`),
      run(`INSERT INTO work_orders (id, opened_on, raw_unit_text, document_id, review_status) VALUES ('w1', '2026-09-01', '7101', 'd1', 'needs_review'), ('w2', '2026-09-02', '7102', NULL, 'needs_review'), ('w3', '2026-09-03', '7103', NULL, 'needs_review')`),
      run(`UPDATE work_orders SET rejected_at = '2026-10-01T00:00:00.000Z' WHERE id = 'w3'`),
      ...woUnits('w1', 't1'),
      ...woUnits('w2', 't2'),
      ...woUnits('w3', 't3'),
      po('p1', '2001', '2026-09-05', 't1', 1000, 'unknown', 'needs_review'),
      po('p2', '2002', '2026-09-06', 't1', 1000, 'unknown', 'needs_review'),
      po('p3', '2003', '2026-09-07', 't1', 1000, 'unknown', 'needs_review'),
      flag('f1', 'work_orders', 'w1', 'odometer_regression', 'error'),
      flag('f2', 'work_orders', 'w2', 'extraction_failed', 'error'),
      flag('f3', 'work_orders', 'w3', 'extraction_failed', 'error'), // rejected work order: left out
      flag('f4', 'purchase_orders', 'p1', 'currency_assumed', 'info'),
      flag('f5', 'purchase_orders', 'p2', 'currency_assumed', 'info'),
      flag('f6', 'purchase_orders', 'p3', 'currency_assumed', 'info'),
      flag('f7', 'purchase_orders', 'p1', 'unknown_vendor', 'warning'),
      flag('f8', 'purchase_orders', 'p2', 'amount_missing', 'warning', 'dismissed'), // closed: left out
    ])
    const items = await get<AttentionItem[]>('/attention')
    const f1 = items.find((i) => i.id === 'f1')!
    expect(f1).toMatchObject({ severity: 'error', to: '/review/$documentId', params: { documentId: 'd1' }, title: 'Work order · 7101 · 2026-09-01: Odometer went backwards' })
    expect(items.find((i) => i.id === 'f2')).toMatchObject({ to: '/work-orders', search: { focus: 'w2' } })
    expect(items.some((i) => i.id === 'f3')).toBe(false)
    expect(items.find((i) => i.id === 'purchase_orders:currency_assumed')).toMatchObject({ severity: 'info', count: 3, title: '3 purchase orders: Currency assumed CAD', to: '/purchase-orders', search: { status: 'needs_review' } })
    expect(items.find((i) => i.id === 'purchase_orders:unknown_vendor')).toMatchObject({ severity: 'warning', count: 1 })
    expect(items.some((i) => i.rule === 'amount_missing')).toBe(false)
  })

  it('ranks errors first, then warnings, then info, biggest pile first within each', async () => {
    await env.DB.batch([
      run(UNITS),
      po('p1', '2001', '2026-09-05', 't1', 1000, 'unknown', 'needs_review'),
      flag('f1', 'purchase_orders', 'p1', 'unknown_vendor', 'warning'),
      flag('f2', 'purchase_orders', 'p1', 'currency_assumed', 'info'),
      flag('f3', 'purchase_orders', 'p1', 'odometer_regression', 'error'),
      run(`INSERT INTO documents (id, doc_type, source_channel, status) VALUES ('d1', 'work_order', 'web', 'needs_review'), ('d2', 'work_order', 'web', 'needs_review')`),
      run(`INSERT INTO samsara_vehicle_matches (samsara_vehicle_id, status) VALUES ('s1', 'pending')`),
    ])
    const items = await get<AttentionItem[]>('/attention')
    const rank = { error: 0, warning: 1, info: 2 }
    for (let i = 1; i < items.length; i++) {
      const [a, b] = [items[i - 1]!, items[i]!]
      expect(rank[a.severity] - rank[b.severity] || (b.count ?? 1) - (a.count ?? 1)).toBeLessThanOrEqual(0)
    }
    expect(items[0]!.severity).toBe('error')
  })

  it('reports work orders and POs with no unit picked once, from the rows themselves', async () => {
    await env.DB.batch([
      run(UNITS),
      run(`INSERT INTO work_orders (id, opened_on, raw_unit_text, review_status) VALUES ('w1', '2026-09-01', '7021,23,19', 'needs_review'), ('w2', '2026-09-02', '7101', 'needs_review'), ('w4', '2026-09-02', NULL, 'approved')`),
      ...woUnits('w2', 't1'),
      po('p1', '2001', '2026-09-05', null, 1000, 'unknown', 'needs_review'),
      po('p2', '2002', '2026-09-05', null, 1000, 'unknown', 'needs_review', 'shop'),
      flag('f1', 'work_orders', 'w1', 'unit_unresolved', 'warning'),
      flag('f2', 'purchase_orders', 'p1', 'unit_unresolved', 'warning'),
    ])
    const items = await get<AttentionItem[]>('/attention')
    expect(items.find((i) => i.id === 'work_orders:no_unit')).toMatchObject({ count: 1, to: '/work-orders' })
    expect(items.find((i) => i.id === 'purchase_orders:no_unit')).toMatchObject({ count: 1, to: '/purchase-orders' })
    // the same problem is not listed a second time as a flag pile
    expect(items.filter((i) => i.rule === 'unit_unresolved')).toHaveLength(2)
  })

  it('lists fuel purchases with no truck, and flags a weekly file older than 8 days', async () => {
    await env.DB.batch([
      run(UNITS),
      run(`INSERT INTO fuel_uploads (id, filename, sha256, status, created_at) VALUES ('up1', 'old.xlsx', 'a', 'applied', ${daysAgo(10)})`),
      run(`INSERT INTO fuel_purchases (id, upload_id, card, unit_id, purchased_at, local_date, station, city, region, country, product_raw, kind, litres, gross_minor, dedupe_key)
           VALUES ('fp1', 'up1', '0003', NULL, '2026-10-01T10:00:00Z', '2026-10-01', '1 Main', 'Winnipeg', 'MB', 'CA', 'DIESEL', 'diesel', 100, 15000, 'k1'),
                  ('fp2', 'up1', '0003', NULL, '2026-10-02T10:00:00Z', '2026-10-02', '1 Main', 'Winnipeg', 'MB', 'CA', 'DIESEL', 'diesel', 100, 15000, 'k2'),
                  ('fp3', 'up1', '0017', NULL, '2026-10-02T10:00:00Z', '2026-10-02', '1 Main', 'Winnipeg', 'MB', 'CA', 'DIESEL', 'diesel', 100, 15000, 'k3')`),
    ])
    let items = await get<AttentionItem[]>('/attention')
    expect(items.find((i) => i.id === 'fuel_no_unit')).toMatchObject({ severity: 'warning', count: 3, to: '/fuel', search: { view: 'cards' }, detail: expect.stringContaining('2 fuel cards are not in the card list') })
    expect(items.find((i) => i.id === 'fuel_stale')).toMatchObject({ severity: 'warning', title: 'Petro-Pass file is 10 days old' })
    // a fresh file clears the stale line; a card with a truck clears the purchases
    await env.DB.batch([run(`UPDATE fuel_uploads SET created_at = ${daysAgo(3)}`), run(`UPDATE fuel_purchases SET unit_id = 't1'`)])
    items = await get<AttentionItem[]>('/attention')
    expect(items.some((i) => i.id === 'fuel_stale' || i.id === 'fuel_no_unit')).toBe(false)
  })

  it('counts Samsara vehicles waiting for a unit, overdue safety dates and unpaid POs', async () => {
    await env.DB.batch([
      run(UNITS),
      run(`INSERT INTO samsara_vehicle_matches (samsara_vehicle_id, status) VALUES ('s1', 'pending'), ('s2', 'pending'), ('s3', 'confirmed')`),
      run(`INSERT INTO work_orders (id, opened_on, safety_due, review_status) VALUES ('w1', '2025-01-10', '2025-12-31', 'approved'), ('w2', '2025-02-10', '2099-01-01', 'approved')`),
      ...woUnits('w1', 't1'),
      ...woUnits('w2', 't2'),
      po('p1', '2001', '2020-01-05', 't1', 123456, 'due', 'approved'),
    ])
    const items = await get<AttentionItem[]>('/attention')
    expect(items.find((i) => i.id === 'samsara_matches')).toMatchObject({ severity: 'info', count: 2, to: '/settings' })
    expect(items.find((i) => i.id === 'safety_overdue')).toMatchObject({ severity: 'error', count: 1, detail: expect.stringContaining('7101 (2025-12-31)') })
    expect(items.some((i) => i.id === 'safety_soon')).toBe(false)
    expect(items.find((i) => i.id === 'po_due')).toMatchObject({ severity: 'warning', count: 1, detail: '$1,234.56 CAD outstanding' })
  })
})

// ------------------------------------------------------------------ books health

describe('GET /api/books-health', () => {
  it('counts records by review state and flags by rule', async () => {
    await env.DB.batch([
      run(UNITS),
      wo('w1', '2026-09-01', null, 'approved'),
      wo('w2', '2026-09-02', null, 'needs_review'),
      wo('w3', '2026-09-03', null, 'draft'),
      wo('w4', '2026-09-03', null, 'approved', true), // rejected: not counted
      po('p1', '3001', '2026-09-05', 't1', 100, 'paid', 'approved'),
      run(`INSERT INTO purchase_orders (id, ledger, po_number, po_status) VALUES ('blank', 'main', '3100', 'issued')`),
      run(`INSERT INTO fuel_uploads (id, filename, sha256, status) VALUES ('up1', 'a.xlsx', 'a', 'applied')`),
      run(`INSERT INTO fuel_purchases (id, upload_id, card, purchased_at, local_date, station, city, region, country, product_raw, kind, litres, gross_minor, dedupe_key)
           VALUES ('fp1', 'up1', '0003', '2026-10-01T10:00:00Z', '2026-10-01', '1 Main', 'Winnipeg', 'MB', 'CA', 'DIESEL', 'diesel', 100, 15000, 'k1')`),
      run(`INSERT INTO data_flags (id, record_table, record_id, rule, severity) VALUES
        ('f1', 'work_orders', 'w2', 'unit_unresolved', 'warning'), ('f2', 'work_orders', 'w3', 'unit_unresolved', 'warning'),
        ('f3', 'purchase_orders', 'p1', 'currency_assumed', 'info'), ('f4', 'work_orders', 'w4', 'unit_unresolved', 'warning')`),
      run(`INSERT INTO data_flags (id, record_table, record_id, rule, severity, status) VALUES ('f5', 'work_orders', 'w1', 'date_missing', 'warning', 'dismissed')`),
      run(`INSERT INTO import_batches (id, source_file) VALUES ('b1', 'x.xlsx')`),
      run(`INSERT INTO import_rows (id, batch_id, row_number, raw_json, status) VALUES ('r1', 'b1', 1, '{}', 'imported'), ('r2', 'b1', 2, '{}', 'imported'), ('r3', 'b1', 3, '{}', 'needs_review')`),
    ])
    const h = await get<BooksHealth>('/books-health')
    expect(h.byType.map((t) => [t.recordType, t.approved, t.needsReview, t.draft])).toEqual([
      ['work_orders', 1, 1, 1],
      ['purchase_orders', 1, 0, 0],
      ['fuel_purchases', 0, 0, 1],
    ])
    // 2 approved of 4 work orders and filled POs; fuel has no approval step and stays out
    expect(h.verifiedShare).toBe(0.5)
    expect(h.openFlags).toBe(3)
    expect(h.flagsByRule).toEqual([
      { rule: 'unit_unresolved', label: 'Truck not on the list', severity: 'warning', open: 2 },
      { rule: 'currency_assumed', label: 'Currency assumed CAD', severity: 'info', open: 1 },
    ])
    expect(h.importRows).toEqual([
      { status: 'imported', count: 2 },
      { status: 'needs_review', count: 1 },
      { status: 'skipped', count: 0 },
    ])
    expect(h.byType.find((t) => t.recordType === 'fuel_purchases')!.note).toBeTruthy()
  })

  it('is fully verified with nothing in the books', async () => {
    const h = await get<BooksHealth>('/books-health')
    expect(h).toMatchObject({ verifiedShare: 1, openFlags: 0, flagsByRule: [] })
    expect(h.importRows.every((r) => r.count === 0)).toBe(true)
  })
})

// ------------------------------------------------------------------ search

describe('GET /api/search', () => {
  beforeEach(async () => {
    await env.DB.batch([
      run(UNITS),
      run(`INSERT INTO vendors (id, canonical_name, category) VALUES ('v1', 'Summit Truck Parts', 'parts'), ('v2', 'Prairie Tire', 'tires')`),
      run(`INSERT INTO vendor_aliases (alias, vendor_id) VALUES ('summit', 'v1'), ('prairie tire', 'v2')`),
      po('p1', '503001', '2026-09-05', 't1', 100, 'paid', 'approved'),
      po('p2', '119001', '2026-09-06', 't1', 100, 'paid', 'approved'),
      run(`UPDATE purchase_orders SET invoice_number = 'INV-7788' WHERE id = 'p2'`),
      run(`INSERT INTO purchase_orders (id, ledger, po_number, po_status) VALUES ('blank', 'main', '503999', 'issued')`),
      run(`INSERT INTO work_orders (id, legacy_number, opened_on, repairs_text, invoice_number, review_status) VALUES
        ('w1', '12', '2026-09-01', 'Replaced brake chamber, left rear', NULL, 'approved'),
        ('w2', '98', '2026-09-02', 'Oil change', 'A-5521', 'approved'),
        ('w3', '77', '2026-09-03', 'Brake lines', NULL, 'approved')`),
      run(`UPDATE work_orders SET rejected_at = '2026-10-01T00:00:00.000Z' WHERE id = 'w3'`),
      ...woUnits('w1', 't1'),
      run(`INSERT INTO documents (id, doc_type, source_channel, original_filename, status) VALUES ('doc-abc', 'work_order', 'web', 'brake_sheet_july.jpg', 'needs_review')`),
    ])
  })

  const search = (q: string) => get<SearchHit[]>(`/search?q=${encodeURIComponent(q)}`)

  it('finds units by number or plate, starting from the left', async () => {
    expect((await search('7101')).map((h) => [h.type, h.label])).toEqual([['unit', 'Unit 7101']])
    expect(await search('01')).toEqual([]) // "01" is inside 7101 but not the start of it
    const byPlate = await search('ab12')
    expect(byPlate[0]).toMatchObject({ type: 'unit', id: 't1', to: '/units/$unitId', params: { unitId: 't1' } })
    expect((await search('r5'))[0]).toMatchObject({ label: 'Unit R5001' })
    expect((await search('7103'))[0]!.sub).toContain('retired')
  })

  it('finds purchase orders by PO or invoice number, not blanks', async () => {
    expect((await search('5030')).map((h) => h.label)).toEqual(['PO 503001'])
    const byInvoice = await search('inv-77')
    expect(byInvoice).toEqual([expect.objectContaining({ type: 'purchase_order', id: 'p2', label: 'PO 119001', search: { focus: 'p2' } })])
  })

  it('finds work orders by number, invoice or the words of the repair, never rejected ones', async () => {
    expect((await search('12')).map((h) => h.id)).toContain('w1')
    expect((await search('a-55')).map((h) => h.id)).toEqual(['w2'])
    const brake = await search('brake')
    expect(brake.filter((h) => h.type === 'work_order').map((h) => h.id)).toEqual(['w1'])
    expect(brake[0]).toMatchObject({ search: { focus: 'w1' } })
    // two letters is too short to match inside text
    expect((await search('br')).filter((h) => h.type === 'work_order')).toEqual([])
  })

  it('finds vendors by name or spelling, and photos by file name', async () => {
    expect((await search('prairie')).map((h) => h.label)).toEqual(['Prairie Tire'])
    expect((await search('truck')).filter((h) => h.type === 'vendor').map((h) => h.label)).toEqual(['Summit Truck Parts'])
    expect((await search('summit')).filter((h) => h.type === 'vendor')).toHaveLength(1)
    expect(await search('brake_sheet')).toEqual([expect.objectContaining({ type: 'document', id: 'doc-abc', to: '/review/$documentId', params: { documentId: 'doc-abc' } })])
  })

  it('puts an exact match first', async () => {
    await env.DB.batch([
      run(`INSERT INTO units (id, unit_number, kind) VALUES ('x1', '91011', 'trailer'), ('x2', '910', 'trailer')`),
      run(`INSERT INTO vendors (id, canonical_name) VALUES ('v9', 'Summit'), ('v8', 'Summit Zeta')`),
    ])
    expect((await search('7101'))[0]).toMatchObject({ id: 't1', label: 'Unit 7101' })
    expect((await search('910'))[0]).toMatchObject({ id: 'x2', label: 'Unit 910' })
    expect((await search('summit')).filter((h) => h.type === 'vendor').map((h) => h.label)).toEqual(['Summit', 'Summit Truck Parts', 'Summit Zeta'])
  })

  it('takes what is typed literally and returns nothing for an empty box', async () => {
    expect(await search('')).toEqual([])
    expect(await search('   ')).toEqual([])
    expect(await search('%')).toEqual([])
    expect(await search('_')).toEqual([])
  })

  it('returns at most about twenty hits', async () => {
    const stmts = Array.from({ length: 30 }, (_, i) =>
      run(`INSERT INTO units (id, unit_number, kind) VALUES (?, ?, 'trailer')`).bind(`x${i}`, `777${String(i).padStart(2, '0')}`),
    )
    await env.DB.batch(stmts)
    expect((await search('777')).length).toBeLessThanOrEqual(20)
  })

  it('finds trip envelopes by number (and "Trip 7123"), not the dispatch', async () => {
    const trip = (over: Partial<TripRow>): TripRow => ({
      id: newTripId(),
      tripNumbers: ['7123'],
      unitId: 't1',
      rawUnitText: '7101',
      drivers: [],
      startDate: '2026-10-06',
      endDate: '2026-10-08',
      startAt: '2026-10-06T13:00:00.000Z',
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
      reviewStatus: 'needs_review',
      documentId: null,
      ...over,
    })
    await env.DB.batch([
      ...tripSaveStmts(env.DB, trip({})),
      ...tripSaveStmts(env.DB, trip({ id: newTripId(), tripNumbers: ['7129'] })),
      run(`INSERT INTO customers (id, name) VALUES ('c-prairie', 'Prairie Cold Foods')`),
    ])
    const byNumber = await search('7123')
    expect(byNumber.filter((h) => h.type === 'trip')).toEqual([
      expect.objectContaining({ type: 'trip', label: 'Trip 7123 · 7101', to: '/trips', search: { focus: byNumber.find((h) => h.type === 'trip')!.id, open: byNumber.find((h) => h.type === 'trip')!.id } }),
    ])
    expect((await search('trip 7123')).filter((h) => h.type === 'trip')).toHaveLength(1)
    expect((await search('712')).filter((h) => h.type === 'trip').map((h) => h.label).sort()).toEqual(['Trip 7123 · 7101', 'Trip 7129 · 7101'])
    expect((await search('prairie')).map((h) => h.type)).not.toContain('trip')
    expect((await search('prairie')).every((h) => h.to !== '/dispatch' && !h.to.startsWith('/dispatch/'))).toBe(true)
  })

  it('finds drivers by name or spelling, never by phone, and mechanics by name', async () => {
    await env.DB.batch([
      run(`INSERT INTO drivers (id, name, phone, status) VALUES ('d1', 'Ravi Patel', '2045550100', 'active'), ('d2', 'Chen Wei', NULL, 'inactive')`),
      run(`INSERT INTO driver_aliases (alias, driver_id) VALUES ('r. patel', 'd1')`),
      run(`INSERT INTO mechanics (id, name, status) VALUES ('m1', 'Septien', 'active')`),
    ])
    expect((await search('ravi')).filter((h) => h.type === 'driver')).toEqual([
      expect.objectContaining({ type: 'driver', id: 'd1', label: 'Ravi Patel', to: '/drivers', search: { focus: 'd1' } }),
    ])
    expect((await search('r. pate')).filter((h) => h.type === 'driver').map((h) => h.id)).toEqual(['d1'])
    expect((await search('2045550100')).filter((h) => h.type === 'driver')).toEqual([])
    expect((await search('sept')).filter((h) => h.type === 'mechanic')).toEqual([
      expect.objectContaining({ type: 'mechanic', id: 'm1', label: 'Septien', to: '/mechanics', search: { focus: 'm1' } }),
    ])
    expect((await search('pa')).filter((h) => h.type === 'driver')).toEqual([])
    expect((await search('pat')).filter((h) => h.type === 'driver').map((h) => h.id)).toEqual(['d1'])
  })

  it('finds fuel purchases by station or card once three letters are typed', async () => {
    await env.DB.batch([
      run(`INSERT INTO fuel_uploads (id, filename, sha256, status) VALUES ('u1', 'f.xlsx', 'x', 'applied')`),
      run(
        `INSERT INTO fuel_purchases (id, upload_id, card, unit_id, purchased_at, local_date, station, city, region, country, product_raw, kind, litres, gross_minor, dedupe_key)
         VALUES ('fp1', 'u1', '0017', 't1', '2026-10-07T15:00:00.000Z', '2026-10-07', 'Co-op Brandon', 'Brandon', 'MB', 'CA', 'DIESEL', 'diesel', 400, 30000, 'k1')`,
      ),
    ])
    expect((await search('co-op')).filter((h) => h.type === 'fuel_purchase')).toEqual([
      expect.objectContaining({ type: 'fuel_purchase', id: 'fp1', to: '/fuel', search: { q: 'co-op', focus: 'fp1' } }),
    ])
    expect((await search('0017')).filter((h) => h.type === 'fuel_purchase').map((h) => h.id)).toEqual(['fp1'])
    expect((await search('co')).filter((h) => h.type === 'fuel_purchase')).toEqual([])
  })
})

// ------------------------------------------------------------------ vendors

describe('GET /api/vendors', () => {
  it('lists vendors with spellings and approved PO count and spend, biggest first', async () => {
    await env.DB.batch([
      run(UNITS),
      run(`INSERT INTO vendors (id, canonical_name, category) VALUES ('v1', 'Summit', 'parts'), ('v2', 'Prairie Tire', 'tires'), ('v3', 'Brand New', NULL)`),
      run(`INSERT INTO vendors (id, canonical_name, is_active) VALUES ('v4', 'Retired Shop', 0)`),
      run(`INSERT INTO vendor_aliases (alias, vendor_id) VALUES ('summit', 'v1'), ('summit parts', 'v1'), ('prairie tire', 'v2')`),
      po('p1', '4001', '2026-09-05', 't1', 10000, 'paid', 'approved'),
      po('p2', '4002', '2026-09-06', 't1', 25000, 'paid', 'approved'),
      po('p3', '4003', '2026-09-07', 't1', 999999, 'paid', 'draft'), // a draft is not spend
      po('p4', '4004', '2026-09-08', 't1', 40000, 'paid', 'approved'),
      run(`UPDATE purchase_orders SET vendor_id = 'v1' WHERE id IN ('p1', 'p2', 'p3')`),
      run(`UPDATE purchase_orders SET vendor_id = 'v2' WHERE id = 'p4'`),
    ])
    const vendors = await get<Vendor[]>('/vendors')
    expect(vendors).toEqual([
      { id: 'v2', canonicalName: 'Prairie Tire', category: 'tires', aliases: ['prairie tire'], poCount: 1, spendCadMinor: 40000 },
      { id: 'v1', canonicalName: 'Summit', category: 'parts', aliases: ['summit', 'summit parts'], poCount: 2, spendCadMinor: 35000 },
      { id: 'v3', canonicalName: 'Brand New', category: null, aliases: [], poCount: 0, spendCadMinor: 0 },
    ])
  })
})
