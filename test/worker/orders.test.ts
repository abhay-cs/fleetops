import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Customer, Dispatch, DispatchDetail, LaneSummary, Location, Order, OrderDetail, TripCandidate } from '../../shared/types'
import { refreshProvisionalDispatches } from '../../worker/jobs/fx'
import worker from '../../worker/index'

async function call(path: string, method = 'GET', body?: unknown) {
  const ctx = createExecutionContext()
  const res = await worker.fetch(
    new Request(`https://fleet.test/api${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }) as Request<
      unknown,
      IncomingRequestCfProperties
    >,
    { ...env, ENVIRONMENT: 'development', DEV_USER_EMAIL: 'dispatch@example.com', ORS_API_KEY: '', GOOGLE_PLACES_KEY: '' },
    ctx,
  )
  await waitOnExecutionContext(ctx)
  return res
}
const json = async <T>(res: Response) => (await res.json()) as T
const ok = async <T>(res: Response, status = 200) => {
  if (res.status !== status) throw new Error(`${res.status}: ${await res.text()}`)
  return json<T>(res)
}

const MTL = { address: '2100 Rue Notre-Dame, Montreal, QC', city: 'Montreal', region: 'QC', country: 'CA', lat: 45.5, lon: -73.56, placeId: 'g-mtl', precision: 'address' }
const WPG = { address: '1000 Logan Ave, Winnipeg, MB', city: 'Winnipeg', region: 'MB', country: 'CA', lat: 49.91, lon: -97.2, placeId: 'g-wpg', precision: 'address' }
const EDM = { address: '10000 Yellowhead Trail, Edmonton, AB', city: 'Edmonton', region: 'AB', country: 'CA', lat: 53.57, lon: -113.57, placeId: 'g-edm', precision: 'address' }

beforeEach(async () => {
  await env.DB.batch(
    ['dispatch_dead_miles', 'order_stops', 'dispatch_stops', 'order_edits', 'dispatch_charges', 'order_trips', 'order_customers', 'orders', 'trip_dispatches', 'trip_numbers', 'trips', 'dispatch_edits', 'dispatches', 'route_cache', 'locations', 'customers', 'drivers', 'units', 'fx_rates', 'fuel_purchases', 'app_settings']
      .map((t) => env.DB.prepare(`DELETE FROM ${t}`))
      .concat([
        env.DB.prepare(`INSERT INTO units (id, unit_number, kind, status) VALUES ('u1', '7102', 'truck', 'active'), ('u2', '7110', 'truck', 'active')`),
        env.DB.prepare(`INSERT INTO drivers (id, name, status, employment, pay_per_mile_minor) VALUES ('d1', 'A. Singh', 'active', 'employee', 60), ('d2', 'R. Dhillon', 'active', 'owner_operator', NULL)`),
        env.DB.prepare(`INSERT INTO fx_rates (pair, rate_date, rate_micro) VALUES ('USDCAD', '2026-10-20', 1385000)`),
      ]),
  )
})

async function setup() {
  const prairie = await ok<Customer>(await call('/customers', 'POST', { name: 'Prairie Foods' }), 201)
  const northline = await ok<Customer>(await call('/customers', 'POST', { name: 'Northline Supply' }), 201)
  const mtl = await ok<Location>(await call('/locations', 'POST', MTL), 201)
  const wpg = await ok<Location>(await call('/locations', 'POST', WPG), 201)
  const edm = await ok<Location>(await call('/locations', 'POST', EDM), 201)
  return { prairie, northline, mtl, wpg, edm }
}
type S = Awaited<ReturnType<typeof setup>>

const orderInput = (s: S, over: Record<string, unknown> = {}) => ({
  number: '89129',
  originId: s.mtl.id,
  destinationId: s.edm.id,
  portId: null,
  pickupOn: '2026-10-20',
  deliveryOn: '2026-10-25',
  customers: [
    { customerId: s.prairie.id, rateType: 'flat', unitPriceMinor: 420_000, currency: 'CAD' },
    { customerId: s.northline.id, rateType: 'flat', unitPriceMinor: 130_000, currency: 'USD' },
  ],
  ...over,
})
const trip = (from: Location, to: Location, over: Record<string, unknown> = {}) => ({ originId: from.id, destinationId: to.id, driverId: 'd1', unitId: 'u1', pickupOn: '2026-10-20', deliveryOn: '2026-10-22', ...over })
const dispatchRow = (id: string) => env.DB.prepare(`SELECT amount_original_minor AS orig, currency_original AS cur, amount_cad_minor AS cad, customer_id AS customer FROM dispatches WHERE id = ?`).bind(id).first<{ orig: number; cur: string; cad: number; customer: string }>()

describe('orders', () => {
  it('creates an order with two customers, converts USD once, and refuses a repeated number', async () => {
    const s = await setup()
    const o = await ok<OrderDetail>(await call('/orders', 'POST', orderInput(s)), 201)
    expect(o).toMatchObject({ number: '89129', status: 'needs_trip', tripCount: 0 })
    expect(o.customers.map((c) => c.rate.amountCadMinor)).toEqual([420_000, 180_050])
    expect(o.money.priceCadMinor).toBe(600_050)
    const again = await call('/orders', 'POST', orderInput(s))
    expect(again.status).toBe(422)
    expect((await json<{ error: string }>(again)).error).toMatch(/already exists/)
    expect((await call('/orders', 'POST', orderInput(s, { number: '' }))).status).toBe(422)
  })

  it('shares the price to its trips by miles, writes it on the trips, and adds up to the cent', async () => {
    const s = await setup()
    const o = await ok<OrderDetail>(await call('/orders', 'POST', orderInput(s)), 201)
    await ok(await call(`/orders/${o.id}/trips`, 'POST', trip(s.mtl, s.wpg)), 201)
    const after = await ok<OrderDetail>(await call(`/orders/${o.id}/trips`, 'POST', trip(s.wpg, s.edm, { driverId: 'd2', unitId: 'u2', pickupOn: '2026-10-23', deliveryOn: '2026-10-25', driverPayType: 'flat', driverPayMinor: 135_000 })), 201)
    expect(after.trips).toHaveLength(2)
    const shares = after.trips.map((t) => t.shareCadMinor!)
    expect(shares[0]! + shares[1]!).toBe(600_050)
    expect(shares[0]!).toBeGreaterThan(shares[1]!) // Montreal → Winnipeg is the longer stretch
    // Mixed currencies: each trip carries its CAD share.
    for (const t of after.trips) expect(await dispatchRow(t.dispatch.id)).toMatchObject({ cur: 'CAD', cad: t.shareCadMinor, customer: s.prairie.id })
    expect(after.trips[1]!.ownerOperator).toBe(true)
    expect(after.status).toBe('planned')
    expect(after.gaps).toEqual([])
    expect(after.split.reduce((a, x) => a + x.costShareCadMinor, 0)).toBe(after.money.costCadMinor)

    // A typed share wins; the other trip takes the rest.
    const typed = await ok<OrderDetail>(await call(`/orders/${o.id}/trips/${after.trips[1]!.dispatch.id}`, 'PATCH', trip(s.wpg, s.edm, { driverId: 'd2', unitId: 'u2', pickupOn: '2026-10-23', deliveryOn: '2026-10-25', sharePercent: 40 })))
    expect(typed.trips.map((t) => t.shareCadMinor)).toEqual([360_030, 240_020])
    expect(typed.edits[0]).toMatchObject({ field: 'share', oldValue: `Trip ${after.trips[1]!.dispatch.number}: by miles`, newValue: `Trip ${after.trips[1]!.dispatch.number}: 40%` })
    expect((await call(`/orders/${o.id}/trips/${after.trips[0]!.dispatch.id}`, 'PATCH', trip(s.mtl, s.wpg, { sharePercent: 70 }))).status).toBe(422) // 110%
  })

  it('adds a trip after another (a new stop) and shows gaps', async () => {
    const s = await setup()
    const o = await ok<OrderDetail>(await call('/orders', 'POST', orderInput(s)), 201)
    const one = await ok<OrderDetail>(await call(`/orders/${o.id}/trips`, 'POST', trip(s.mtl, s.edm)), 201)
    const first = one.trips[0]!.dispatch.id
    // Split at Winnipeg: the first trip now ends there, a new one runs on to Edmonton right after it.
    await ok(await call(`/orders/${o.id}/trips/${first}`, 'PATCH', trip(s.mtl, s.wpg)))
    const split = await ok<OrderDetail>(await call(`/orders/${o.id}/trips`, 'POST', trip(s.wpg, s.edm, { afterDispatchId: first })), 201)
    expect(split.trips.map((t) => `${t.dispatch.origin.city}>${t.dispatch.destination.city}`)).toEqual(['Montreal>Winnipeg', 'Winnipeg>Edmonton'])
    expect(split.gaps).toEqual([])
    await ok(await call(`/orders/${o.id}/trips/${first}`, 'PATCH', trip(s.mtl, s.edm)))
    const gap = await ok<OrderDetail>(await call(`/orders/${o.id}`))
    expect(gap.gaps).toHaveLength(1)
  })

  it('lets one trip carry two orders and shares its costs between them', async () => {
    const s = await setup()
    const a = await ok<OrderDetail>(await call('/orders', 'POST', orderInput(s, { customers: [{ customerId: s.prairie.id, rateType: 'flat', unitPriceMinor: 300_000, currency: 'CAD' }] })), 201)
    const b = await ok<OrderDetail>(await call('/orders', 'POST', orderInput(s, { number: '89130', customers: [{ customerId: s.northline.id, rateType: 'flat', unitPriceMinor: 100_000, currency: 'CAD' }] })), 201)
    const withTrip = await ok<OrderDetail>(await call(`/orders/${a.id}/trips`, 'POST', trip(s.mtl, s.wpg, { driverPayType: 'flat', driverPayMinor: 80_000 })), 201)
    const shared = withTrip.trips[0]!.dispatch
    const linked = await ok<OrderDetail>(await call(`/orders/${b.id}/trips/link`, 'POST', { tripNumber: shared.number }))
    expect(linked.trips[0]!.otherOrders).toEqual([{ id: a.id, number: '89129' }])
    expect(await dispatchRow(shared.id)).toMatchObject({ cad: 400_000 }) // both orders' shares
    const left = await ok<OrderDetail>(await call(`/orders/${a.id}`))
    expect(left.trips[0]!.driverPayCadMinor! + linked.trips[0]!.driverPayCadMinor!).toBe(80_000)
    expect(left.trips[0]!.driverPayCadMinor).toBe(60_000) // 3:1 by each order's share
    // Taking it off one order keeps the trip on the other.
    await ok(await call(`/orders/${b.id}/trips/${shared.id}`, 'DELETE'))
    expect(await dispatchRow(shared.id)).toMatchObject({ cad: 300_000 })
    // Once its trip sheet is approved, no order can be added to the trip (its numbers would change).
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO trips (id, start_date, end_date, start_at, end_at, review_status) VALUES ('e1', '2026-10-20', '2026-10-22', '2026-10-20T13:00:00Z', '2026-10-22T23:00:00Z', 'approved')`),
      env.DB.prepare(`INSERT INTO trip_dispatches (trip_id, dispatch_id, linked_by) VALUES ('e1', ?, 'confirmed')`).bind(shared.id),
    ])
    const refused = await call(`/orders/${b.id}/trips/link`, 'POST', { tripNumber: shared.number })
    expect(refused.status).toBe(422)
    expect((await json<{ error: string }>(refused)).error).toMatch(/approved trip sheet/)
    expect(await dispatchRow(shared.id)).toMatchObject({ cad: 300_000 })
  })

  it('adds extra money and costs to a trip', async () => {
    const s = await setup()
    const o = await ok<OrderDetail>(await call('/orders', 'POST', orderInput(s, { customers: [{ customerId: s.prairie.id, rateType: 'flat', unitPriceMinor: 300_000, currency: 'CAD' }] })), 201)
    const t = (await ok<OrderDetail>(await call(`/orders/${o.id}/trips`, 'POST', trip(s.mtl, s.wpg)), 201)).trips[0]!.dispatch
    await ok(await call(`/orders/${o.id}/trips/${t.id}/charges`, 'POST', { kind: 'money', label: 'Detention billed', amountMinor: 15_000, currency: 'CAD' }), 201)
    const withCost = await ok<OrderDetail>(await call(`/orders/${o.id}/trips/${t.id}/charges`, 'POST', { kind: 'cost', label: 'Yard handling', amountMinor: 7_500, currency: 'CAD' }), 201)
    expect(withCost.money).toMatchObject({ priceCadMinor: 300_000, extraMoneyCadMinor: 15_000, revenueCadMinor: 315_000 })
    expect(withCost.trips[0]!.chargesCadMinor).toBe(7_500)
    expect(await dispatchRow(t.id)).toMatchObject({ cad: 315_000 }) // the trip sheet earns the detention too
    const charge = withCost.trips[0]!.charges.find((c) => c.kind === 'money')!
    await ok(await call(`/orders/${o.id}/charges/${charge.id}`, 'DELETE'))
    expect(await dispatchRow(t.id)).toMatchObject({ cad: 300_000 })
  })

  it('won’t remove a trip on an approved trip sheet; removes one that has no sheet', async () => {
    const s = await setup()
    const o = await ok<OrderDetail>(await call('/orders', 'POST', orderInput(s)), 201)
    const two = await ok<OrderDetail>(await call(`/orders/${o.id}/trips`, 'POST', trip(s.mtl, s.wpg)), 201)
    const d = two.trips[0]!.dispatch
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO trips (id, start_date, end_date, start_at, end_at, review_status) VALUES ('e1', '2026-10-20', '2026-10-22', '2026-10-20T13:00:00Z', '2026-10-22T23:00:00Z', 'approved')`),
      env.DB.prepare(`INSERT INTO trip_dispatches (trip_id, dispatch_id, linked_by) VALUES ('e1', ?, 'confirmed')`).bind(d.id),
    ])
    const refused = await call(`/orders/${o.id}/trips/${d.id}`, 'DELETE')
    expect(refused.status).toBe(422)
    expect((await json<{ error: string }>(refused)).error).toMatch(/approved trip sheet/)
    const status = await ok<OrderDetail>(await call(`/orders/${o.id}`))
    expect(status.status).toBe('final')
    await env.DB.batch([env.DB.prepare(`DELETE FROM trip_dispatches`), env.DB.prepare(`DELETE FROM trips`)])
    await ok(await call(`/orders/${o.id}/trips/${d.id}`, 'DELETE'))
    expect(await env.DB.prepare(`SELECT COUNT(*) AS n FROM dispatches`).first<{ n: number }>()).toEqual({ n: 0 })
  })

  it('lists and searches orders by number, customer and trip number', async () => {
    const s = await setup()
    const o = await ok<OrderDetail>(await call('/orders', 'POST', orderInput(s)), 201)
    const t = (await ok<OrderDetail>(await call(`/orders/${o.id}/trips`, 'POST', trip(s.mtl, s.wpg)), 201)).trips[0]!.dispatch
    expect((await ok<Order[]>(await call('/orders?q=89129'))).map((x) => x.id)).toEqual([o.id])
    expect((await ok<Order[]>(await call('/orders?q=northline'))).map((x) => x.id)).toEqual([o.id])
    expect((await ok<Order[]>(await call(`/orders?q=trip%20${t.number}`))).map((x) => x.id)).toEqual([o.id])
    expect(await ok<Order[]>(await call('/orders?q=zzz'))).toEqual([])
  })

  it('re-converts a provisional USD customer line and writes the trips again', async () => {
    const s = await setup()
    const o = await ok<OrderDetail>(await call('/orders', 'POST', orderInput(s, { pickupOn: '2026-10-21', customers: [{ customerId: s.northline.id, rateType: 'flat', unitPriceMinor: 100_000, currency: 'USD' }] })), 201)
    expect(o.customers[0]!.rate).toMatchObject({ amountCadMinor: 138_500, fxProvisional: true })
    const t = (await ok<OrderDetail>(await call(`/orders/${o.id}/trips`, 'POST', trip(s.mtl, s.wpg, { pickupOn: '2026-10-21' })), 201)).trips[0]!.dispatch
    await env.DB.prepare(`INSERT INTO fx_rates (pair, rate_date, rate_micro) VALUES ('USDCAD', '2026-10-21', 1400000)`).run()
    expect(await refreshProvisionalDispatches(env.DB)).toBe(1)
    expect(await dispatchRow(t.id)).toMatchObject({ cur: 'USD', orig: 100_000, cad: 140_000 })
    const after = await ok<OrderDetail>(await call(`/orders/${o.id}`))
    expect(after.edits.some((e) => e.field === 'rate' && e.editedBy === 'Bank of Canada rate')).toBe(true)
  })
})

describe('old dispatch form and existing dispatches', () => {
  it('a dispatch saved on the old form gets its own order (no number yet) and keeps its price exactly', async () => {
    const s = await setup()
    const d = await ok<Dispatch>(await call('/dispatches', 'POST', { customerId: s.northline.id, originId: s.mtl.id, destinationId: s.wpg.id, portId: null, rateType: 'flat', unitPriceMinor: 100_000, currency: 'USD', driverId: 'd1', unitId: 'u1', pickupOn: '2026-10-20', deliveryOn: null }), 201)
    const detail = await ok<DispatchDetail>(await call(`/dispatches/${d.id}`))
    expect(detail.orders).toEqual([{ id: `ord-${d.id}`, number: null }])
    const o = await ok<OrderDetail>(await call(`/orders/ord-${d.id}`))
    expect(o.customers[0]!.rate).toEqual(d.rate)
    expect(o.trips[0]!.shareCadMinor).toBe(d.rate.amountCadMinor)
    // Editing the price on the old form moves the order with it.
    await ok(await call(`/dispatches/${d.id}`, 'PUT', { customerId: s.northline.id, originId: s.mtl.id, destinationId: s.wpg.id, portId: null, rateType: 'flat', unitPriceMinor: 120_000, currency: 'USD', driverId: 'd1', unitId: 'u1', pickupOn: '2026-10-20', deliveryOn: null }))
    const moved = await ok<OrderDetail>(await call(`/orders/ord-${d.id}`))
    expect(moved.customers[0]!.rate.amountOriginalMinor).toBe(120_000)
    expect(await dispatchRow(d.id)).toMatchObject({ cur: 'USD', orig: 120_000, cad: 166_200 })
  })

  it('the migration’s backfill turns an existing dispatch into an order without changing its money', async () => {
    const s = await setup()
    await env.DB.prepare(
      `INSERT INTO dispatches (id, seq, customer_id, origin_id, destination_id, planned_km, rate_type, unit_price_minor, quantity, amount_original_minor, currency_original,
         amount_cad_minor, fx_rate_micro, fx_rate_date, fx_provisional, pickup_on, created_by, updated_by)
       VALUES ('old1', 77, ?, ?, ?, 2300, 'per_mile', 285, 1429, 407265, 'USD', 564062, 1385000, '2026-10-20', 0, '2026-10-20', 't', 't')`,
    )
      .bind(s.northline.id, s.mtl.id, s.wpg.id)
      .run()
    const before = await env.DB.prepare(`SELECT * FROM dispatches WHERE id = 'old1'`).first()
    // The backfill statements exactly as the migration runs them.
    const migration = env.TEST_MIGRATIONS.find((m) => m.name.startsWith('0020'))!
    const backfill = migration.queries.filter((q) => /INSERT INTO (orders|order_customers|order_trips)\b[\s\S]*FROM dispatches/.test(q))
    expect(backfill).toHaveLength(3)
    await env.DB.batch(backfill.map((q) => env.DB.prepare(q)))
    const o = await ok<OrderDetail>(await call('/orders/ord-old1'))
    expect(o).toMatchObject({ number: null, tripCount: 1, customers: [{ pricing: { type: 'per_mile', unitPriceMinor: 285, quantity: 1429 } }] })
    expect(o.money.priceCadMinor).toBe(564_062)
    // Writing the shares again leaves the trip exactly as it was.
    await ok(await call('/orders/ord-old1', 'PATCH', { number: 'HK-1', originId: s.mtl.id, destinationId: s.wpg.id, portId: null, pickupOn: '2026-10-20', deliveryOn: null, customers: [{ id: 'oc-old1', customerId: s.northline.id, rateType: 'per_mile', unitPriceMinor: 285, currency: 'USD' }] }))
    const after = await env.DB.prepare(`SELECT * FROM dispatches WHERE id = 'old1'`).first<Record<string, unknown>>()
    for (const k of ['amount_original_minor', 'currency_original', 'amount_cad_minor', 'fx_rate_micro', 'fx_rate_date', 'rate_type', 'unit_price_minor']) expect(after![k]).toEqual((before as Record<string, unknown>)[k])
  })
})

describe('switch, driver type and attention list', () => {
  it('turns the order screens on, and only then lists orders missing a number', async () => {
    const s = await setup()
    await ok(await call('/dispatches', 'POST', { customerId: s.prairie.id, originId: s.mtl.id, destinationId: s.wpg.id, portId: null, rateType: 'flat', unitPriceMinor: 100_000, currency: 'CAD', driverId: 'd1', unitId: 'u1', pickupOn: '2026-10-20', deliveryOn: null }), 201)
    const attention = async () => (await ok<{ id: string }[]>(await call('/attention?from=2026-10-01&to=2026-10-31'))).map((i) => i.id)
    expect(await ok(await call('/settings/orders'))).toEqual({ enabled: false })
    expect(await attention()).not.toContain('order_no_number')
    expect(await ok(await call('/settings/orders', 'PUT', { enabled: true }))).toEqual({ enabled: true })
    expect(await attention()).toContain('order_no_number')
    expect(await ok<Order[]>(await call('/orders?missing=number'))).toHaveLength(1)
  })

  it('sets a driver as employee or owner-operator', async () => {
    const d = await ok<{ employment: string | null }>(await call('/drivers/d1', 'PATCH', { field: 'employment', value: 'owner_operator' }))
    expect(d.employment).toBe('owner_operator')
    expect((await call('/drivers/d1', 'PATCH', { field: 'employment', value: 'boss' })).status).toBe(422)
  })
})


describe('stops and shared trips', () => {
  const OTT = { address: '1 Ottawa St, Ottawa, ON', city: 'Ottawa', region: 'ON', country: 'CA', lat: 45.42, lon: -75.7, placeId: 'g-ott', precision: 'address' }
  const TBY = { address: '1 Thunder Rd, Thunder Bay, ON', city: 'Thunder Bay', region: 'ON', country: 'CA', lat: 48.38, lon: -89.25, placeId: 'g-tby', precision: 'address' }
  const REG = { address: '1 Regina Ave, Regina, SK', city: 'Regina', region: 'SK', country: 'CA', lat: 50.45, lon: -104.61, placeId: 'g-reg', precision: 'address' }
  async function more() {
    const s = await setup()
    const ott = await ok<Location>(await call('/locations', 'POST', OTT), 201)
    const tby = await ok<Location>(await call('/locations', 'POST', TBY), 201)
    const reg = await ok<Location>(await call('/locations', 'POST', REG), 201)
    return { ...s, ott, tby, reg }
  }
  const one = (s: S, price = 300_000) => [{ customerId: s.prairie.id, rateType: 'flat', unitPriceMinor: price, currency: 'CAD' }]
  const km = async (id: string) => (await env.DB.prepare(`SELECT planned_km AS km, driver_pay_minor AS pay FROM dispatches WHERE id = ?`).bind(id).first<{ km: number; pay: number | null }>())!

  it('an order with stops: its trip drives through them; changing the stops re-routes the trip and is logged', async () => {
    const s = await more()
    const o = await ok<OrderDetail>(await call('/orders', 'POST', orderInput(s, { destinationId: s.wpg.id, customers: one(s), stops: [{ kind: 'drop', locationId: s.tby.id, stopOn: '2026-10-21' }] })), 201)
    expect(o.stops.map((x) => [x.kind, x.location.city, x.stopOn])).toEqual([['drop', 'Thunder Bay', '2026-10-21']])
    const withTrip = await ok<OrderDetail>(await call(`/orders/${o.id}/trips`, 'POST', trip(s.mtl, s.wpg, { driverPayType: 'per_mile', driverPayMinor: 60 })), 201)
    const t = withTrip.trips[0]!
    expect(t.stops.map((x) => x.location.city)).toEqual(['Montreal', 'Thunder Bay', 'Winnipeg'])
    expect(t.stops[1]!.events).toEqual([{ kind: 'drop', orderId: o.id, orderNumber: '89129' }])
    const through = await km(t.dispatch.id)
    // Take the stop off: the trip goes straight and gets shorter; per-mile pay follows; the history says what changed.
    const edited = await ok<OrderDetail>(await call(`/orders/${o.id}`, 'PATCH', orderInput(s, { destinationId: s.wpg.id, customers: [{ id: o.customers[0]!.id, ...one(s)[0] }], stops: [] })))
    const straight = await km(t.dispatch.id)
    expect(straight.km).toBeLessThan(through.km)
    expect(straight.pay).toBeLessThan(through.pay!)
    expect(edited.trips[0]!.stops).toEqual([])
    expect(edited.edits.find((e) => e.field === 'stops')).toMatchObject({ oldValue: 'Montreal → drop Thunder Bay (2026-10-21) → Winnipeg', newValue: 'Montreal → Winnipeg' })
  })

  it('a per-mile price follows the miles when the stops change', async () => {
    const s = await more()
    const perMile = [{ customerId: s.prairie.id, rateType: 'per_mile', unitPriceMinor: 285, currency: 'CAD' }]
    const o = await ok<OrderDetail>(await call('/orders', 'POST', orderInput(s, { destinationId: s.wpg.id, customers: perMile })), 201)
    const through = await ok<OrderDetail>(await call(`/orders/${o.id}`, 'PATCH', orderInput(s, { destinationId: s.wpg.id, customers: [{ id: o.customers[0]!.id, ...perMile[0] }], stops: [{ kind: 'drop', locationId: s.ott.id, stopOn: null }] })))
    expect(through.customers[0]!.pricing.quantity).toBeGreaterThan(o.customers[0]!.pricing.quantity)
    expect(through.customers[0]!.rate.amountOriginalMinor).toBe(285 * through.customers[0]!.pricing.quantity)
  })

  it('refuses the same place twice in a row and stop dates outside the order', async () => {
    const s = await more()
    const twice = await call('/orders', 'POST', orderInput(s, { customers: one(s), stops: [{ kind: 'pick', locationId: s.mtl.id, stopOn: null }] }))
    expect((await json<{ error: string }>(twice)).error).toMatch(/twice in a row/)
    const late = await call('/orders', 'POST', orderInput(s, { customers: one(s), stops: [{ kind: 'drop', locationId: s.wpg.id, stopOn: '2026-11-30' }] }))
    expect((await json<{ error: string }>(late)).error).toMatch(/outside pickup/)
  })

  it('offers trips already going, puts the order on one with its pick-up on the way, and takes it off again', async () => {
    const s = await more()
    const a = await ok<OrderDetail>(await call('/orders', 'POST', orderInput(s, { number: '6330', destinationId: s.wpg.id, customers: one(s) })), 201)
    const b = await ok<OrderDetail>(await call('/orders', 'POST', orderInput(s, { number: '6318', originId: s.ott.id, destinationId: s.reg.id, customers: one(s, 890_000) })), 201)
    const t = (await ok<OrderDetail>(await call(`/orders/${a.id}/trips`, 'POST', trip(s.mtl, s.wpg)), 201)).trips[0]!.dispatch
    const before = await km(t.id)
    const list = await ok<TripCandidate[]>(await call(`/orders/${b.id}/trip-candidates`))
    expect(list[0]).toMatchObject({ dispatch: { id: t.id }, orders: [{ id: a.id, number: '6330' }], why: 'Passes Ottawa, same dates', good: true, locked: false })
    expect(list[0]!.stopsAfter.map((x) => x.location.city)).toEqual(['Montreal', 'Ottawa', 'Winnipeg'])
    expect(list[0]!.leftOff.map((x) => x.location.city)).toEqual(['Regina'])
    expect(list[0]!.kmAfter!).toBeGreaterThan(before.km)

    const linked = await ok<OrderDetail>(await call(`/orders/${b.id}/trips/link`, 'POST', { tripNumber: t.number }))
    expect(linked.shared).toBe(true)
    expect(linked.trips[0]!.stops.map((x) => [x.location.city, x.events.map((e) => `${e.kind} ${e.orderNumber}`).join(', ')])).toEqual([
      ['Montreal', 'pick 6330'],
      ['Ottawa', 'pick 6318'],
      ['Winnipeg', 'drop 6330'],
    ])
    expect((await km(t.id)).km).toBeGreaterThan(before.km)
    // Its rates on Montreal → Winnipeg no longer count as a plain lane.
    const lane = await ok<{ lane: LaneSummary | null }>(await call(`/dispatches/lane?origin=${s.mtl.id}&destination=${s.wpg.id}`))
    expect(lane.lane).toBeNull()

    await ok(await call(`/orders/${b.id}/trips/${t.id}`, 'DELETE'))
    expect((await km(t.id)).km).toBe(before.km)
    const back = await ok<OrderDetail>(await call(`/orders/${a.id}`))
    expect(back.trips[0]!.stops).toEqual([])
    expect(back.shared).toBe(false)
  })

  it('won’t re-share an order’s price over a trip on an approved trip sheet', async () => {
    const s = await more()
    const a = await ok<OrderDetail>(await call('/orders', 'POST', orderInput(s, { customers: one(s) })), 201)
    const t1 = (await ok<OrderDetail>(await call(`/orders/${a.id}/trips`, 'POST', trip(s.mtl, s.wpg)), 201)).trips[0]!.dispatch
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO trips (id, start_date, end_date, start_at, end_at, review_status) VALUES ('e1', '2026-10-20', '2026-10-22', '2026-10-20T13:00:00Z', '2026-10-22T23:00:00Z', 'approved')`),
      env.DB.prepare(`INSERT INTO trip_dispatches (trip_id, dispatch_id, linked_by) VALUES ('e1', ?, 'confirmed')`).bind(t1.id),
    ])
    const refused = await call(`/orders/${a.id}/trips`, 'POST', trip(s.wpg, s.edm))
    expect(refused.status).toBe(422)
    expect((await json<{ error: string }>(refused)).error).toMatch(/approved trip sheet/)
    // A typed share would still take from the approved trip's.
    expect((await call(`/orders/${a.id}/trips`, 'POST', trip(s.wpg, s.edm, { sharePercent: 20 }))).status).toBe(422)
    // Another order's trip can't take this order on either: the order's price would be re-shared.
    const b = await ok<OrderDetail>(await call('/orders', 'POST', orderInput(s, { number: '89130', originId: s.wpg.id, customers: one(s) })), 201)
    const t3 = (await ok<OrderDetail>(await call(`/orders/${b.id}/trips`, 'POST', trip(s.wpg, s.edm)), 201)).trips[0]!.dispatch
    const link = await call(`/orders/${a.id}/trips/link`, 'POST', { tripNumber: t3.number })
    expect(link.status).toBe(422)
    expect(await dispatchRow(t1.id)).toMatchObject({ cad: 300_000 })
  })
})
