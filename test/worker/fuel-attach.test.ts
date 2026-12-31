import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeEach, describe, expect, it } from 'vitest'
import type { TripRow } from '../../shared/tripModel'
import type { FuelPurchase, Trip } from '../../shared/types'
import { attachFuelToTrip } from '../../worker/fuelPurchases/attach'
import worker from '../../worker/index'
import { newTripId, tripSaveStmts } from '../../worker/trips/repo'
import { file, row } from './fuel-fixtures'

async function call(path: string, method = 'GET', body?: unknown, form?: FormData) {
  const ctx = createExecutionContext()
  const res = await worker.fetch(
    new Request(`https://fleet.test/api${path}`, form ? { method, body: form } : { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }) as Request<unknown, IncomingRequestCfProperties>,
    { ...env, ENVIRONMENT: 'development', DEV_USER_EMAIL: 'ops@example.com' },
    ctx,
  )
  await waitOnExecutionContext(ctx)
  return res
}
const json = async <T>(res: Response) => (await res.json()) as T

async function upload(rows: ReturnType<typeof row>[], name = 'week.xlsx') {
  const form = new FormData()
  form.append('files', new File([file(rows) as unknown as ArrayBuffer], name))
  expect((await call('/fuel/uploads', 'POST', undefined, form)).status).toBe(200)
}
const purchases = async () => json<FuelPurchase[]>(await call('/fuel/purchases'))
const tripView = async (id: string) => json<Trip>(await call(`/trips/${id}`))

const trip = (over: Partial<TripRow> = {}): TripRow => {
  const id = newTripId()
  return {
    id,
    tripNumbers: ['7123'],
    unitId: 'fa-u1',
    rawUnitText: '7102',
    drivers: [],
    startDate: '2026-10-05',
    endDate: '2026-10-09',
    startAt: '2026-10-05T13:00:00.000Z',
    endAt: '2026-10-09T23:00:00.000Z',
    odometerStartKm: 100_000,
    odometerEndKm: 101_200,
    personalKm: 0,
    rateMinorPerMile: 285,
    dispatchIds: [],
    fuel: [
      { id: `fl-${id}-1`, kind: 'diesel', date: '2026-10-08', at: '2026-10-08T17:00:00.000Z', station: 'x', city: 'Thunder Bay', region: 'ON', qty: 200, qtyUnit: 'L', lat: 0, lon: 0 },
      { id: `fl-${id}-2`, kind: 'reefer', date: '2026-10-07', at: '2026-10-07T17:00:00.000Z', station: 'x', city: 'Winnipeg', region: 'MB', qty: 40, qtyUnit: 'L', lat: 0, lon: 0 },
    ],
    stops: [{ id: `st-${id}`, date: '2026-10-05', city: 'Winnipeg', region: 'MB', customer: 'X', trailerId: 'fa-r1', rawTrailerText: 'R5007', marks: [] }],
    expenses: [],
    layovers: [],
    samsaraKm: null,
    reviewStatus: 'needs_review',
    documentId: null,
    ...over,
  }
}

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM trip_expense_units`),
    env.DB.prepare(`DELETE FROM trip_expenses`),
    env.DB.prepare(`DELETE FROM trip_numbers`),
    env.DB.prepare(`DELETE FROM trip_drivers`),
    env.DB.prepare(`DELETE FROM trip_fuel_lines`),
    env.DB.prepare(`DELETE FROM trip_stops`),
    env.DB.prepare(`DELETE FROM trip_layovers`),
    env.DB.prepare(`DELETE FROM trip_dispatches`),
    env.DB.prepare(`DELETE FROM fuel_purchases`),
    env.DB.prepare(`DELETE FROM fuel_cards`),
    env.DB.prepare(`DELETE FROM fuel_uploads`),
    env.DB.prepare(`DELETE FROM trips`),
    env.DB.prepare(`DELETE FROM import_rows WHERE target_table = 'fuel_purchases'`),
    env.DB.prepare(`DELETE FROM data_flags WHERE record_table IN ('fuel_purchases', 'fuel_uploads', 'trips')`),
    env.DB.prepare(`DELETE FROM units WHERE id IN ('fa-u1', 'fa-r1')`),
    env.DB.prepare(`DELETE FROM fx_rates`),
    env.DB.prepare(`INSERT INTO units (id, unit_number, kind, status) VALUES ('fa-u1', '7102', 'truck', 'active'), ('fa-r1', 'R5007', 'trailer', 'active')`),
  ])
})

describe('fuel purchases meet trips', () => {
  it('a trip sheet read AFTER the file picks up its truck’s purchases (and the reefer card’s)', async () => {
    await call('/fuel/cards/0003', 'PUT', { unitId: 'fa-u1' })
    await call('/fuel/cards/0099', 'PUT', { unitId: 'fa-r1' })
    await upload([
      row('0003', '2026/10/08', '13:09', '1 Main St', 'THUNDER BAY', 'ON', 'DIESEL', 201, 480, 55), // on the paper
      row('0003', '2026/10/09', '09:00', '2 Hwy 11', 'NORTH BAY', 'ON', 'DIESEL', 300, 700, 80), // not on the paper
      row('0003', '2026/10/20', '09:00', '3 Hwy 17', 'NIPIGON', 'ON', 'DIESEL', 100, 230, 26), // after the trip
      row('0099', '2026/10/07', '10:00', '4 Marion St', 'WINNIPEG', 'MB', 'DIESEL', 41, 70, 3), // reefer card, on the paper
      row('0003', '2026/10/08', '13:30', '1 Main St', 'THUNDER BAY', 'ON', 'REGULAR GASOLINE', 30, 60, 7), // gasoline never goes on a trip
    ])
    expect((await purchases()).every((p) => p.tripId === null && p.check === 'no_trip')).toBe(true) // saved, waiting for a trip

    const t = trip()
    await env.DB.batch(tripSaveStmts(env.DB, t))
    expect(await attachFuelToTrip(env.DB, t.id)).toBe(3)

    const list = await purchases()
    const by = (litres: number) => list.find((p) => p.litres === litres)!
    expect(by(201)).toMatchObject({ tripId: t.id, tripLabel: 'Trip 7123 · 7102', check: 'matched' })
    expect(by(300)).toMatchObject({ tripId: t.id, check: 'no_trip_line' })
    expect(by(41)).toMatchObject({ tripId: t.id, check: 'matched' })
    expect(by(100)).toMatchObject({ tripId: null, check: 'no_trip' })
    expect(by(30)).toMatchObject({ tripId: null })

    const view = await tripView(t.id)
    expect(view.fuel.find((l) => l.kind === 'diesel')!.purchaseId).toBe(by(201).id)
    // diesel on the truck: 480 + 700 CAD; the reefer card's 70 goes to the trailer, not the truck
    expect(view.totals.fuelCadMinor).toBe(118_000)
  })

  it('a file uploaded AFTER the trip sheet attaches the purchases when it arrives', async () => {
    const t = trip()
    await env.DB.batch(tripSaveStmts(env.DB, t))
    await call('/fuel/cards/0003', 'PUT', { unitId: 'fa-u1' })
    await upload([row('0003', '2026/10/08', '13:09', '1 Main St', 'THUNDER BAY', 'ON', 'DIESEL', 200, 480, 55)])
    expect((await purchases())[0]).toMatchObject({ tripId: t.id, check: 'matched' })
  })

  it('adding the card later attaches the already-saved purchases', async () => {
    const t = trip()
    await env.DB.batch(tripSaveStmts(env.DB, t))
    await upload([row('0003', '2026/10/08', '13:09', '1 Main St', 'THUNDER BAY', 'ON', 'DIESEL', 200, 480, 55)])
    expect((await purchases())[0]).toMatchObject({ unit: null, tripId: null, check: 'no_unit' })
    await call('/fuel/cards/0003', 'PUT', { unitId: 'fa-u1' })
    expect((await purchases())[0]).toMatchObject({ unit: { unitNumber: '7102' }, tripId: t.id, check: 'matched' })
  })

  it('editing the trip dates or fuel lines re-places the purchases', async () => {
    await call('/fuel/cards/0003', 'PUT', { unitId: 'fa-u1' })
    await upload([row('0003', '2026/10/08', '13:09', '1 Main St', 'THUNDER BAY', 'ON', 'DIESEL', 200, 480, 55)])
    const t = trip()
    await env.DB.batch(tripSaveStmts(env.DB, t))
    await attachFuelToTrip(env.DB, t.id)
    expect((await purchases())[0]!.check).toBe('matched')

    // the driver wrote the litres wrong: the purchase no longer matches a line
    await call(`/trips/${t.id}`, 'PATCH', { section: 'fuel', lines: [{ id: t.fuel[0]!.id, kind: 'diesel', date: '2026-10-08', station: 'x', city: 'x', region: 'ON', qty: '150', qtyUnit: 'L' }] })
    expect((await purchases())[0]).toMatchObject({ tripId: t.id, check: 'no_trip_line' })

    // the trip now ends before the purchase day: it goes back to waiting
    await call(`/trips/${t.id}`, 'PATCH', { field: 'endDate', value: '2026-10-07' })
    expect((await purchases())[0]).toMatchObject({ tripId: null, check: 'no_trip' })
  })
})
