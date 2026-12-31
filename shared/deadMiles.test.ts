import { describe, expect, it } from 'vitest'
import { deadMilesCost, deadRuns, explainEmpty, truckOrder, worthShowing, type ChainTrip } from './deadMiles'

const t = (id: string, originId: string, destinationId: string, pickupOn: string, deliveryOn: string | null = null, seq = Number(id)): ChainTrip => ({ id, seq, originId, destinationId, pickupOn, deliveryOn })

describe('deadRuns', () => {
  it('Winnipeg → Regina then Saskatoon → Calgary: Regina → Saskatoon, on the second trip', () => {
    expect(deadRuns([t('2', 'sask', 'cgy', '2026-12-15'), t('1', 'wpg', 'reg', '2026-12-13', '2026-12-14')])).toEqual([{ dispatchId: '2', prevDispatchId: '1', fromId: 'reg', toId: 'sask' }])
  })
  it('nothing when the next load starts where the last one ended, or there is no earlier trip', () => {
    expect(deadRuns([t('1', 'wpg', 'reg', '2026-12-13'), t('2', 'reg', 'wpg', '2026-12-15')])).toEqual([])
    expect(deadRuns([t('1', 'wpg', 'reg', '2026-12-13')])).toEqual([])
    expect(deadRuns([])).toEqual([])
  })
  it('14 days idle still counts, 15 does not', () => {
    expect(deadRuns([t('1', 'wpg', 'reg', '2026-12-01'), t('2', 'sask', 'cgy', '2026-12-15')])).toHaveLength(1)
    expect(deadRuns([t('1', 'wpg', 'reg', '2026-12-01'), t('2', 'sask', 'cgy', '2026-12-16')])).toEqual([])
  })
  it('overlapping dates add nothing; the trip after them follows the one that ended last', () => {
    const runs = deadRuns([t('1', 'wpg', 'reg', '2026-12-01', '2026-12-10'), t('2', 'sask', 'cgy', '2026-12-03', '2026-12-04'), t('3', 'edm', 'wpg', '2026-12-11')])
    expect(runs).toEqual([{ dispatchId: '3', prevDispatchId: '1', fromId: 'reg', toId: 'edm' }])
  })
  it('same-day trips chain where one ends and the other starts, whatever their numbers', () => {
    const trips = [t('5', 'yard', 'shop', '2026-12-02'), t('6', 'wpg', 'yard', '2026-12-02')]
    expect(truckOrder(trips).map((x) => x.id)).toEqual(['6', '5'])
    expect(deadRuns(trips)).toEqual([])
  })
  it('same-day trips that go round in a circle still all come out once', () => {
    expect(truckOrder([t('1', 'a', 'b', '2026-12-02'), t('2', 'b', 'a', '2026-12-02')]).map((x) => x.id)).toEqual(['1', '2'])
  })
})

describe('amounts', () => {
  it('under 10 miles is not worth a line', () => {
    expect(worthShowing(16)).toBe(false)
    expect(worthShowing(16.2)).toBe(true)
  })
  it('fuel per km, driver pay per whole mile; unknown stays unknown', () => {
    expect(deadMilesCost(259, 55, 60)).toEqual({ fuelCadMinor: 14_245, driverPayCadMinor: 161 * 60 })
    expect(deadMilesCost(259, null, null)).toEqual({ fuelCadMinor: null, driverPayCadMinor: null })
  })
  it('planned runs never explain more than the odometer shows', () => {
    const run = { from: 'Regina', to: 'Saskatoon', miles: 161 }
    expect(explainEmpty(185, [run])).toEqual({ runs: [run], otherMiles: 24 })
    expect(explainEmpty(100, [run, { ...run, miles: 50 }])).toEqual({ runs: [{ ...run, miles: 100 }], otherMiles: 0 })
    expect(explainEmpty(0, [run])).toEqual({ runs: [], otherMiles: 0 })
    // A few leftover miles are not that drive.
    expect(explainEmpty(12, [run])).toEqual({ runs: [], otherMiles: 12 })
  })
})
