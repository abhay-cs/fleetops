import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { TripRow } from '../../shared/tripModel'
import { attachFuelToTrip } from '../../worker/fuelPurchases/attach'
import { newTripId, tripSaveStmts } from '../../worker/trips/repo'
import { enqueueTripVerification } from '../../worker/verify/queue'
import { verifyTripAndFuel } from '../../worker/verify/trips'
import type { EvidenceProvider, OdometerReading } from '../../worker/verify/types'

const db = env.DB
const odo = (at: string, km: number): OdometerReading => ({ at, km, source: 'obd' })

function evidence(over: Partial<EvidenceProvider> & { readings?: OdometerReading[] } = {}): EvidenceProvider {
  const readings = over.readings ?? [odo('2026-10-05T14:00:00.000Z', 100_000), odo('2026-10-09T20:00:00.000Z', 101_000)]
  return {
    odometerSeries: async (_u, from, to) => readings.filter((r) => r.at >= from && r.at <= to),
    odometerAt: async (_u, at) => readings.reduce<OdometerReading | null>((b, r) => (!b || Math.abs(Date.parse(r.at) - Date.parse(at)) < Math.abs(Date.parse(b.at) - Date.parse(at)) ? r : b), null),
    fuelLevels: async () => [],
    positionAt: async () => ({ at: '2026-10-07T15:00:00.000Z', lat: 49.9, lon: -97.2, place: 'Winnipeg', region: 'MB' }),
    driversDuring: async () => [],
    tankLitres: async () => 1000,
    ...over,
  }
}

const trip = (over: Partial<TripRow> = {}): TripRow => {
  const id = newTripId()
  return {
    id, tripNumbers: ['9001'], unitId: 'vt-u1', rawUnitText: '7102', drivers: [], startDate: '2026-10-05', endDate: '2026-10-09',
    startAt: '2026-10-05T13:00:00.000Z', endAt: '2026-10-09T23:00:00.000Z', odometerStartKm: 100_000, odometerEndKm: 101_000, personalKm: 0, rateMinorPerMile: 285,
    dispatchIds: [], fuel: [{ id: `fl-${id}`, kind: 'diesel', date: '2026-10-07', at: '2026-10-07T15:00:00.000Z', station: '100 Marion St', city: 'Winnipeg', region: 'MB', qty: 300, qtyUnit: 'L', lat: 0, lon: 0 }],
    stops: [], expenses: [], layovers: [], samsaraKm: null, reviewStatus: 'needs_review', documentId: null, ...over,
  }
}

const flags = async (table: string, id: string) =>
  (await db.prepare(`SELECT rule, severity, json_extract(evidence, '$.field') AS field, detail FROM data_flags WHERE record_table = ? AND record_id = ? AND status = 'open' ORDER BY rule`).bind(table, id).all<{ rule: string; severity: string; field: string | null; detail: string }>()).results

async function purchase(tripId: string, over: { id?: string; at?: string; station?: string } = {}) {
  const id = over.id ?? 'vp-1'
  await db.prepare(`INSERT OR IGNORE INTO fuel_uploads (id, filename, sha256, status) VALUES ('vu-1', 'f', 'x', 'applied')`).run()
  await db
    .prepare(
      `INSERT INTO fuel_purchases (id, upload_id, card, unit_id, purchased_at, local_date, station, city, region, country, product_raw, kind, litres, gross_minor, dedupe_key, amount_original_minor, currency_original, amount_cad_minor, trip_id, check_status)
       VALUES (?, 'vu-1', '0003', 'vt-u1', ?, '2026-10-07', ?, 'Winnipeg', 'MB', 'CA', 'DIESEL', 'diesel', 300, 70000, ?, 70000, 'CAD', 70000, ?, 'matched')`,
    )
    .bind(id, over.at ?? '2026-10-07T15:00:00.000Z', over.station ?? '100 Marion St', `k-${id}`, tripId)
    .run()
  return id
}

beforeEach(async () => {
  await db.batch([
    db.prepare(`DELETE FROM data_flags WHERE record_table IN ('trips', 'fuel_purchases')`),
    db.prepare(`DELETE FROM fuel_purchases`),
    db.prepare(`DELETE FROM fuel_uploads`),
    db.prepare(`DELETE FROM fuel_stations`),
    db.prepare(`DELETE FROM trip_fuel_lines`),
    db.prepare(`DELETE FROM trip_stops`),
    db.prepare(`DELETE FROM trip_numbers`),
    db.prepare(`DELETE FROM trip_drivers`),
    db.prepare(`DELETE FROM trips`),
    db.prepare(`DELETE FROM unit_telematics_daily`),
    db.prepare(`DELETE FROM units WHERE id = 'vt-u1'`),
    db.prepare(`INSERT INTO units (id, unit_number, kind, status, fuel_tank_litres) VALUES ('vt-u1', '7102', 'truck', 'active', 1000)`),
    // one day each; 1,000 km in total across the trip days
    ...['2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09'].map((d) => db.prepare(`INSERT INTO unit_telematics_daily (unit_id, day, distance_m) VALUES ('vt-u1', ?, 200000)`).bind(d)),
    // a building-exact pin for the station, so no map lookup is needed
    db.prepare(`INSERT INTO fuel_stations (key, address, city, region, lat, lon, precision) VALUES ('100 marion st|winnipeg|mb', '100 Marion St', 'Winnipeg', 'MB', 49.9, -97.2, 'address')`),
  ])
})

describe('Samsara checks on a trip and its fuel', () => {
  it('a trip that agrees with Samsara has no flags and gets its Samsara distance', async () => {
    const t = trip()
    await db.batch(tripSaveStmts(db, t))
    await purchase(t.id)
    const r = await verifyTripAndFuel(env, evidence(), t.id)
    expect(r).toEqual({ trip: 0, fuel: 0 })
    expect(await flags('trips', t.id)).toEqual([])
    expect((await db.prepare(`SELECT samsara_km AS km FROM trips WHERE id = ?`).bind(t.id).first<{ km: number }>())!.km).toBe(1000)
  })

  it('flags an odometer that disagrees with Samsara, with the screen field in the evidence, and clears it when fixed', async () => {
    const t = trip({ odometerEndKm: 131_000 })
    await db.batch(tripSaveStmts(db, t))
    await verifyTripAndFuel(env, evidence(), t.id)
    const f = await flags('trips', t.id)
    expect(f.map((x) => [x.rule, x.field, x.severity])).toEqual(expect.arrayContaining([['odometer_mismatch_samsara', 'odometerEndKm', 'error'], ['trip_distance_mismatch', 'odometerEndKm', 'warning']]))
    expect(f.find((x) => x.rule === 'odometer_mismatch_samsara')!.detail).toMatch(/Samsara read/) // plain sentence, no field prefix

    await db.prepare(`UPDATE trips SET odometer_end_km = 101000 WHERE id = ?`).bind(t.id).run()
    await verifyTripAndFuel(env, evidence(), t.id)
    expect(await flags('trips', t.id)).toEqual([])
  })

  it('flags a purchase made where the truck was not, and puts it back when the evidence changes', async () => {
    const t = trip()
    await db.batch(tripSaveStmts(db, t))
    const id = await purchase(t.id)
    const calgary = evidence({ positionAt: async () => ({ at: '2026-10-07T15:00:00.000Z', lat: 51.05, lon: -114.07, place: 'Calgary', region: 'AB' }) })
    await verifyTripAndFuel(env, calgary, t.id)
    expect((await flags('fuel_purchases', id))[0]).toMatchObject({ rule: 'fuel_location_mismatch', severity: 'error', field: 'station' })
    expect((await db.prepare(`SELECT check_status AS s FROM fuel_purchases WHERE id = ?`).bind(id).first<{ s: string }>())!.s).toBe('far_from_truck')

    await verifyTripAndFuel(env, evidence(), t.id) // GPS now agrees
    expect(await flags('fuel_purchases', id)).toEqual([])
    await attachFuelToTrip(db, t.id)
    expect((await db.prepare(`SELECT check_status AS s FROM fuel_purchases WHERE id = ?`).bind(id).first<{ s: string }>())!.s).toBe('matched')
  })

  it('says once on the trip that the tank size is unknown, instead of once per purchase', async () => {
    await db.prepare(`UPDATE units SET fuel_tank_litres = NULL WHERE id = 'vt-u1'`).run()
    const t = trip()
    await db.batch(tripSaveStmts(db, t))
    const a = await purchase(t.id, { id: 'vp-a' })
    const b = await purchase(t.id, { id: 'vp-b', at: '2026-10-07T16:00:00.000Z' })
    await verifyTripAndFuel(env, evidence({ tankLitres: async () => null }), t.id)
    expect((await flags('trips', t.id)).map((x) => [x.rule, x.severity])).toEqual([['fuel_tank_unknown', 'info']])
    expect(await flags('fuel_purchases', a)).toEqual([])
    expect(await flags('fuel_purchases', b)).toEqual([])
  })

  it('queues one check per trip', async () => {
    const sent: unknown[] = []
    const queue = { sendBatch: async (m: unknown[]) => void sent.push(...m) } as unknown as Queue
    await enqueueTripVerification(queue, ['a', 'b', 'a'])
    expect(sent).toEqual([{ body: { job: 'verify_trip', tripId: 'a' } }, { body: { job: 'verify_trip', tripId: 'b' } }])
    await expect(enqueueTripVerification(undefined, ['x'])).resolves.toBeUndefined()
  })
})
