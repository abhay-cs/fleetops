import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Customer, DeadMiles, Dispatch, DispatchDetail, Location, OrderDetail } from '../../shared/types'
import { syncRecentDeadMiles } from '../../worker/dispatch/deadMiles'
import worker from '../../worker/index'

const testEnv = { ...env, ENVIRONMENT: 'development', DEV_USER_EMAIL: 'dispatch@example.com', ORS_API_KEY: '', GOOGLE_PLACES_KEY: '' } as unknown as Env
async function call(path: string, method = 'GET', body?: unknown) {
  const ctx = createExecutionContext()
  const res = await worker.fetch(new Request(`https://fleet.test/api${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }) as Request<unknown, IncomingRequestCfProperties>, testEnv, ctx)
  await waitOnExecutionContext(ctx)
  return res
}
const ok = async <T>(res: Response, status = 200) => {
  if (res.status !== status) throw new Error(`${res.status}: ${await res.text()}`)
  return (await res.json()) as T
}

const place = (address: string, city: string, region: string, lat: number, lon: number) => ({ address: `${address}, ${city}, ${region}`, city, region, country: 'CA', lat, lon, placeId: `g-${address}`, precision: 'address' })
const PLACES = {
  wpg: place('1000 Logan Ave', 'Winnipeg', 'MB', 49.91, -97.2),
  reg: place('500 Winnipeg St', 'Regina', 'SK', 50.46, -104.6),
  reg2: place('2100 Broad St', 'Regina', 'SK', 50.44, -104.61),
  sask: place('3300 Idylwyld Dr', 'Saskatoon', 'SK', 52.17, -106.67),
  cgy: place('700 9 Ave SE', 'Calgary', 'AB', 51.04, -114.05),
}

beforeEach(async () => {
  await env.DB.batch(
    ['dispatch_dead_miles', 'order_stops', 'dispatch_stops', 'order_edits', 'dispatch_charges', 'order_trips', 'order_customers', 'orders', 'trip_dispatches', 'trip_numbers', 'trips', 'dispatch_edits', 'dispatches', 'route_cache', 'locations', 'customers', 'drivers', 'units', 'app_settings']
      .map((t) => env.DB.prepare(`DELETE FROM ${t}`))
      .concat([
        env.DB.prepare(`INSERT INTO units (id, unit_number, kind, status) VALUES ('u1', '2021', 'truck', 'active'), ('u2', '2023', 'truck', 'active')`),
        env.DB.prepare(`INSERT INTO drivers (id, name, status, pay_per_mile_minor) VALUES ('d1', 'A. Singh', 'active', 60)`),
      ]),
  )
})

async function setup() {
  const customer = await ok<Customer>(await call('/customers', 'POST', { name: 'Prairie Foods' }), 201)
  const at = {} as Record<keyof typeof PLACES, Location>
  for (const [k, p] of Object.entries(PLACES)) at[k as keyof typeof PLACES] = await ok<Location>(await call('/locations', 'POST', p), 201)
  const input = (from: Location, to: Location, pickupOn: string, deliveryOn: string | null = null, over: Record<string, unknown> = {}) => ({ customerId: customer.id, originId: from.id, destinationId: to.id, portId: null, rateType: 'flat', unitPriceMinor: 200_000, currency: 'CAD', driverId: 'd1', unitId: 'u1', pickupOn, deliveryOn, ...over })
  const add = async (...a: Parameters<typeof input>) => ok<Dispatch>(await call('/dispatches', 'POST', input(...a)), 201)
  const get = async (id: string) => ok<DispatchDetail>(await call(`/dispatches/${id}`))
  return { customer, at, input, add, get }
}
const approve = (dispatchId: string) =>
  env.DB.batch([
    env.DB.prepare(`INSERT INTO trips (id, unit_id, raw_unit_text, start_date, end_date, start_at, end_at, personal_km, review_status) VALUES ('t1', 'u1', '2021', '2026-12-13', '2026-12-16', '2026-12-13T12:00:00Z', '2026-12-16T12:00:00Z', 0, 'approved')`),
    env.DB.prepare(`INSERT INTO trip_dispatches (trip_id, dispatch_id, linked_by) VALUES ('t1', ?, 'confirmed')`).bind(dispatchId),
  ])

describe('dead miles', () => {
  it('Winnipeg → Regina, then a load from Saskatoon: the drive between is added; the price and own driver pay stay', async () => {
    const { at, add, get } = await setup()
    const a = await add(at.wpg, at.reg, '2026-12-13', '2026-12-14')
    const b = await add(at.sask, at.cgy, '2026-12-15')
    const d = await get(b.id)
    expect(d.deadMiles).toMatchObject({ source: 'auto', from: { id: at.reg.id, address: PLACES.reg.address }, to: { id: at.sask.id }, prev: { id: a.id, number: a.number, endedOn: '2026-12-14' }, estimated: true })
    expect(d.deadMiles!.miles).toBeGreaterThan(130)
    expect(d.deadMiles!.driverPayCadMinor).toBe(d.deadMiles!.miles * 60)
    expect((await get(a.id)).deadMiles).toBeNull()
    expect(d.plannedKm).toBe(b.plannedKm)
    expect(d.rate.amountCadMinor).toBe(200_000)
    expect(d.driverPay).toBeNull()
  })

  it('two addresses in the same city are different places, but a hop under 10 miles is not listed', async () => {
    const { at, add, get } = await setup()
    await add(at.wpg, at.reg, '2026-12-13', '2026-12-14')
    expect((await get((await add(at.reg2, at.cgy, '2026-12-15')).id)).deadMiles).toBeNull()
  })

  it('follows edits: a moved drop, a trip put in between, a truck change and a removed trip', async () => {
    const { at, add, get, input } = await setup()
    const a = await add(at.wpg, at.reg, '2026-12-13', '2026-12-14')
    const c = await add(at.sask, at.cgy, '2026-12-18')
    await ok(await call(`/dispatches/${a.id}`, 'PUT', input(at.wpg, at.cgy, '2026-12-13', '2026-12-14')))
    expect((await get(c.id)).deadMiles).toMatchObject({ from: { id: at.cgy.id } })
    // A trip in between: the later one now follows it.
    const b = await add(at.reg, at.wpg, '2026-12-15', '2026-12-16')
    expect((await get(b.id)).deadMiles).toMatchObject({ from: { id: at.cgy.id }, prev: { id: a.id } })
    expect((await get(c.id)).deadMiles).toMatchObject({ from: { id: at.wpg.id }, prev: { id: b.id } })
    // It moves to another truck: the later trip follows the first one again.
    await ok(await call(`/dispatches/${b.id}`, 'PUT', input(at.reg, at.wpg, '2026-12-15', '2026-12-16', { unitId: 'u2' })))
    expect((await get(b.id)).deadMiles).toBeNull()
    expect((await get(c.id)).deadMiles).toMatchObject({ prev: { id: a.id } })
    // The first trip is removed: nothing before the later one.
    await ok(await call(`/orders/ord-${a.id}/trips/${a.id}`, 'DELETE'))
    expect((await get(c.id)).deadMiles).toBeNull()
  })

  it('a correction stays through edits, is logged, and goes when the truck changes or it is set back', async () => {
    const { at, add, get, input } = await setup()
    await add(at.wpg, at.reg, '2026-12-13', '2026-12-14')
    const b = await add(at.sask, at.cgy, '2026-12-15')
    const typed = await ok<DispatchDetail>(await call(`/dispatches/${b.id}/dead-miles`, 'PUT', { source: 'typed', fromId: at.wpg.id }))
    expect(typed.deadMiles).toMatchObject({ source: 'typed', from: { id: at.wpg.id }, prev: null })
    expect(typed.edits.find((e) => e.field === 'deadMiles')?.newValue).toContain('1000 Logan Ave, Winnipeg')
    await ok(await call(`/dispatches/${b.id}`, 'PUT', input(at.sask, at.cgy, '2026-12-16')))
    expect((await get(b.id)).deadMiles).toMatchObject({ source: 'typed', from: { id: at.wpg.id } })
    // The pickup moves: same starting place, measured to the new pickup.
    await ok(await call(`/dispatches/${b.id}`, 'PUT', input(at.reg, at.cgy, '2026-12-16')))
    expect((await get(b.id)).deadMiles).toMatchObject({ source: 'typed', from: { id: at.wpg.id }, to: { id: at.reg.id } })
    await ok(await call(`/dispatches/${b.id}`, 'PUT', input(at.sask, at.cgy, '2026-12-16')))

    expect((await ok<DispatchDetail>(await call(`/dispatches/${b.id}/dead-miles`, 'PUT', { source: 'none' }))).deadMiles).toMatchObject({ source: 'none', miles: 0 })
    await syncRecentDeadMiles(testEnv, '2026-12-20')
    expect((await get(b.id)).deadMiles).toMatchObject({ source: 'none' })
    expect((await ok<DispatchDetail>(await call(`/dispatches/${b.id}/dead-miles`, 'PUT', { source: 'auto' }))).deadMiles).toMatchObject({ source: 'auto', from: { id: at.reg.id } })

    await ok(await call(`/dispatches/${b.id}/dead-miles`, 'PUT', { source: 'none' }))
    await ok(await call(`/dispatches/${b.id}`, 'PUT', input(at.sask, at.cgy, '2026-12-16', null, { unitId: 'u2' })))
    expect((await get(b.id)).deadMiles).toBeNull()
    expect((await call(`/dispatches/${b.id}/dead-miles`, 'PUT', { source: 'typed', fromId: 'nope' })).status).toBe(422)
    expect((await call(`/dispatches/${b.id}/dead-miles`, 'PUT', { source: 'typed', fromId: at.sask.id })).status).toBe(422)
  })

  it('never changes a trip on an approved trip sheet', async () => {
    const { at, add, get, input } = await setup()
    const a = await add(at.wpg, at.reg, '2026-12-13', '2026-12-14')
    const b = await add(at.sask, at.cgy, '2026-12-15')
    await approve(b.id)
    await ok(await call(`/dispatches/${a.id}`, 'PUT', input(at.wpg, at.cgy, '2026-12-13', '2026-12-14')))
    expect((await get(b.id)).deadMiles).toMatchObject({ from: { id: at.reg.id } })
    expect((await call(`/dispatches/${b.id}/dead-miles`, 'PUT', { source: 'none' })).status).toBe(422)
  })

  it('its cost comes off the order margin; the preview matches what is saved; the nightly run fills gaps', async () => {
    const { at, add, get, customer } = await setup()
    await add(at.wpg, at.reg, '2026-12-13', '2026-12-14')
    const q = `unit=u1&origin=${at.sask.id}&destination=${at.cgy.id}&pickup=2026-12-15&driver=d1`
    const before = await ok<{ deadMiles: DeadMiles }>(await call(`/dead-miles/preview?${q}`))
    const order = await ok<OrderDetail>(await call('/orders', 'POST', { number: '89129', originId: at.sask.id, destinationId: at.cgy.id, portId: null, pickupOn: '2026-12-15', deliveryOn: null, customers: [{ customerId: customer.id, rateType: 'flat', unitPriceMinor: 200_000, currency: 'CAD' }] }), 201)
    const o = await ok<OrderDetail>(await call(`/orders/${order.id}/trips`, 'POST', { originId: at.sask.id, destinationId: at.cgy.id, driverId: 'd1', unitId: 'u1', pickupOn: '2026-12-15', deliveryOn: null }), 201)
    const saved = o.trips[0]!
    expect(saved.dispatch.deadMiles).toEqual(before.deadMiles)
    const cost = saved.dispatch.deadMiles!.miles * 60 // no recent fuel price in this test: driver pay only
    expect(saved).toMatchObject({ deadMilesCadMinor: cost, deadMilesSource: 'estimate', driverPayCadMinor: null, costCadMinor: cost, marginCadMinor: 200_000 - cost })
    expect(o.money).toMatchObject({ priceCadMinor: 200_000, costCadMinor: cost, marginCadMinor: 200_000 - cost })
    const typed = await ok<{ deadMiles: DeadMiles }>(await call(`/dead-miles/preview?${q}&trip=${saved.dispatch.id}&from=${at.wpg.id}`))
    expect(typed.deadMiles).toMatchObject({ source: 'typed', from: { id: at.wpg.id } })
    expect(await ok(await call('/dead-miles/preview?unit=u1'))).toEqual({ deadMiles: null })

    // "No dead miles" takes the cost off again.
    await ok(await call(`/dispatches/${saved.dispatch.id}/dead-miles`, 'PUT', { source: 'none' }))
    expect((await ok<OrderDetail>(await call(`/orders/${order.id}`))).money.marginCadMinor).toBe(200_000)

    await env.DB.prepare(`DELETE FROM dispatch_dead_miles`).run()
    expect(await syncRecentDeadMiles(testEnv, '2026-12-20')).toBe(1)
    expect((await get(saved.dispatch.id)).deadMiles).toMatchObject({ source: 'auto', from: { id: at.reg.id } })
  })

  it('once the trip sheet is in, the odometer’s empty miles set the cost, up to the planned run', async () => {
    const { at, add, get } = await setup()
    const a = await add(at.wpg, at.reg, '2026-12-13', '2026-12-14')
    const b = await add(at.sask, at.cgy, '2026-12-15')
    const planned = (await get(b.id)).deadMiles!
    const order = () => call(`/orders/ord-${b.id}`).then((r) => ok<OrderDetail>(r))
    const sheet = async (km: number) => {
      await env.DB.batch([env.DB.prepare(`DELETE FROM trip_dispatches`), env.DB.prepare(`DELETE FROM trip_drivers`), env.DB.prepare(`DELETE FROM trips`)])
      await env.DB.batch([
        env.DB.prepare(`INSERT INTO trips (id, unit_id, raw_unit_text, start_date, end_date, start_at, end_at, personal_km, odometer_start_km, odometer_end_km, review_status) VALUES ('t1', 'u1', '2021', '2026-12-13', '2026-12-16', '2026-12-13T12:00:00Z', '2026-12-16T12:00:00Z', 0, 1000, ?, 'needs_review')`).bind(1000 + km),
        env.DB.prepare(`INSERT INTO trip_drivers (trip_id, position, driver_id) VALUES ('t1', 0, 'd1')`),
        ...[a, b].map((d) => env.DB.prepare(`INSERT INTO trip_dispatches (trip_id, dispatch_id, linked_by) VALUES ('t1', ?, 'confirmed')`).bind(d.id)),
      ])
    }
    const loaded = a.plannedKm! + b.plannedKm!
    await sheet(loaded + planned.km! + 60)
    expect((await order()).trips[0]).toMatchObject({ deadMilesSource: 'card', deadMilesCadMinor: planned.miles * 60 })
    expect((await get(b.id)).actual).toMatchObject({ deadMilesCadMinor: planned.miles * 60, marginCadMinor: 200_000 - planned.miles * 60 })
    // Fewer empty miles than planned: only those count.
    await sheet(loaded + 200)
    const fewer = (await order()).trips[0]!
    expect(fewer.deadMilesSource).toBe('card')
    expect(fewer.deadMilesCadMinor).toBeLessThan(planned.miles * 60)
    // None on this envelope (driven on the one before): the estimate stays.
    await sheet(loaded)
    expect((await order()).trips[0]).toMatchObject({ deadMilesSource: 'estimate', deadMilesCadMinor: planned.miles * 60 })
  })
})
