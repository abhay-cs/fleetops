import { describe, expect, it } from 'vitest'
import { buildLegs, envelopeForDispatch, relinkByNumber, loadsRevenue, tripDriverPay, moneyPerMile, perMile, sameTripNumber, splitByWeight, suggestLoads, type LegLoad } from './tripLink'
import type { Dispatch, Money, TripLegView } from './types'

const cad = (minor: number): Money => ({ amountOriginalMinor: minor, currencyOriginal: 'CAD', currencySource: 'explicit', amountCadMinor: minor, fxRateMicro: null, fxRateDate: null, fxProvisional: false })
const loc = (city: string) => ({ id: city, label: null, address: city, city, region: 'MB', country: 'CA' as const, lat: 0, lon: 0 })

function dispatch(over: Partial<Dispatch> & { number: string }): Dispatch {
  return {
    id: `d${over.number}`,
    customer: { id: 'c', name: 'Prairie Cold Foods' },
    origin: loc('Winnipeg'),
    destination: loc('Regina'),
    port: null,
    plannedKm: 800,
    rate: cad(250_000),
    pricing: { type: 'flat', unitPriceMinor: 250_000, quantity: 1 },
    driver: { id: 'drv1', name: 'A' },
    driverPay: null,
    unit: { id: 'u1', unitNumber: '7101', kind: 'truck' },
    pickupOn: '2026-10-01',
    deliveryOn: '2026-10-01',
    tripSheetIds: [],
    actual: null,
    createdBy: '',
    createdAt: '',
    updatedBy: '',
    updatedAt: '',
    ...over,
  }
}

const trip = { tripNumbers: ['7123'], unitId: 'u1', driverIds: ['drv1'], startDate: '2026-10-01', endDate: '2026-10-02', cities: ['Winnipeg', 'Regina'] }

describe('load suggestions', () => {
  it('an exact trip number wins outright, whatever the truck', () => {
    const s = suggestLoads(trip, [dispatch({ number: '7100' }), dispatch({ number: '7123', unit: null, pickupOn: '2025-01-01' })])
    expect(s[0]).toMatchObject({ number: '7123', score: 1, reason: 'Same trip # 7123' })
    expect(s[1]).toMatchObject({ number: '7100' })
    expect(s[1]!.score).toBeLessThan(1)
  })

  it('needs the same truck and dates to suggest anything else; driver and stops raise the score', () => {
    const s = suggestLoads({ ...trip, tripNumbers: [] }, [
      dispatch({ number: '1', driver: null, destination: loc('Calgary') }),
      dispatch({ number: '2' }),
      dispatch({ number: '3', unit: { id: 'u2', unitNumber: '7102', kind: 'truck' } }),
      dispatch({ number: '4', pickupOn: '2026-10-09' }),
    ])
    expect(s.map((x) => x.number)).toEqual(['2', '1'])
    expect(s[0]!.reason).toBe('Same truck, dates match, same driver, a stop is on the route')
  })

  it('leaves out dispatches already on another envelope', () => {
    expect(suggestLoads(trip, [dispatch({ number: '7123' })], new Set(['d7123']))).toEqual([])
  })

  it('reads "Trip 7123" and "#7123" as the same number', () => {
    expect(sameTripNumber('Trip 7123', '7123')).toBe(true)
    expect(sameTripNumber('#7123', '7123')).toBe(true)
    expect(sameTripNumber('712', '7123')).toBe(false)
  })
})

describe('legs', () => {
  const load = (n: string, miles: number, revenue: number, day: string): LegLoad => ({ dispatchId: n, number: n, customer: 'C', from: 'A', to: 'B', pickupOn: day, deliveryOn: day, plannedMiles: miles, revenueCadMinor: revenue })

  it('loaded legs take planned miles; the rest of the odometer is the empty leg', () => {
    const { legs, note } = buildLegs({ odometerMiles: 1000, loads: [load('1', 400, 120_000, '2026-10-01'), load('2', 450, 130_000, '2026-10-02')], purchases: [], expenses: [] })
    expect(legs.map((l) => [l.kind, l.miles])).toEqual([['loaded', 400], ['loaded', 450], ['empty', 150]])
    expect(note).toBeNull()
  })

  it('scales loads down when they plan more miles than the odometer shows', () => {
    const { legs, note } = buildLegs({ odometerMiles: 800, loads: [load('1', 500, 1, '2026-10-01'), load('2', 500, 1, '2026-10-02')], purchases: [], expenses: [] })
    expect(legs.map((l) => l.miles)).toEqual([400, 400])
    expect(note).toMatch(/scaled down/)
  })

  it('splits diesel by miles without losing a cent; reefer and expenses go to the load on their date', () => {
    const { legs } = buildLegs({
      odometerMiles: 1000,
      loads: [load('1', 300, 90_000, '2026-10-01'), load('2', 300, 90_000, '2026-10-02')],
      purchases: [
        { date: '2026-10-01', product: 'diesel', litres: 400, cadMinor: 66_667 },
        { date: '2026-10-02', product: 'reefer', litres: 50, cadMinor: 7_000 },
      ],
      expenses: [{ date: '2026-10-01', category: 'border', cadMinor: 2_900 }],
    })
    expect(legs.reduce((s, l) => s + l.fuelCadMinor, 0)).toBe(66_667)
    expect(legs.map((l) => l.fuelCadMinor)).toEqual([20_000, 20_000, 26_667])
    expect(legs.map((l) => l.dieselL)).toEqual([120, 120, 160])
    expect(legs.map((l) => l.reeferCadMinor)).toEqual([0, 7_000, 0])
    expect(legs.map((l) => l.tollsCadMinor)).toEqual([2_900, 0, 0])
    expect(legs[0]!.marginCadMinor).toBe(90_000 - 20_000 - 2_900)
    expect(legs[2]!.marginCadMinor).toBe(-26_667) // empty miles: cost only
  })

  it('an envelope with no loads is one empty leg', () => {
    expect(buildLegs({ odometerMiles: 500, loads: [], purchases: [], expenses: [] }).legs).toMatchObject([{ kind: 'empty', miles: 500 }])
  })

  it('dead miles come off the margin of the load they led to, and the envelope total stays the same', () => {
    const load = (n: string, pickupOn: string, deadRun: { from: string; to: string; miles: number } | null) => ({ dispatchId: n, number: n, customer: 'C', from: 'A', to: 'B', pickupOn, deliveryOn: pickupOn, plannedMiles: 350, revenueCadMinor: 200_000, driverPayCadMinor: 21_000, deadRun })
    const legs = (deadRun: { from: string; to: string; miles: number } | null) =>
      buildLegs({ odometerMiles: 885, loads: [load('1', '2026-12-13', null), load('2', '2026-12-15', deadRun)], purchases: [{ date: '2026-12-14', product: 'diesel', litres: 480.5, cadMinor: 79_283 }], expenses: [{ date: '2026-12-20', category: 'toll', cadMinor: 1_001 }], emptyRateMinor: 60 }).legs
    const run = { from: 'Regina', to: 'Saskatoon', miles: 161 }
    const plain = legs(null)
    const dead = legs(run)
    const [, second, empty] = dead
    // 161 of the 185 empty miles: their diesel and 161 × 60¢.
    expect(second!.deadMilesCadMinor).toBe(empty!.runs[0]!.costCadMinor)
    expect(Math.abs(second!.deadMilesCadMinor - (Math.round((empty!.fuelCadMinor * 161) / 185) + 161 * 60))).toBeLessThanOrEqual(1)
    expect(second!.marginCadMinor).toBe(plain[1]!.marginCadMinor - second!.deadMilesCadMinor)
    expect(empty).toMatchObject({ miles: 185, driverPayCadMinor: 11_100, runs: [{ ...run, dispatchId: '2', number: '2' }], marginCadMinor: plain[2]!.marginCadMinor + second!.deadMilesCadMinor })
    expect(dead[0]).toEqual(plain[0])
    const total = (xs: typeof dead) => xs.reduce((s, l) => s + l.marginCadMinor, 0)
    expect(total(dead)).toBe(total(plain))
    // Miles, fuel and pay stay listed where they were driven.
    const facts = (xs: typeof dead) => xs.map((l) => [l.miles, l.fuelCadMinor, l.dieselL, l.tollsCadMinor, l.driverPayCadMinor])
    expect(facts(dead)).toEqual(facts(plain))
  })
})

describe('money per mile', () => {
  it('splits by weight exactly', () => {
    expect(splitByWeight(100, [1, 1, 1])).toEqual([34, 33, 33])
    expect(splitByWeight(7, [0, 0])).toEqual([4, 3])
  })
  it('works for flat and per-mile prices alike, in CAD or USD', () => {
    expect(perMile(310_000, 1000)).toBe(310)
    expect(perMile(310_000, 0)).toBeNull()
    const usd: Money = { ...cad(140_000), amountOriginalMinor: 100_000, currencyOriginal: 'USD', fxRateMicro: 1_400_000 }
    expect(moneyPerMile(usd, 500, 'orig')).toEqual({ minor: 200, currency: 'USD' })
    expect(moneyPerMile(usd, 500, 'cad')).toEqual({ minor: 280, currency: 'CAD' })
  })
  it('earnings are the loads’ CAD totals, and unknown while one has no CAD amount', () => {
    expect(loadsRevenue([{ rate: cad(100) }, { rate: cad(250) }])).toBe(350)
    expect(loadsRevenue([{ rate: { ...cad(100), amountCadMinor: null } }])).toBeNull()
    expect(loadsRevenue([])).toBeNull()
  })
})

describe('tripDriverPay team split', () => {
  const leg = (kind: TripLegView['kind'], pay: number | null, miles = 100): TripLegView =>
    ({ kind, dispatchId: null, number: null, customer: null, from: null, to: null, miles, revenueCadMinor: null, dieselL: 0, defL: 0, fuelCadMinor: 0, reeferL: 0, reeferCadMinor: 0, tollsCadMinor: 0, otherCadMinor: 0, driverPayCadMinor: pay, marginCadMinor: 0, fuelBasis: 'miles', runs: [], deadMilesCadMinor: 0, deadMilesPayCadMinor: 0 })
  it('splits the whole pay equally between two drivers', () => {
    const p = tripDriverPay([leg('loaded', 100_000), leg('empty', 20_000)], [{ number: '7123', driverPay: null }], 2, 200)
    expect(p).toMatchObject({ totalCadMinor: 120_000, teamTrip: true, perDriverCadMinor: 60_000 })
  })
  it('has no split on a solo trip or when the pay is unknown', () => {
    expect(tripDriverPay([leg('loaded', 100_000)], [], 1, null).perDriverCadMinor).toBeNull()
    expect(tripDriverPay([leg('loaded', null)], [], 2, null).perDriverCadMinor).toBeNull()
  })
})

describe('auto-linking by exact trip number', () => {
  const link = (dispatchId: string, number: string, linkedBy: 'trip_number' | 'confirmed' = 'trip_number') => ({ dispatchId, number, linkedBy })

  it('adds a free dispatch whose number is on the envelope, written any way', () => {
    expect(relinkByNumber(['#7123', 'T 7124'], [], [{ id: 'd1', number: '7123' }, { id: 'd2', number: '7124' }, { id: 'd3', number: '7125' }])).toEqual({ add: ['d1', 'd2'], drop: [] })
  })

  it('drops a number link when the number is corrected off the envelope, and links the right one', () => {
    // The model read 7132; the office corrects it to 7123.
    expect(relinkByNumber(['7123'], [link('d-wrong', '7132')], [{ id: 'd-right', number: '7123' }])).toEqual({ add: ['d-right'], drop: ['d-wrong'] })
  })

  it('never touches a link a person confirmed, even with no matching number', () => {
    expect(relinkByNumber(['7123'], [link('d9', '6001', 'confirmed')], [])).toEqual({ add: [], drop: [] })
  })

  it('does not add a dispatch that is already linked', () => {
    expect(relinkByNumber(['7123'], [link('d1', '7123')], [{ id: 'd1', number: '7123' }])).toEqual({ add: [], drop: [] })
  })

  it('links a new dispatch to the one open envelope with its number, and to none when it is unclear', () => {
    const trips = [
      { id: 'a', tripNumbers: ['7123', '7124'], approved: false },
      { id: 'b', tripNumbers: ['7130'], approved: true },
      { id: 'c', tripNumbers: ['7140'], approved: false },
      { id: 'd', tripNumbers: ['#7140'], approved: false },
    ]
    expect(envelopeForDispatch('7124', trips)).toBe('a')
    expect(envelopeForDispatch('7130', trips)).toBeNull() // approved envelopes are locked
    expect(envelopeForDispatch('7140', trips)).toBeNull() // two envelopes carry it: a person picks
    expect(envelopeForDispatch('7999', trips)).toBeNull()
  })
})
