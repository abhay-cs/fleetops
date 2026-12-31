import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeAll, describe, expect, it } from 'vitest'
import worker from '../../worker/index'
import type { SamsaraClient } from '../../worker/samsara/client'
import { syncDailyMeters, syncFuelEnergy, syncMatches, syncSnapshot } from '../../worker/samsara/sync'
import { samsaraEvidence } from '../../worker/verify/evidence'
import { verifyRecord } from '../../worker/verify/run'

const DAY = '2026-09-22'

/** Just enough of the Samsara client for the jobs under test. */
const fake = {
  vehicles: async () => [
    { id: 's1', name: 'Truck 2021', vin: '1FUJHHDR0KLKH0001' },
    { id: 's2', name: '2022' },
    { id: 's3', name: 'Shop pickup' },
  ],
  latestStats: async (types: string[]) =>
    types.includes('gps')
      ? [{ id: 's1', gps: { time: '2026-09-23T15:00:00Z', latitude: 49.9, longitude: -97.1, speedMilesPerHour: 50, reverseGeo: { formattedLocation: '1 Main St, Brandon, MB R7A 1A1' } }, obdOdometerMeters: { time: '2026-09-23T15:00:00Z', value: 515_000_000 } }]
      : types.includes('faultCodes')
        ? [{ id: 's1', faultCodes: { time: '2026-09-23T15:00:00Z', j1939: { checkEngineLights: { stopIsOn: false, warningIsOn: true }, diagnosticTroubleCodes: [{ spnId: 3226, fmiId: 2 }] } } }]
        : [{ id: 's1', obdEngineSeconds: { time: '2026-09-23T15:00:00Z', value: 36_000_000 }, fuelPercents: { time: '2026-09-23T15:00:00Z', value: 64 } }],
  statsHistory: async () => [
    {
      id: 's1',
      obdOdometerMeters: [
        { time: `${DAY}T13:00:00Z`, value: 514_000_000 },
        { time: `${DAY}T20:00:00Z`, value: 514_900_000 },
      ],
      obdEngineSeconds: [{ time: `${DAY}T20:00:00Z`, value: 35_900_000 }],
    },
  ],
  fuelEnergy: async () => [{ vehicle: { id: 's1' }, distanceTraveledMeters: 900_000, fuelConsumedMl: 300_000, engineIdleTimeDurationMs: 3_600_000, engineRunTimeDurationMs: 36_000_000 }],
} as unknown as SamsaraClient

async function count(sql: string) {
  return (await env.DB.prepare(sql).first<{ n: number }>())!.n
}

beforeAll(async () => {
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO units (id, unit_number, kind, vin, samsara_vehicle_id, fuel_tank_litres) VALUES ('u2021', '2021', 'truck', '1FUJHHDR0KLKH0001', 's1', 600)`),
    env.DB.prepare(`INSERT INTO units (id, unit_number, kind) VALUES ('u2022', '2022', 'truck')`),
  ])
})

describe('sync jobs are idempotent', () => {
  it('snapshot upserts one live row per unit', async () => {
    await syncSnapshot(env.DB, fake)
    await syncSnapshot(env.DB, fake)
    expect(await count(`SELECT COUNT(*) AS n FROM unit_live`)).toBe(1)
    const row = await env.DB.prepare(`SELECT place, odometer_m, fault_codes, speed_kph FROM unit_live`).first<{ place: string; odometer_m: number; fault_codes: string; speed_kph: number }>()
    expect(row).toMatchObject({ place: 'Brandon, MB', odometer_m: 515_000_000, fault_codes: '{"codes":["SPN 3226 FMI 2"],"lamp":"warning"}', speed_kph: 80 })
  })

  it('daily meters store the day band once', async () => {
    await syncDailyMeters(env.DB, fake, DAY)
    await syncDailyMeters(env.DB, fake, DAY)
    expect(await count(`SELECT COUNT(*) AS n FROM meter_readings WHERE meter_type = 'odometer'`)).toBe(2)
    expect(await count(`SELECT COUNT(*) AS n FROM meter_readings WHERE meter_type = 'engine_hours'`)).toBe(1)
  })

  it('fuel & energy upserts per unit-day', async () => {
    await syncFuelEnergy(env.DB, fake, [DAY])
    await syncFuelEnergy(env.DB, fake, [DAY])
    expect(await count(`SELECT COUNT(*) AS n FROM unit_telematics_daily`)).toBe(1)
  })

  it('match proposals keep human decisions', async () => {
    await syncMatches(env.DB, fake)
    const rows = await env.DB.prepare(`SELECT samsara_vehicle_id AS id, proposed_unit_id AS unit, match_rule AS rule, status FROM samsara_vehicle_matches ORDER BY id`).all()
    expect(rows.results).toEqual([
      { id: 's1', unit: 'u2021', rule: 'linked', status: 'confirmed' },
      { id: 's2', unit: 'u2022', rule: 'name', status: 'pending' },
      { id: 's3', unit: null, rule: 'none', status: 'pending' },
    ])
  })
})

describe('API', () => {
  const call = async (path: string, init?: RequestInit) => {
    const ctx = createExecutionContext()
    const res = await worker.fetch(new Request(`https://fleet.test${path}`, init) as Request<unknown, IncomingRequestCfProperties>, { ...env, ENVIRONMENT: 'development' }, ctx)
    await waitOnExecutionContext(ctx)
    return res
  }

  it('confirming a match links the unit and logs the correction', async () => {
    const res = await call('/api/samsara/matches/s2', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'confirm', unitId: 'u2022' }) })
    expect(res.status).toBe(200)
    expect(await env.DB.prepare(`SELECT samsara_vehicle_id AS s FROM units WHERE id = 'u2022'`).first()).toEqual({ s: 's2' })
    expect(await count(`SELECT COUNT(*) AS n FROM field_corrections WHERE record_id = 'u2022'`)).toBe(1)
  })

  it('telemetry summarises km, litres and km/L', async () => {
    const res = await call(`/api/units/u2021/telemetry?from=${DAY}&to=${DAY}`)
    const body = (await res.json()) as { totals: { distanceKm: number; fuelLitres: number; kmPerLitre: number }; live: { faultCodes: string[] } }
    expect(body.totals).toMatchObject({ distanceKm: 900, fuelLitres: 300, kmPerLitre: 3 })
    expect(body.live.faultCodes).toEqual(['SPN 3226 FMI 2'])
  })

  it('refuses route windows over 7 days', async () => {
    const res = await call('/api/units/u2021/route?from=2026-09-01T00:00:00Z&to=2026-09-20T00:00:00Z')
    expect(res.status).toBe(400)
  })
})

describe('verification writes and replaces flags', () => {
  it('flags a wrong odometer, keeps one flag on re-run, clears it once fixed', async () => {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO work_orders (id, opened_on, odometer, odometer_unit) VALUES ('wo1', ?, 51450, 'km')`).bind(DAY),
      env.DB.prepare(`INSERT INTO work_order_units (work_order_id, unit_id) VALUES ('wo1', 'u2021')`),
    ])
    const ev = samsaraEvidence(env.DB, null) // D1 meter readings only
    const findings = await verifyRecord(env.DB, ev, 'work_orders', 'wo1')
    expect(findings.map((f) => f.rule)).toEqual(['odometer_digit_error'])
    await verifyRecord(env.DB, samsaraEvidence(env.DB, null), 'work_orders', 'wo1')
    expect(await count(`SELECT COUNT(*) AS n FROM data_flags WHERE record_id = 'wo1' AND status = 'open'`)).toBe(1)
    const flag = await env.DB.prepare(`SELECT evidence FROM data_flags WHERE record_id = 'wo1'`).first<{ evidence: string }>()
    expect(JSON.parse(flag!.evidence)).toMatchObject({ field: 'odometer', samsaraMinKm: 514_000, samsaraMaxKm: 514_900 })

    await env.DB.prepare(`UPDATE work_orders SET odometer = 514500 WHERE id = 'wo1'`).run()
    expect(await verifyRecord(env.DB, samsaraEvidence(env.DB, null), 'work_orders', 'wo1')).toEqual([])
    expect(await count(`SELECT COUNT(*) AS n FROM data_flags WHERE record_id = 'wo1' AND status = 'open'`)).toBe(0)
  })
})
