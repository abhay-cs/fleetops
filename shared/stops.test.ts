import { describe, expect, it } from 'vitest'
import { insideLane, orderPlaces, planTripStops, stopsText, tripFit, type TripOrderPlaces } from './stops'
import type { Location } from './types'

const P = (id: string, lat: number, lon: number): Location => ({ id, label: null, address: '', city: id, region: '', country: 'CA', lat, lon })
const SaintHubert = P('Saint-Hubert', 45.5, -73.42)
const Laval = P('Laval', 45.57, -73.69)
const Ottawa = P('Ottawa', 45.42, -75.7)
const ThunderBay = P('Thunder Bay', 48.38, -89.25)
const Winnipeg = P('Winnipeg', 49.9, -97.14)
const Regina = P('Regina', 50.45, -104.61)
const Brandon = P('Brandon', 49.85, -99.95)

const order = (id: string, places: Location[], kinds?: ('pick' | 'drop')[]): TripOrderPlaces => ({
  id,
  number: id,
  places: places.map((location, i) => ({ kind: kinds?.[i] ?? (i === places.length - 1 ? 'drop' : 'pick'), location })),
})
const cities = (r: ReturnType<typeof planTripStops>) => stopsText(r.stops.map((s) => s.location))

describe('planTripStops', () => {
  it('a plain A → B trip has just its two ends', () => {
    const r = planTripStops({ from: SaintHubert, to: Winnipeg }, [order('6330', [SaintHubert, Winnipeg])])
    expect(cities(r)).toBe('Saint-Hubert → Winnipeg')
    expect(r.stops[0]!.events).toEqual([{ kind: 'pick', orderId: '6330', orderNumber: '6330' }])
    expect(r.stops[1]!.events).toEqual([{ kind: 'drop', orderId: '6330', orderNumber: '6330' }])
    expect(r.leftOff).toEqual([])
  })

  it('a full-lane trip carries every stop of its order, in the order’s order', () => {
    const o = order('1', [SaintHubert, Ottawa, ThunderBay, Winnipeg], ['pick', 'drop', 'pick', 'drop'])
    const r = planTripStops({ from: SaintHubert, to: Winnipeg }, [o])
    expect(cities(r)).toBe('Saint-Hubert → Ottawa → Thunder Bay → Winnipeg')
    expect(r.stops[1]!.events[0]!.kind).toBe('drop')
  })

  it('a relay trip takes the stretch of the order it runs', () => {
    const o = order('1', [SaintHubert, Ottawa, ThunderBay, Winnipeg])
    expect(cities(planTripStops({ from: SaintHubert, to: ThunderBay }, [o]))).toBe('Saint-Hubert → Ottawa → Thunder Bay')
  })

  it('LTL: a second order picked up on the way is put where it adds the fewest km; past the end is left off', () => {
    const r = planTripStops({ from: SaintHubert, to: Winnipeg }, [order('6330', [SaintHubert, Winnipeg]), order('6318', [Laval, Regina])])
    expect(cities(r)).toBe('Saint-Hubert → Laval → Winnipeg')
    expect(r.stops[1]!.events).toEqual([{ kind: 'pick', orderId: '6318', orderNumber: '6318' }])
    expect(r.leftOff.map((x) => x.location.city)).toEqual(['Regina'])
  })

  it('a second order on the same lane adds events, no stops', () => {
    const r = planTripStops({ from: SaintHubert, to: Winnipeg }, [order('a', [SaintHubert, Winnipeg]), order('b', [SaintHubert, Winnipeg])])
    expect(r.stops).toHaveLength(2)
    expect(r.stops[0]!.events.map((e) => e.orderId)).toEqual(['a', 'b'])
    expect(r.stops[1]!.events.map((e) => e.orderId)).toEqual(['a', 'b'])
  })

  it('keeps each order’s own order even when the other way is shorter', () => {
    // Drop at Thunder Bay before the pick-up at Ottawa: odd, but it is what the order says.
    const o = order('1', [SaintHubert, ThunderBay, Ottawa, Winnipeg], ['pick', 'drop', 'pick', 'drop'])
    expect(cities(planTripStops({ from: SaintHubert, to: Winnipeg }, [o]))).toBe('Saint-Hubert → Thunder Bay → Ottawa → Winnipeg')
  })
})

describe('insideLane', () => {
  it('is true on the way, false past the end', () => {
    expect(insideLane(SaintHubert, Winnipeg, ThunderBay)).toBe(true)
    expect(insideLane(SaintHubert, Winnipeg, Regina)).toBe(false)
    expect(insideLane(SaintHubert, Regina, Brandon)).toBe(true)
  })
})

describe('tripFit', () => {
  const o = (places: Location[], pickupOn = '2026-12-01', deliveryOn: string | null = '2026-12-04') => ({ places: orderPlaces({ origin: places[0]!, destination: places[places.length - 1]!, stops: places.slice(1, -1).map((location) => ({ kind: 'pick' as const, location })) }), pickupOn, deliveryOn })
  const t = (stops: Location[], pickupOn = '2026-12-02', deliveryOn: string | null = '2026-12-03') => ({ stops, pickupOn, deliveryOn })

  it('same lane and dates is the best fit', () => {
    const f = tripFit(o([SaintHubert, Winnipeg]), t([SaintHubert, Winnipeg]), [SaintHubert, Winnipeg])
    expect(f).toMatchObject({ why: 'Goes Saint-Hubert → Winnipeg, same dates', good: true, score: 4, extraKm: 0 })
  })
  it('same lane on other dates is weak', () => {
    expect(tripFit(o([SaintHubert, Winnipeg], '2026-12-10', null), t([SaintHubert, Winnipeg]), [SaintHubert, Winnipeg])).toMatchObject({ good: false, score: 1 })
  })
  it('a pick-up on the way says so, with the extra km', () => {
    const f = tripFit(o([Laval, Regina]), t([SaintHubert, Winnipeg]), [SaintHubert, Laval, Winnipeg])
    expect(f.why).toBe('Passes Laval, same dates')
    expect(f.good).toBe(true)
    expect(f.extraKm).toBeGreaterThan(0)
    expect(f.extraKm).toBeLessThan(40)
  })
  it('anything else is a different lane', () => {
    expect(tripFit(o([Regina, Brandon]), t([SaintHubert, Ottawa]), [SaintHubert, Ottawa])).toMatchObject({ why: 'Different lane', score: 0, good: false })
  })
})
