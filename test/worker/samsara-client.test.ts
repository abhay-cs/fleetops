import { describe, expect, it } from 'vitest'
import { createSamsaraClient, SamsaraError } from '../../worker/samsara/client'
import { extractFaultCodes, kmPerLitre } from '../../worker/samsara/convert'
import { detectStops, simplify } from '../../worker/samsara/geo'
import { normName, proposeMatches, type UnitForMatch } from '../../worker/samsara/match'

function fakeFetch(responses: (Response | (() => Response))[]) {
  const calls: string[] = []
  const f = (async (url: string | URL | Request) => {
    calls.push(String(url))
    const next = responses.shift()
    if (!next) throw new Error('no more responses')
    return typeof next === 'function' ? next() : next
  }) as typeof fetch
  return { f, calls }
}

const json = (body: unknown, init?: ResponseInit) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' }, ...init })
const noSleep = async () => {}

describe('Samsara client', () => {
  it('follows cursor pagination', async () => {
    const { f, calls } = fakeFetch([
      json({ data: [{ id: 'v1' }], pagination: { hasNextPage: true, endCursor: 'c1' } }),
      json({ data: [{ id: 'v2' }], pagination: { hasNextPage: false } }),
    ])
    const c = createSamsaraClient({ baseUrl: 'https://api.ca.samsara.com', token: 't', fetch: f, sleep: noSleep })
    expect((await c.vehicles()).map((v) => v.id)).toEqual(['v1', 'v2'])
    expect(calls[1]).toContain('after=c1')
    expect(calls[0]).toMatch(/^https:\/\/api\.ca\.samsara\.com\/fleet\/vehicles/)
  })

  it('waits for Retry-After on 429 and retries', async () => {
    const waits: number[] = []
    const { f } = fakeFetch([new Response('slow down', { status: 429, headers: { 'Retry-After': '2' } }), json({ data: [] })])
    const c = createSamsaraClient({ baseUrl: 'https://api.samsara.com', token: 't', fetch: f, sleep: async (ms) => void waits.push(ms) })
    await c.vehicles()
    expect(waits).toEqual([2000])
  })

  it('gives up with a SamsaraError on 403 (missing scope) without retrying', async () => {
    const { f, calls } = fakeFetch([new Response('forbidden', { status: 403 })])
    const c = createSamsaraClient({ baseUrl: 'https://api.samsara.com', token: 't', fetch: f, sleep: noSleep })
    await expect(c.vehicles()).rejects.toBeInstanceOf(SamsaraError)
    expect(calls).toHaveLength(1)
  })

  it('retries network errors, then fails', async () => {
    const boom = () => {
      throw new Error('timeout')
    }
    const { f } = fakeFetch([boom, boom, boom])
    const c = createSamsaraClient({ baseUrl: 'https://api.samsara.com', token: 't', fetch: f, sleep: noSleep, maxRetries: 2 })
    await expect(c.vehicles()).rejects.toThrow(/Network error/)
  })

  it('reads fuel-energy vehicleReports', async () => {
    const { f } = fakeFetch([json({ data: { vehicleReports: [{ vehicle: { id: 'v1' }, distanceTraveledMeters: 30_000, fuelConsumedMl: 10_000 }] } })])
    const c = createSamsaraClient({ baseUrl: 'https://api.samsara.com', token: 't', fetch: f, sleep: noSleep })
    const [r] = await c.fuelEnergy('2026-09-01', '2026-09-01')
    expect(kmPerLitre(r!.distanceTraveledMeters!, r!.fuelConsumedMl)).toBe(3)
  })
})

describe('conversions', () => {
  it('extracts J1939 and OBD-II fault codes', () => {
    expect(extractFaultCodes({ time: 'x', j1939: { diagnosticTroubleCodes: [{ spnId: 3226, fmiId: 2 }] }, obdii: { diagnosticTroubleCodes: [{ dtcShortCode: 'P0420' }] } })).toEqual(['P0420', 'SPN 3226 FMI 2'])
  })
  it('returns null km/L without fuel', () => {
    expect(kmPerLitre(1000, 0)).toBeNull()
  })
})

describe('route geometry', () => {
  const t = (m: number) => new Date(Date.UTC(2026, 8, 23, 12, m)).toISOString()
  it('simplifies a straight line to its end points', () => {
    const pts = Array.from({ length: 50 }, (_, i) => ({ t: t(i), lat: 49.9, lon: -97.1 + i * 0.001 }))
    expect(simplify(pts, 20)).toHaveLength(2)
  })
  it('keeps a real corner', () => {
    const pts = [
      { t: t(0), lat: 49.9, lon: -97.2 },
      { t: t(1), lat: 49.9, lon: -97.1 },
      { t: t(2), lat: 50.0, lon: -97.1 },
    ]
    expect(simplify(pts, 20)).toHaveLength(3)
  })
  it('detects a 15-minute stop', () => {
    const pts = [
      { t: t(0), lat: 49.9, lon: -97.2 },
      ...Array.from({ length: 16 }, (_, i) => ({ t: t(10 + i), lat: 49.95, lon: -97.15 })),
      { t: t(30), lat: 50.1, lon: -97.0 },
    ]
    const stops = detectStops(pts)
    expect(stops).toHaveLength(1)
    expect(stops[0]!.minutes).toBe(15)
  })
})

describe('vehicle matching', () => {
  const units: UnitForMatch[] = [
    { id: 'u2021', unitNumber: '2021', vin: '1FUJHHDR0KLKH0001', plate: 'HK 101', aliases: ['2021', '21'], samsaraVehicleId: null, active: true },
    { id: 'uR2004', unitNumber: 'R5004', vin: null, plate: null, aliases: ['r5004'], samsaraVehicleId: null, active: true },
    { id: 'u2019', unitNumber: '2019', vin: null, plate: 'HK 555', aliases: [], samsaraVehicleId: 's-linked', active: true },
  ]
  it('matches by VIN, plate, name, and keeps confirmed links', () => {
    const p = proposeMatches(
      [
        { id: 's1', vin: '1fujhhdr0klkh0001', name: 'Cascadia' },
        { id: 's2', name: 'R-5004 reefer' },
        { id: 's-linked', name: 'whatever' },
        { id: 's9', name: 'Loaner' },
      ],
      units,
    )
    expect(p.map((x) => [x.samsaraVehicleId, x.unitId, x.rule])).toEqual([
      ['s1', 'u2021', 'vin'],
      ['s2', 'uR2004', 'name'],
      ['s-linked', 'u2019', 'linked'],
      ['s9', null, 'none'],
    ])
  })
  it('pulls a unit number out of a Samsara name', () => {
    expect(normName('Truck #2021 - Cascadia')).toContain('2021')
  })
})
