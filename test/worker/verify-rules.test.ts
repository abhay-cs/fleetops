import { describe, expect, it } from 'vitest'
import { checkFuel, checkOdometer, checkTrip, isTransposition } from '../../worker/verify/rules'
import type { EvidenceProvider, OdometerReading } from '../../worker/verify/types'

const AT = '2026-09-23T15:00:00.000Z'

/** Fixture provider: a truck doing ~1,000 km/day from 512,000 km on 2026-09-20. */
function provider(over: Partial<EvidenceProvider> = {}): EvidenceProvider {
  const series: OdometerReading[] = Array.from({ length: 10 }, (_, i) => ({
    at: new Date(Date.parse('2026-09-18T15:00:00.000Z') + i * 86_400_000).toISOString(),
    km: 510_000 + i * 1_000,
    source: 'obd' as const,
  }))
  return {
    odometerAt: async (_u, at) => series.reduce((best, r) => (Math.abs(Date.parse(r.at) - Date.parse(at)) < Math.abs(Date.parse(best.at) - Date.parse(at)) ? r : best)),
    odometerSeries: async (_u, from, to) => series.filter((r) => r.at >= from && r.at <= to),
    fuelLevels: async () => [
      { at: '2026-09-23T14:40:00.000Z', percent: 22 },
      { at: '2026-09-23T15:20:00.000Z', percent: 88 },
    ],
    positionAt: async () => ({ at: AT, lat: 49.8951, lon: -97.1384, place: 'Winnipeg, MB', region: 'MB' }),
    driversDuring: async () => ['Arjun Sandhu'],
    tankLitres: async () => 600,
    ...over,
  }
}

const odo = (km: number, at = AT) => ({ kind: 'odometer' as const, field: 'odometer', unitId: 'u1', at, km, precision: 'day' as const })

describe('odometer vs Samsara', () => {
  it('passes when the odometer falls in the day\'s Samsara range (+ slack)', async () => {
    expect(await checkOdometer(odo(515_200), provider())).toEqual([]) // Samsara 515,000
  })
  it('recognises miles', async () => {
    const [f] = await checkOdometer(odo(Math.round(515_000 / 1.609344)), provider())
    expect(f?.rule).toBe('odometer_in_miles')
  })
  it('recognises a missing digit', async () => {
    const [f] = await checkOdometer(odo(51_500), provider())
    expect(f?.rule).toBe('odometer_digit_error')
    expect(f?.severity).toBe('error')
  })
  it('recognises swapped digits', async () => {
    expect(isTransposition(551_000, 515_000)).toBe(true)
    const [f] = await checkOdometer(odo(551_000), provider())
    expect(f?.rule).toBe('odometer_digit_error')
  })
  it('recognises the right number on the wrong day', async () => {
    const [f] = await checkOdometer(odo(518_000), provider()) // Samsara hits 518,000 on 09-26
    expect(f?.rule).toBe('odometer_date_mismatch')
    expect(f?.evidence.matchedAt).toMatch(/^2026-09-26/)
  })
  it('does not accept a reading two days off as "close enough"', async () => {
    const [f] = await checkOdometer(odo(517_000), provider())
    expect(f?.rule).toBe('odometer_date_mismatch')
  })
  it('flags a plain mismatch as an error with evidence', async () => {
    const [f] = await checkOdometer(odo(640_000), provider())
    expect(f).toMatchObject({ rule: 'odometer_mismatch_samsara', severity: 'error', evidence: { samsaraMinKm: 515_000 } })
  })
  it('never passes silently without data', async () => {
    const [f] = await checkOdometer(odo(515_000), provider({ odometerSeries: async () => [] }))
    expect(f).toMatchObject({ rule: 'samsara_no_data', severity: 'info' })
  })
  it('treats a far-away reading as no data', async () => {
    const [f] = await checkOdometer(odo(515_000, '2027-01-01T00:00:00.000Z'), provider())
    expect(f?.rule).toBe('samsara_no_data')
  })
})

describe('trip sheet', () => {
  const trip = {
    kind: 'trip' as const,
    unitId: 'u1',
    start: '2026-09-21T15:00:00.000Z',
    end: '2026-09-23T15:00:00.000Z',
    startKm: 513_000,
    endKm: 515_000,
    driverName: 'Arjun Sandhu',
    fields: { startKm: 'startKm', endKm: 'endKm', distance: 'distance', driver: 'driver' },
  }
  it('passes a consistent sheet', async () => {
    expect(await checkTrip(trip, provider())).toEqual([])
  })
  it('flags the wrong driver', async () => {
    const f = await checkTrip({ ...trip, driverName: 'Someone Else' }, provider())
    expect(f.map((x) => x.rule)).toContain('driver_mismatch')
  })
})

describe('fuel entry', () => {
  const fuel = (litres: number, station?: { lat: number; lon: number; label: string }) => ({
    kind: 'fuel' as const,
    unitId: 'u1',
    at: AT,
    litres,
    station: station ?? null,
    region: 'MB',
    fields: { litres: 'litres', location: 'location' },
  })
  it('matches the fuel-level rise (22% → 88% of 600 L ≈ 396 L)', async () => {
    expect(await checkFuel(fuel(390), provider())).toEqual([])
  })
  it('spots US gallons entered as litres', async () => {
    const [f] = await checkFuel(fuel(104.6), provider())
    expect(f?.rule).toBe('fuel_units_gallons')
  })
  it('flags more fuel than the tank holds', async () => {
    const f = await checkFuel(fuel(2_600), provider())
    expect(f.map((x) => x.rule)).toContain('fuel_over_capacity')
  })
  it('flags no level rise (fuel went elsewhere)', async () => {
    const f = await checkFuel(fuel(300), provider({ fuelLevels: async () => [{ at: '2026-09-23T14:40:00.000Z', percent: 60 }, { at: '2026-09-23T15:20:00.000Z', percent: 59 }] }))
    expect(f.map((x) => x.rule)).toContain('fuel_no_level_rise')
  })
  it('flags a purchase far from the truck', async () => {
    const f = await checkFuel(fuel(390, { lat: 49.2, lon: -97.9, label: 'Station in Morris' }), provider())
    expect(f.find((x) => x.rule === 'fuel_location_mismatch')?.severity).toBe('error')
  })
  it('asks for the tank size instead of guessing', async () => {
    const f = await checkFuel(fuel(390), provider({ tankLitres: async () => null }))
    expect(f.map((x) => x.rule)).toContain('fuel_tank_unknown')
  })
})
