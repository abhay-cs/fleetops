import { describe, expect, it, vi } from 'vitest'
import { crossesBorder, describePricing, diffTracked, laneKey, laneStats, parseAmountInput, parseTripNumber, priceTotal, pricingProblem, suggestUnit, tripNumberProblem, type TrackedSnapshot } from './dispatch'
import { createRouter, estimateProvider, haversineKm } from './routing'
import type { Location, Money } from './types'

const cad = (minor: number): Money => ({ amountOriginalMinor: minor, currencyOriginal: 'CAD', currencySource: 'explicit', amountCadMinor: minor, fxRateMicro: 1_000_000, fxRateDate: null, fxProvisional: false })
const usd = (minor: number, rateMicro: number): Money => ({ amountOriginalMinor: minor, currencyOriginal: 'USD', currencySource: 'explicit', amountCadMinor: Math.round((minor * rateMicro) / 1_000_000), fxRateMicro: rateMicro, fxRateDate: null, fxProvisional: false })

const place = (id: string, country: 'CA' | 'US', lat: number, lon: number): Location => ({ id, label: null, address: '', city: id, region: '', country, lat, lon })
const wpg = place('wpg', 'CA', 49.9, -97.14)
const fargo = place('far', 'US', 46.88, -96.79)
const regina = place('reg', 'CA', 50.45, -104.62)

describe('laneKey / crossesBorder', () => {
  it('keys a lane by origin, destination and port', () => {
    expect(laneKey('a', 'b', null)).toBe('a>b@-')
    expect(laneKey('a', 'b', 'p')).toBe('a>b@p')
    expect(laneKey('a', 'b', 'p')).not.toBe(laneKey('b', 'a', 'p'))
  })
  it('asks for a port only across the border', () => {
    expect(crossesBorder(wpg, fargo)).toBe(true)
    expect(crossesBorder(wpg, regina)).toBe(false)
    expect(crossesBorder(wpg, null)).toBe(false)
  })
})

describe('laneStats', () => {
  it('compares in CAD, rounds the average to a whole cent, and gives rate per km', () => {
    const s = laneStats([
      { pickupOn: '2026-08-01', rate: cad(150_000), plannedKm: 500 },
      { pickupOn: '2026-09-01', rate: usd(100_000, 1_380_000), plannedKm: 500 },
      { pickupOn: '2026-07-01', rate: cad(140_001), plannedKm: 500 },
    ])
    expect(s.trips).toBe(3)
    expect(s.lastRunOn).toBe('2026-09-01')
    expect(s.last?.currencyOriginal).toBe('USD')
    expect(s.minCadMinor).toBe(138_000)
    expect(s.maxCadMinor).toBe(150_000)
    expect(s.avgCadMinor).toBe(Math.round((150_000 + 138_000 + 140_001) / 3))
    expect(s.perMileCadMinor).toBeCloseTo(s.avgCadMinor! / Math.round(500 / 1.609344))
    expect(s.actualPerMileCadMinor).toBeNull() // no envelope linked yet
  })
  it('is empty, not zero, when there are no priced trips', () => {
    expect(laneStats([])).toMatchObject({ trips: 0, avgCadMinor: null, last: null })
  })
})

describe('suggestUnit', () => {
  const u = (n: string) => ({ id: n, unitNumber: n, kind: 'truck' as const })
  it('takes the unit from the driver’s most recent dispatch', () => {
    const r = suggestUnit('d1', [
      { driver: { id: 'd1', name: '' }, unit: u('7102'), pickupOn: '2026-09-01' },
      { driver: { id: 'd1', name: '' }, unit: u('7107'), pickupOn: '2026-09-20' },
      { driver: { id: 'd2', name: '' }, unit: u('7110'), pickupOn: '2026-09-30' },
      { driver: { id: 'd1', name: '' }, unit: null, pickupOn: '2026-10-01' },
    ])
    expect(r).toEqual({ unit: u('7107'), lastUsedOn: '2026-09-20' })
  })
  it('suggests nothing for a driver with no history', () => {
    expect(suggestUnit('d9', [])).toBeNull()
  })
})

describe('diffTracked', () => {
  const base: TrackedSnapshot = { number: '7123', rate: '$1,500.00', currency: 'CAD', origin: 'Winnipeg', destination: 'Fargo', port: 'Emerson', driver: 'A', driverPay: null, unit: '7102' }
  it('logs only tracked fields that changed', () => {
    expect(diffTracked(base, { ...base, rate: '$1,550.00', unit: '7107' })).toEqual([
      { field: 'rate', oldValue: '$1,500.00', newValue: '$1,550.00' },
      { field: 'unit', oldValue: '7102', newValue: '7107' },
    ])
  })
  it('logs clearing a value', () => {
    expect(diffTracked(base, { ...base, port: null })).toEqual([{ field: 'port', oldValue: 'Emerson', newValue: null }])
  })
  it('logs nothing when nothing changed', () => {
    expect(diffTracked(base, { ...base })).toEqual([])
  })
  it('logs a new trip number first', () => {
    expect(diffTracked(base, { ...base, number: '7130' })).toEqual([{ field: 'number', oldValue: '7123', newValue: '7130' }])
  })
})

describe('trip numbers as typed', () => {
  it('reads the ways a dispatcher writes one', () => {
    expect(['7123', '#7123', 'Trip 7123', ' t #7123 ', '007123'].map(parseTripNumber)).toEqual([7123, 7123, 7123, 7123, 7123])
  })
  it('refuses anything that is not a plain number', () => {
    expect(['', '0', '71-23', '7123A', 'abc', '1234567890'].map(parseTripNumber)).toEqual([null, null, null, null, null, null])
  })
  it('says what is wrong, and blank is fine', () => {
    expect(tripNumberProblem('')).toBeNull()
    expect(tripNumberProblem('#7123')).toBeNull()
    expect(tripNumberProblem('7123A')).toMatch(/digits only/)
  })
})

describe('parseAmountInput', () => {
  it.each([
    ['1500', 150_000],
    ['1,500.5', 150_050],
    ['$2,100.25', 210_025],
    [' 980.00 ', 98_000],
  ])('%s → %d', (text, minor) => expect(parseAmountInput(text)).toBe(minor))
  it.each(['', 'abc', '12.345', '-5', '1.2.3'])('rejects %j', (text) => expect(parseAmountInput(text)).toBeNull())
})

describe('distance()', () => {
  it('routes through the port and caches by lane', async () => {
    const spy = vi.spyOn(estimateProvider, 'route')
    const distance = createRouter(estimateProvider, new Map(), () => '2026-10-09T00:00:00Z')
    const port = { id: 'emerson', name: 'Emerson', lat: 49.0, lon: -97.21 }
    const a = await distance(wpg, fargo, port)
    expect(a.cached).toBe(false)
    expect(a.line).toHaveLength(3)
    expect(a.km).toBeGreaterThan(Math.round(haversineKm(wpg, fargo)))
    const b = await distance(wpg, fargo, port)
    expect(b.cached).toBe(true)
    expect(b.km).toBe(a.km)
    expect(spy).toHaveBeenCalledTimes(1)
    const c = await distance(wpg, fargo, null)
    expect(c.cached).toBe(false)
    expect(spy).toHaveBeenCalledTimes(2)
  })

  it('keeps a Canada-to-Canada lane inside Canada, and only that', async () => {
    const spy = vi.spyOn(estimateProvider, 'route').mockClear()
    const distance = createRouter(estimateProvider, new Map(), () => '2026-10-09T00:00:00Z')
    const port = { id: 'emerson', name: 'Emerson', lat: 49.0, lon: -97.21 }
    const seattle = place('sea', 'US', 47.6, -122.33)
    await distance(wpg, regina, null)
    expect(spy).toHaveBeenLastCalledWith(expect.any(Array), { avoidBorders: true })
    await distance(wpg, fargo, port)
    expect(spy).toHaveBeenLastCalledWith(expect.any(Array), undefined)
    await distance(fargo, seattle, null)
    expect(spy).toHaveBeenLastCalledWith(expect.any(Array), undefined)
  })
})

describe('pricing', () => {
  const km = 856 // 532 miles
  it('flat is the price for the load', () => {
    expect(priceTotal('flat', 270_000, null)).toEqual({ quantity: 1, totalMinor: 270_000 })
  })
  it('per mile uses whole planned miles', () => {
    expect(priceTotal('per_mile', 285, km)).toEqual({ quantity: 532, totalMinor: 285 * 532 })
  })
  it('per mile waits for the distance', () => {
    expect(priceTotal('per_mile', 285, null)).toBeNull()
  })
  it('explains problems in plain words', () => {
    expect(pricingProblem('per_mile', null, km)).toMatch(/Enter the price/)
    expect(pricingProblem('per_mile', 0, km)).toMatch(/can’t be zero/)
    expect(pricingProblem('per_mile', 99_99, km)).toMatch(/over \$50,000/)
    expect(pricingProblem('per_mile', 285, km)).toBeNull()
  })
  it('describes the pricing for people', () => {
    expect(describePricing({ type: 'per_mile', unitPriceMinor: 285, quantity: 532 }, 'CAD')).toBe('$2.85 per mile × 532 mi')
    expect(describePricing({ type: 'per_mile', unitPriceMinor: 210, quantity: 400 }, 'USD')).toBe('$2.10 USD per mile × 400 mi')
    expect(describePricing({ type: 'flat', unitPriceMinor: 270_000, quantity: 1 }, 'CAD')).toBe('$2,700.00 flat')
  })
})

describe('driver pay', async () => {
  const { driverPayFor, driverPayProblem, describeDriverPay } = await import('./dispatch')
  it('works out per mile × planned whole miles, or flat', () => {
    expect(driverPayFor('per_mile', 65, 856.2)).toEqual({ type: 'per_mile', unitPriceMinor: 65, quantity: 532, totalMinor: 34_580 })
    expect(driverPayFor('flat', 40_000, null)).toEqual({ type: 'flat', unitPriceMinor: 40_000, quantity: 1, totalMinor: 40_000 })
    expect(driverPayFor('per_mile', 65, null)).toBeNull()
    expect(describeDriverPay({ type: 'per_mile', unitPriceMinor: 65, quantity: 532, totalMinor: 34_580 })).toBe('$0.65 per mile × 532 mi = $345.80')
  })
  it('allows blank, needs a driver, and catches a typo', () => {
    expect(driverPayProblem('per_mile', null, false, 800)).toBeNull()
    expect(driverPayProblem('per_mile', 65, false, 800)).toMatch(/driver/)
    expect(driverPayProblem('per_mile', 6_500, true, 800)).toMatch(/\$20/)
    expect(driverPayProblem('flat', 40_000, true, 800)).toBeNull()
  })
})
