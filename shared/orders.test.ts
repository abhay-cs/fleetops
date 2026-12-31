import { describe, expect, it } from 'vitest'
import { customerSplit, orderMoney, orderNumberProblem, orderStatus, orderTrip, routeGaps, sharesProblem, tripMoneyBlock, tripShares, type OrderTripInputs } from './orders'
import type { Dispatch, DispatchActual, Location, Money, OrderCustomer } from './types'

const cad = (minor: number): Money => ({ amountOriginalMinor: minor, currencyOriginal: 'CAD', currencySource: 'explicit', amountCadMinor: minor, fxRateMicro: 1_000_000, fxRateDate: null, fxProvisional: false })
const usd = (minor: number, rateMicro = 1_385_000): Money => ({ amountOriginalMinor: minor, currencyOriginal: 'USD', currencySource: 'explicit', amountCadMinor: Math.round((minor * rateMicro) / 1_000_000), fxRateMicro: rateMicro, fxRateDate: '2026-10-20', fxProvisional: false })
const place = (id: string): Location => ({ id, label: null, address: '', city: id, region: '', country: 'CA', lat: 0, lon: 0 })
const customer = (id: string, rate: Money): OrderCustomer => ({ id, customer: { id, name: id }, pricing: { type: 'flat', unitPriceMinor: rate.amountOriginalMinor!, quantity: 1 }, rate })

function dispatch(id: string, from: string, to: string, over: Partial<Dispatch> = {}): Dispatch {
  return {
    id, number: id, customer: { id: 'c', name: 'c' }, origin: place(from), destination: place(to), port: null, plannedKm: 1000, rate: cad(0),
    pricing: { type: 'flat', unitPriceMinor: 0, quantity: 1 }, driver: null, driverPay: null, unit: null, pickupOn: '2026-10-20', deliveryOn: null,
    tripSheetIds: [], actual: null, createdBy: 'x', createdAt: '', updatedBy: 'x', updatedAt: '', ...over,
  }
}
const actual = (over: Partial<DispatchActual> = {}): DispatchActual => ({ tripId: 't', tripLabel: 'Trip', reviewStatus: 'approved', documentId: null, miles: 1, fuelCadMinor: 151_240, tollsOtherCadMinor: 4_800, deadMilesCadMinor: null, deadMilesPayCadMinor: null, marginCadMinor: 0, ...over })
const inputs = (d: Dispatch, over: Partial<OrderTripInputs> = {}): OrderTripInputs => ({ dispatch: d, position: 0, shareBp: null, shareCadMinor: 0, allShares: [0], myIndex: 0, charges: [], ownerOperator: false, otherOrders: [], ...over })

describe('tripShares', () => {
  it('shares the price by planned miles and adds back to the cent', () => {
    const parts = tripShares(600_050, [{ shareBp: null, plannedKm: 2269 }, { shareBp: null, plannedKm: 1320 }])
    expect(parts[0]! + parts[1]!).toBe(600_050)
    expect(parts[0]!).toBeGreaterThan(parts[1]!)
  })
  it('takes typed shares first and the rest by miles', () => {
    expect(tripShares(100_000, [{ shareBp: 6000, plannedKm: 10 }, { shareBp: null, plannedKm: 999 }])).toEqual([60_000, 40_000])
  })
  it('one trip gets the whole price', () => {
    expect(tripShares(123_457, [{ shareBp: null, plannedKm: null }])).toEqual([123_457])
  })
  it('shares equally when no trip has a distance', () => {
    expect(tripShares(100, [{ shareBp: null, plannedKm: null }, { shareBp: null, plannedKm: null }, { shareBp: null, plannedKm: null }])).toEqual([34, 33, 33])
  })
  it('refuses typed shares over 100%', () => {
    expect(sharesProblem([{ shareBp: 6000 }, { shareBp: 5000 }])).toMatch(/more than the whole price/)
    expect(sharesProblem([{ shareBp: 6000 }, { shareBp: null }])).toBeNull()
  })
})

describe('tripMoneyBlock', () => {
  it('keeps the customer block exactly for the only trip of a one-customer order', () => {
    const c = customer('a', usd(130_000))
    const block = tripMoneyBlock({ orders: [{ customers: [c], tripCount: 1, shareCadMinor: c.rate.amountCadMinor, links: [{ shareBp: null, plannedKm: 1 }], index: 0 }], extraMoneyCadMinor: 0 })
    expect(block.rate).toEqual(c.rate)
  })
  it('writes the CAD share when customers pay in different currencies', () => {
    const cs = [customer('a', cad(420_000)), customer('b', usd(130_000))]
    const block = tripMoneyBlock({ orders: [{ customers: cs, tripCount: 2, shareCadMinor: 379_404, links: [{ shareBp: null, plannedKm: 2269 }, { shareBp: null, plannedKm: 1320 }], index: 0 }], extraMoneyCadMinor: 0 })
    expect(block.rate).toMatchObject({ currencyOriginal: 'CAD', amountCadMinor: 379_404, amountOriginalMinor: 379_404 })
  })
  it('keeps USD when every customer pays USD', () => {
    const cs = [customer('a', usd(100_000))]
    const links = [{ shareBp: 5000, plannedKm: 1 }, { shareBp: null, plannedKm: 1 }]
    const block = tripMoneyBlock({ orders: [{ customers: cs, tripCount: 2, shareCadMinor: 69_250, links, index: 0 }], extraMoneyCadMinor: 0 })
    expect(block.rate).toMatchObject({ currencyOriginal: 'USD', amountOriginalMinor: 50_000, amountCadMinor: 69_250 })
  })
  it('adds extra money to the CAD total', () => {
    const cs = [customer('a', cad(100_000))]
    const block = tripMoneyBlock({ orders: [{ customers: cs, tripCount: 1, shareCadMinor: 100_000, links: [{ shareBp: null, plannedKm: 1 }], index: 0 }], extraMoneyCadMinor: 5_000 })
    expect(block.rate.amountCadMinor).toBe(105_000)
  })
})

describe('orderTrip / orderMoney / customerSplit', () => {
  const t1 = dispatch('7123', 'mtl', 'wpg', { driverPay: { type: 'per_mile', unitPriceMinor: 60, quantity: 1410, totalMinor: 84_600 }, actual: actual() })
  const t2 = dispatch('7131', 'wpg', 'edm', { plannedKm: 1320, driverPay: { type: 'flat', unitPriceMinor: 135_000, quantity: 1, totalMinor: 135_000 } })
  const customers = [customer('prairie', cad(420_000)), customer('northline', usd(130_000))]

  it('uses the card fuel once the sheet is in and an estimate before', () => {
    const a = orderTrip(inputs(t1, { shareCadMinor: 379_404 }), 50)
    expect(a.fuelSource).toBe('card')
    expect(a.costCadMinor).toBe(84_600 + 151_240 + 4_800)
    const b = orderTrip(inputs(t2, { shareCadMinor: 220_646 }), 50)
    expect(b.fuelSource).toBe('estimate')
    expect(b.fuelCadMinor).toBe(1320 * 50)
  })

  it('shares a trip carrying two orders by each order’s share', () => {
    const mine = orderTrip(inputs(t1, { shareCadMinor: 300_000, allShares: [300_000, 100_000], myIndex: 0 }), null)
    const theirs = orderTrip(inputs(t1, { shareCadMinor: 100_000, allShares: [300_000, 100_000], myIndex: 1 }), null)
    expect(mine.costCadMinor + theirs.costCadMinor).toBe(84_600 + 151_240 + 4_800)
    expect(mine.driverPayCadMinor).toBe(63_450)
  })

  it('adds up the order and shares costs between customers to the cent', () => {
    const trips = [orderTrip(inputs(t1, { shareCadMinor: 379_404 }), null), orderTrip(inputs(t2, { shareCadMinor: 220_646, position: 1 }), null)]
    const money = orderMoney(customers, trips)
    expect(money.priceCadMinor).toBe(600_050)
    expect(money.costCadMinor).toBe(84_600 + 151_240 + 4_800 + 135_000)
    expect(money.marginCadMinor).toBe(600_050 - money.costCadMinor)
    expect(money.final).toBe(false)
    const split = customerSplit(customers, money)
    expect(split[0]!.costShareCadMinor + split[1]!.costShareCadMinor).toBe(money.costCadMinor)
    expect(split[0]!.marginCadMinor! + split[1]!.marginCadMinor!).toBe(money.marginCadMinor)
  })

  it('works the status out from the sheets', () => {
    expect(orderStatus([])).toBe('needs_trip')
    expect(orderStatus([{ dispatch: t2 }])).toBe('planned')
    expect(orderStatus([{ dispatch: t1 }, { dispatch: t2 }])).toBe('moving')
    expect(orderStatus([{ dispatch: t1 }])).toBe('final')
    expect(orderStatus([{ dispatch: { ...t1, actual: actual({ reviewStatus: 'needs_review' }) } }])).toBe('sheets_in')
  })

  it('finds gaps in the route', () => {
    const t3 = dispatch('7140', 'cgy', 'edm')
    expect(routeGaps([{ dispatch: t1 }, { dispatch: t2 }])).toEqual([])
    expect(routeGaps([{ dispatch: t1 }, { dispatch: t3 }])).toMatchObject([{ afterDispatchId: '7123', from: { id: 'wpg' }, to: { id: 'cgy' } }])
  })
})

describe('orderNumberProblem', () => {
  it('needs a TMS-style number', () => {
    expect(orderNumberProblem('')).toMatch(/Enter/)
    expect(orderNumberProblem('89129')).toBeNull()
    expect(orderNumberProblem('HK-89129')).toBeNull()
    expect(orderNumberProblem('89 129')).toMatch(/letters, digits/)
  })
})
