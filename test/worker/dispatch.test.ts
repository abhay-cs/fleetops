import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Customer, Dispatch, DispatchDetail, DispatchSearchHit, LaneSummary, Location } from '../../shared/types'
import worker from '../../worker/index'

async function call(path: string, method = 'GET', body?: unknown, user = 'dispatch@example.com') {
  const ctx = createExecutionContext()
  const res = await worker.fetch(
    new Request(`https://fleet.test/api${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }) as Request<
      unknown,
      IncomingRequestCfProperties
    >,
    { ...env, ENVIRONMENT: 'development', DEV_USER_EMAIL: user, ORS_API_KEY: '', GOOGLE_PLACES_KEY: '' },
    ctx,
  )
  await waitOnExecutionContext(ctx)
  return res
}
const json = async <T>(res: Response) => (await res.json()) as T

const WPG = { address: '1000 Logan Ave, Winnipeg, MB', city: 'Winnipeg', region: 'MB', country: 'CA', lat: 49.91, lon: -97.2, placeId: 'g-wpg', precision: 'address' }
const REG = { address: '200 Ring Rd, Regina, SK', city: 'Regina', region: 'SK', country: 'CA', lat: 50.45, lon: -104.62, placeId: null, precision: 'city' }
const FAR = { address: '4100 Main Ave, Fargo, ND', city: 'Fargo', region: 'ND', country: 'US', lat: 46.83, lon: -96.85, placeId: 'g-far', precision: 'address' }

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM dispatch_edits`),
    env.DB.prepare(`DELETE FROM order_edits`),
    env.DB.prepare(`DELETE FROM dispatch_charges`),
    env.DB.prepare(`DELETE FROM order_trips`),
    env.DB.prepare(`DELETE FROM order_customers`),
    env.DB.prepare(`DELETE FROM orders`),
    env.DB.prepare(`DELETE FROM dispatch_dead_miles`),
    env.DB.prepare(`DELETE FROM dispatches`),
    env.DB.prepare(`DELETE FROM route_cache`),
    env.DB.prepare(`DELETE FROM locations`),
    env.DB.prepare(`DELETE FROM customers`),
    env.DB.prepare(`DELETE FROM work_order_units`),
    env.DB.prepare(`DELETE FROM work_orders`),
    env.DB.prepare(`DELETE FROM drivers`),
    env.DB.prepare(`DELETE FROM units`),
    env.DB.prepare(`DELETE FROM fx_rates`),
    env.DB.prepare(`DELETE FROM change_log`),
    env.DB.prepare(`INSERT INTO units (id, unit_number, kind, status) VALUES ('u1', '7102', 'truck', 'active'), ('u2', '7107', 'truck', 'active')`),
    env.DB.prepare(`INSERT INTO drivers (id, name, status) VALUES ('d1', 'Ravi Patel', 'active'), ('d2', 'Chen Wei', 'active')`),
    env.DB.prepare(`INSERT INTO fx_rates (pair, rate_date, rate_micro) VALUES ('USDCAD', '2026-10-01', 1370000), ('USDCAD', '2026-10-02', 1380000)`),
  ])
})

async function setup() {
  const customer = await json<Customer>(await call('/customers', 'POST', { name: 'Prairie Cold Foods', defaultCurrency: 'CAD', defaultRateType: 'per_mile' }))
  const wpg = await json<Location>(await call('/locations', 'POST', WPG))
  const reg = await json<Location>(await call('/locations', 'POST', REG))
  const far = await json<Location>(await call('/locations', 'POST', FAR))
  return { customer, wpg, reg, far }
}

const input = (s: Awaited<ReturnType<typeof setup>>, over: Record<string, unknown> = {}) => ({
  customerId: s.customer.id,
  originId: s.wpg.id,
  destinationId: s.reg.id,
  portId: null,
  rateType: 'flat',
  unitPriceMinor: 250_000,
  currency: 'CAD',
  driverId: 'd1',
  unitId: 'u1',
  pickupOn: '2026-10-01',
  deliveryOn: '2026-10-02',
  ...over,
})

describe('customers and places', () => {
  it('adds a customer once, whatever the capitalisation', async () => {
    const s = await setup()
    expect(s.customer).toMatchObject({ name: 'Prairie Cold Foods', defaultCurrency: 'CAD', defaultRateType: 'per_mile', tripCount: 0 })
    const again = await call('/customers', 'POST', { name: 'prairie cold foods' })
    expect(again.status).toBe(409)
    expect((await json<{ error: string }>(again)).error).toMatch(/already exists/)
  })

  it('saves a picked place once, and lists the customer’s places first', async () => {
    const s = await setup()
    const same = await json<Location>(await call('/locations', 'POST', { ...WPG, address: 'other text' })) // same Google place
    expect(same.id).toBe(s.wpg.id)
    expect((await call('/locations', 'POST', { ...WPG, lat: 2 })).status).toBe(422) // not in North America
    await call('/dispatches', 'POST', input(s))
    const lists = await json<{ customer: Location[]; all: Location[] }>(await call(`/locations?customer=${s.customer.id}`))
    expect(lists.customer.map((l) => l.city).sort()).toEqual(['Regina', 'Winnipeg'])
    expect(lists.all.map((l) => l.city)).toEqual(['Fargo'])
  })

  it('gives a town-only place the better pin when the same Google place comes back placed, and drops its cached routes', async () => {
    const town = { address: '10 Hillcrest Road, Centreport, MB', city: 'Winnipeg', region: 'MB', country: 'CA', lat: 49.8955, lon: -97.1385, placeId: 'g-cp', precision: 'city', source: 'town' }
    const saved = await json<Location>(await call('/locations', 'POST', town))
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO route_cache (key, km, line, provider) VALUES (?, 1, '[]', 'x'), (?, 1, '[]', 'x'), ('other>place@-', 1, '[]', 'x')`).bind(`${saved.id}>dest@-`, `orig>${saved.id}@port`),
    ])
    const better = await json<Location>(await call('/locations', 'POST', { ...town, city: 'Centreport', lat: 49.9502, lon: -97.236, precision: 'address', source: 'geocodio' }))
    expect(better).toMatchObject({ id: saved.id, city: 'Centreport', lat: 49.9502, lon: -97.236, precision: 'address' })
    const row = await env.DB.prepare(`SELECT coord_source FROM locations WHERE id = ?`).bind(saved.id).first<{ coord_source: string }>()
    expect(row!.coord_source).toBe('geocodio')
    const keys = (await env.DB.prepare(`SELECT key FROM route_cache ORDER BY key`).all<{ key: string }>()).results.map((r) => r.key)
    expect(keys).toEqual(['other>place@-'])
    // Never the other way: a town pin doesn't replace a house pin.
    const again = await json<Location>(await call('/locations', 'POST', town))
    expect(again).toMatchObject({ id: saved.id, precision: 'address', lat: 49.9502 })
    await env.DB.prepare(`DELETE FROM route_cache`).run()
  })

  it('lists the border crossings, west to east', async () => {
    const ports = await json<{ id: string; name: string; lat: number; lon: number }[]>(await call('/ports'))
    expect(ports).toHaveLength(26) // 8 from 0007 + 18 from 0021
    expect(ports.map((p) => p.id)).toEqual(expect.arrayContaining(['poe-emerson', 'poe-boissevain', 'poe-pacific-highway', 'poe-st-stephen', 'poe-gordie-howe']))
    expect(new Set(ports.map((p) => p.name)).size).toBe(26)
    expect(ports.map((p) => p.lon)).toEqual([...ports.map((p) => p.lon)].sort((a, b) => a - b))
    // every pin sits on the Canada–US border band, not somewhere inland
    for (const p of ports) {
      expect(p.lat).toBeGreaterThan(42)
      expect(p.lat).toBeLessThan(49.1)
      expect(p.lon).toBeGreaterThan(-123.5)
      expect(p.lon).toBeLessThan(-66.5)
    }
  })

  it('routes a cross-border dispatch through a new crossing', async () => {
    const s = await setup()
    const d = await json<Dispatch>(await call('/dispatches', 'POST', input(s, { destinationId: s.far.id, portId: 'poe-boissevain' })))
    expect(d.port).toMatchObject({ id: 'poe-boissevain', name: 'Boissevain MB / Dunseith ND (Peace Garden)' })
    const viaEmerson = await json<{ km: number }>(await call(`/route?origin=${s.wpg.id}&destination=${s.far.id}&port=poe-emerson`))
    expect(d.plannedKm).toBeGreaterThan(viaEmerson.km) // the Peace Garden is well west of the direct Winnipeg–Fargo road
  })
})

describe('dispatches', () => {
  it('creates a dispatch with the next trip number, the planned km and the CAD amount', async () => {
    const s = await setup()
    const res = await call('/dispatches', 'POST', input(s))
    expect(res.status).toBe(201)
    const d = await json<Dispatch>(res)
    expect(d).toMatchObject({ number: '1', customer: { name: 'Prairie Cold Foods' }, pricing: { type: 'flat', quantity: 1 }, unit: { unitNumber: '7102' }, driver: { name: 'Ravi Patel' } })
    expect(d.plannedKm).toBeGreaterThan(400)
    expect(d.rate).toMatchObject({ amountOriginalMinor: 250_000, currencyOriginal: 'CAD', amountCadMinor: 250_000 })
    const next = await json<Dispatch>(await call('/dispatches', 'POST', input(s)))
    expect(next.number).toBe('2')
  })

  it('works a per-mile total out from the planned miles', async () => {
    const s = await setup()
    const d = await json<Dispatch>(await call('/dispatches', 'POST', input(s, { rateType: 'per_mile', unitPriceMinor: 285 })))
    expect(d.pricing.quantity).toBe(Math.round(d.plannedKm! / 1.609344))
    expect(d.rate.amountOriginalMinor).toBe(285 * d.pricing.quantity)
  })

  it('converts USD at the pickup day’s Bank of Canada rate and freezes it', async () => {
    const s = await setup()
    const d = await json<Dispatch>(await call('/dispatches', 'POST', input(s, { currency: 'USD', unitPriceMinor: 200_000, pickupOn: '2026-10-02' })))
    expect(d.rate).toMatchObject({ amountCadMinor: 276_000, fxRateMicro: 1_380_000, fxRateDate: '2026-10-02', fxProvisional: false })
    // A newer rate for that day must not change a frozen amount when an untracked/unrelated field is edited.
    await env.DB.prepare(`UPDATE fx_rates SET rate_micro = 1500000 WHERE rate_date = '2026-10-02'`).run()
    const edited = await json<DispatchDetail>(await call(`/dispatches/${d.id}`, 'PUT', input(s, { currency: 'USD', unitPriceMinor: 200_000, pickupOn: '2026-10-02', deliveryOn: '2026-10-05' })))
    expect(edited.rate.amountCadMinor).toBe(276_000)
    // Changing the price converts again.
    const repriced = await json<DispatchDetail>(await call(`/dispatches/${d.id}`, 'PUT', input(s, { currency: 'USD', unitPriceMinor: 210_000, pickupOn: '2026-10-02' })))
    expect(repriced.rate.amountCadMinor).toBe(315_000)
  })

  it('needs a border crossing on a cross-border lane, and drops one on a domestic lane', async () => {
    const s = await setup()
    const missing = await call('/dispatches', 'POST', input(s, { destinationId: s.far.id }))
    expect(missing.status).toBe(422)
    expect((await json<{ error: string }>(missing)).error).toMatch(/crossing/)
    const ok = await json<Dispatch>(await call('/dispatches', 'POST', input(s, { destinationId: s.far.id, portId: 'poe-emerson' })))
    expect(ok.port?.name).toMatch(/Emerson/)
    const domestic = await json<Dispatch>(await call('/dispatches', 'POST', input(s, { portId: 'poe-emerson' })))
    expect(domestic.port).toBeNull()
  })

  it('refuses unknown references, bad dates and implausible prices in plain words', async () => {
    const s = await setup()
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ customerId: 'nope' }, /customer/],
      [{ originId: s.wpg.id, destinationId: s.wpg.id }, /same place/],
      [{ driverId: 'nope' }, /driver/],
      [{ unitId: 'nope' }, /truck/],
      [{ pickupOn: 'tomorrow' }, /pickup date/],
      [{ deliveryOn: '2026-09-01' }, /before pickup/],
      [{ unitPriceMinor: 0 }, /price/],
      [{ unitPriceMinor: 999_999_900 }, /over \$50,000/],
      [{ rateType: 'per_km' }, /not valid/],
    ]
    for (const [over, msg] of cases) {
      const res = await call('/dispatches', 'POST', input(s, over))
      expect(res.status, JSON.stringify(over)).toBe(422)
      expect((await json<{ error: string }>(res)).error).toMatch(msg)
    }
  })

  it('logs who changed the tracked fields, and nothing for untracked ones', async () => {
    const s = await setup()
    const d = await json<Dispatch>(await call('/dispatches', 'POST', input(s)))
    const edited = await json<DispatchDetail>(await call(`/dispatches/${d.id}`, 'PUT', input(s, { unitPriceMinor: 260_000, unitId: 'u2', deliveryOn: '2026-10-09' }), 'other@example.com'))
    expect(edited.edits.map((e) => e.field).sort()).toEqual(['rate', 'unit'])
    expect(edited.edits.find((e) => e.field === 'unit')).toMatchObject({ oldValue: '7102', newValue: '7107', editedBy: 'other@example.com' })
    expect(edited.updatedBy).toBe('other@example.com')
    const detail = await json<DispatchDetail>(await call(`/dispatches/${d.id}`))
    expect(detail.edits).toHaveLength(2)
    expect((await call('/dispatches/nope')).status).toBe(404)
  })

  it('filters by date, customer, lane, price and search words', async () => {
    const s = await setup()
    await call('/dispatches', 'POST', input(s))
    await call('/dispatches', 'POST', input(s, { pickupOn: '2026-08-01', deliveryOn: null, driverId: 'd2', unitId: 'u2', unitPriceMinor: 90_000 }))
    const list = async (qs: string) => json<Dispatch[]>(await call(`/dispatches?${qs}`))
    expect(await list('from=2026-09-01&to=2026-12-31')).toHaveLength(1)
    expect(await list(`customer=${s.customer.id}`)).toHaveLength(2)
    expect(await list(`lane=${encodeURIComponent(`${s.wpg.id}>${s.reg.id}@-`)}`)).toHaveLength(2)
    expect(await list('rmin=1000')).toHaveLength(1)
    expect((await list('q=chen 7107'))[0]?.driver?.name).toBe('Chen Wei')
    expect(await list('q=regina prairie')).toHaveLength(2)
    expect(await list('q=2')).toHaveLength(1) // a bare number is a trip number
    expect(await list('q=trip%202')).toHaveLength(1)
    expect(await list('q=nothing-like-this')).toHaveLength(0)
  })

  it('summarises lanes with the last price, and suggests the driver’s last truck', async () => {
    const s = await setup()
    await call('/dispatches', 'POST', input(s, { pickupOn: '2026-09-01' }))
    await call('/dispatches', 'POST', input(s, { pickupOn: '2026-10-01', unitPriceMinor: 260_000, unitId: 'u2' }))
    const lanes = await json<LaneSummary[]>(await call(`/customers/${s.customer.id}/lanes?from=2026-01-01&to=2026-12-31`))
    expect(lanes).toHaveLength(1)
    expect(lanes[0]!.stats).toMatchObject({ trips: 2, lastRunOn: '2026-10-01', minCadMinor: 250_000, maxCadMinor: 260_000 })
    const lane = await json<{ lane: LaneSummary | null }>(await call(`/dispatches/lane?origin=${s.wpg.id}&destination=${s.reg.id}&customer=${s.customer.id}`))
    expect(lane.lane?.lastPricing?.pricing.unitPriceMinor).toBe(260_000)
    const sug = await json<{ suggestion: { unit: { unitNumber: string }; lastUsedOn: string } | null }>(await call('/dispatches/suggest-unit?driver=d1'))
    expect(sug.suggestion).toMatchObject({ unit: { unitNumber: '7107' }, lastUsedOn: '2026-10-01' })
    expect((await json<{ suggestion: unknown }>(await call('/dispatches/suggest-unit?driver=d2'))).suggestion).toBeNull()
  })

  it('never lets an estimate replace a saved distance on the same lane', async () => {
    const s = await setup()
    const d = await json<Dispatch>(await call('/dispatches', 'POST', input(s, { rateType: 'per_mile', unitPriceMinor: 285 })))
    // Without a truck route (no ORS key here) the lane's estimate is recomputed or changes later ...
    await env.DB.prepare(`UPDATE route_cache SET km = 999`).run()
    const sameLane = await json<DispatchDetail>(await call(`/dispatches/${d.id}`, 'PUT', input(s, { rateType: 'per_mile', unitPriceMinor: 285, driverId: 'd2' })))
    expect(sameLane.plannedKm).toBe(d.plannedKm) // ... but changing the driver doesn't move the price
    expect(sameLane.rate.amountOriginalMinor).toBe(d.rate.amountOriginalMinor)
    const newLane = await json<DispatchDetail>(await call(`/dispatches/${d.id}`, 'PUT', input(s, { rateType: 'per_mile', unitPriceMinor: 285, destinationId: s.far.id, portId: 'poe-emerson' })))
    expect(newLane.plannedKm).not.toBe(d.plannedKm) // a new lane is routed afresh
  })

  it('caches routes, so a repeat lane does not re-route', async () => {
    const s = await setup()
    const first = await json<{ cached: boolean; km: number }>(await call(`/route?origin=${s.wpg.id}&destination=${s.far.id}&port=poe-emerson`))
    const again = await json<{ cached: boolean; km: number }>(await call(`/route?origin=${s.wpg.id}&destination=${s.far.id}&port=poe-emerson`))
    expect(first.cached).toBe(false)
    expect(again).toMatchObject({ cached: true, km: first.km })
  })

  it('searches only dispatch data for ⌘K', async () => {
    const s = await setup()
    await call('/dispatches', 'POST', input(s))
    const hits = await json<DispatchSearchHit[]>(await call('/dispatch/search?q=prairie'))
    expect(hits.map((h) => h.type)).toEqual(['customer', 'dispatch'])
    const driverHits = await json<DispatchSearchHit[]>(await call('/dispatch/search?q=ravi'))
    expect(driverHits[0]).toMatchObject({ type: 'driver', label: 'Ravi Patel' })
    expect(await json<DispatchSearchHit[]>(await call('/dispatch/search?q='))).toEqual([])
  })
})

describe('recent work orders on a truck', () => {
  it('lists unapproved or last-week work orders only', async () => {
    const today = new Date().toISOString().slice(0, 10)
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO work_orders (id, opened_on, repairs_text, review_status) VALUES ('w1', ?, 'Brakes', 'approved'), ('w2', '2025-01-01', 'Old', 'approved'), ('w3', '2025-02-01', 'Tires', 'needs_review')`).bind(today),
      env.DB.prepare(`INSERT INTO work_order_units (work_order_id, unit_id) VALUES ('w1', 'u1'), ('w2', 'u1'), ('w3', 'u1')`),
    ])
    const wos = await json<{ id: string }[]>(await call('/units/u1/recent-work-orders'))
    expect(wos.map((w) => w.id).sort()).toEqual(['w1', 'w3'])
  })
})

describe('driver pay', () => {
  it('saves per-mile pay × the planned miles, and can be added after the dispatch is saved', async () => {
    const s = await setup()
    const d = await json<Dispatch>(await call('/dispatches', 'POST', input(s)))
    expect(d.driverPay).toBeNull() // not set when the dispatch is created
    const res = await call(`/dispatches/${d.id}`, 'PUT', input(s, { driverPayType: 'per_mile', driverPayMinor: 65 }))
    expect(res.status).toBe(200)
    const after = await json<DispatchDetail>(res)
    const miles = d.plannedKm != null ? Math.round(d.plannedKm / 1.609344) : 0
    expect(after.driverPay).toEqual({ type: 'per_mile', unitPriceMinor: 65, quantity: miles, totalMinor: 65 * miles })
    expect(after.edits.find((e) => e.field === 'driverPay')).toMatchObject({ oldValue: null, newValue: `$0.65 per mile × ${miles.toLocaleString('en-CA')} mi = $${((65 * miles) / 100).toLocaleString('en-CA', { minimumFractionDigits: 2 })}` })
  })

  it('makes it the driver’s rate on the driver list only when ticked, and logs that', async () => {
    const s = await setup()
    await call('/dispatches', 'POST', input(s, { driverPayType: 'per_mile', driverPayMinor: 60 }))
    expect((await env.DB.prepare(`SELECT pay_per_mile_minor AS r FROM drivers WHERE id = 'd1'`).first<{ r: number | null }>())?.r).toBeNull()
    await call('/dispatches', 'POST', input(s, { driverPayType: 'per_mile', driverPayMinor: 62, saveDriverRate: true }))
    expect((await env.DB.prepare(`SELECT pay_per_mile_minor AS r FROM drivers WHERE id = 'd1'`).first<{ r: number | null }>())?.r).toBe(62)
    const log = await env.DB.prepare(`SELECT field, old_value AS o, new_value AS n FROM field_corrections WHERE record_table = 'drivers' AND record_id = 'd1'`).first()
    expect(log).toEqual({ field: 'payPerMileMinor', o: null, n: '0.62' })
  })

  it('takes a flat pay, and refuses pay with no driver or a silly rate', async () => {
    const s = await setup()
    const flat = await json<Dispatch>(await call('/dispatches', 'POST', input(s, { driverPayType: 'flat', driverPayMinor: 40_000 })))
    expect(flat.driverPay).toMatchObject({ type: 'flat', quantity: 1, totalMinor: 40_000 })
    expect((await call('/dispatches', 'POST', input(s, { driverId: null, driverPayType: 'per_mile', driverPayMinor: 60 }))).status).toBe(422)
    expect((await call('/dispatches', 'POST', input(s, { driverPayType: 'per_mile', driverPayMinor: 6_000 }))).status).toBe(422)
    expect((await call('/dispatches', 'POST', input(s, { driverPayType: 'flat', driverPayMinor: 40_000, saveDriverRate: true }))).status).toBe(422)
  })
})

describe('typing or changing a trip number', () => {
  // After each test too: the file's shared setup deletes dispatches, which a leftover trip-sheet link would block.
  afterEach(async () => {
    await env.DB.batch([env.DB.prepare(`DELETE FROM trip_dispatches`), env.DB.prepare(`DELETE FROM trip_numbers`), env.DB.prepare(`DELETE FROM trips WHERE id IN ('e1', 'e2')`)])
  })
  beforeEach(async () => {
    await env.DB.batch([env.DB.prepare(`DELETE FROM trip_dispatches`), env.DB.prepare(`DELETE FROM trip_numbers`), env.DB.prepare(`DELETE FROM trips WHERE id IN ('e1', 'e2')`)])
  })
  const envelope = (id: string, number: string, status = 'needs_review') => [
    env.DB.prepare(`INSERT INTO trips (id, start_date, end_date, start_at, end_at, review_status) VALUES (?, '2026-10-01', '2026-10-02', '2026-10-01T13:00:00Z', '2026-10-02T23:00:00Z', ?)`).bind(id, status),
    env.DB.prepare(`INSERT INTO trip_numbers (trip_id, position, number) VALUES (?, 0, ?)`).bind(id, number),
  ]
  const links = async () => (await env.DB.prepare(`SELECT trip_id AS tripId, linked_by AS linkedBy FROM trip_dispatches`).all()).results

  it('uses a typed number, and new dispatches continue after it', async () => {
    const s = await setup()
    const d = await json<Dispatch>(await call('/dispatches', 'POST', input(s, { tripNumber: '#7500' })))
    expect(d.number).toBe('7500')
    expect((await json<Dispatch>(await call('/dispatches', 'POST', input(s)))).number).toBe('7501')
    expect((await json<Dispatch>(await call('/dispatches', 'POST', input(s, { tripNumber: '' })))).number).toBe('7502')
  })

  it('refuses a number another dispatch has, or one that is not a number', async () => {
    const s = await setup()
    await call('/dispatches', 'POST', input(s, { tripNumber: '7500' }))
    const taken = await call('/dispatches', 'POST', input(s, { tripNumber: '7500' }))
    expect(taken.status).toBe(422)
    expect((await json<{ error: string }>(taken)).error).toMatch(/already used/)
    expect((await call('/dispatches', 'POST', input(s, { tripNumber: '75A' }))).status).toBe(422)
  })

  it('changes the number on edit, logs it, and moves the trip-sheet link to the envelope with the new number', async () => {
    const s = await setup()
    await env.DB.batch([...envelope('e1', '7500'), ...envelope('e2', '7600')])
    const d = await json<Dispatch>(await call('/dispatches', 'POST', input(s, { tripNumber: '7500' })))
    expect(await links()).toEqual([{ tripId: 'e1', linkedBy: 'trip_number' }])
    const res = await call(`/dispatches/${d.id}`, 'PUT', input(s, { tripNumber: '7600' }))
    expect(res.status).toBe(200)
    const after = await json<DispatchDetail>(res)
    expect(after.number).toBe('7600')
    expect(after.edits.find((e) => e.field === 'number')).toMatchObject({ oldValue: '7500', newValue: '7600' })
    expect(await links()).toEqual([{ tripId: 'e2', linkedBy: 'trip_number' }])
    // Left blank on edit, the number stays.
    expect((await json<DispatchDetail>(await call(`/dispatches/${d.id}`, 'PUT', input(s)))).number).toBe('7600')
  })

  it('keeps the number of a dispatch on an approved trip sheet', async () => {
    const s = await setup()
    await env.DB.batch(envelope('e1', '7500', 'approved'))
    const d = await json<Dispatch>(await call('/dispatches', 'POST', input(s, { tripNumber: '7500' })))
    await env.DB.prepare(`INSERT INTO trip_dispatches (trip_id, dispatch_id, linked_by) VALUES ('e1', ?, 'confirmed')`).bind(d.id).run()
    const res = await call(`/dispatches/${d.id}`, 'PUT', input(s, { tripNumber: '7600' }))
    expect(res.status).toBe(422)
    expect((await json<{ error: string }>(res)).error).toMatch(/approved trip sheet/)
  })
})
