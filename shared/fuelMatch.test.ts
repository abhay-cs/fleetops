import { describe, expect, it } from 'vitest'
import { planFuelAttach, type AttachPurchase, type AttachTrip } from './fuelMatch'

const trip = (over: Partial<AttachTrip> = {}): AttachTrip => ({
  id: 't1',
  unitId: 'u1',
  trailerIds: ['r1'],
  startDate: '2026-10-05',
  endDate: '2026-10-08',
  lines: [
    { id: 'l1', kind: 'diesel', date: '2026-10-06', qty: 400, qtyUnit: 'L' },
    { id: 'l2', kind: 'diesel', date: '2026-10-07', qty: 100, qtyUnit: 'gal' },
    { id: 'l3', kind: 'reefer', date: '2026-10-06', qty: 80, qtyUnit: 'L' },
    { id: 'l4', kind: 'def', date: '2026-10-06', qty: 30, qtyUnit: 'L' },
  ],
  ...over,
})
let n = 0
const p = (over: Partial<AttachPurchase> = {}): AttachPurchase => ({
  id: `p${++n}`,
  unitId: 'u1',
  unitKind: 'truck',
  localDate: '2026-10-06',
  at: '2026-10-06T15:00:00.000Z',
  kind: 'diesel',
  litres: 400,
  netMinor: 90_000,
  station: '1 Main St',
  tripId: null,
  checkStatus: null,
  ...over,
})
const by = (rs: ReturnType<typeof planFuelAttach>) => Object.fromEntries(rs.map((r) => [r.purchaseId, r]))

describe('planFuelAttach', () => {
  it('attaches the truck’s purchases inside the trip dates and matches them to the paper lines', () => {
    const a = p({ litres: 401.5 }) // within 5% of 400 L
    const b = p({ localDate: '2026-10-07', at: '2026-10-07T15:00:00.000Z', litres: 378.5, netMinor: 80_000 }) // 100 gal = 378.54 L
    const r = by(planFuelAttach([trip()], [a, b]))
    expect(r[a.id]).toMatchObject({ tripId: 't1', lineId: 'l1', check: 'matched' })
    expect(r[b.id]).toMatchObject({ tripId: 't1', lineId: 'l2', check: 'matched' })
  })

  it('says a purchase has no line on the envelope, and leaves purchases outside the dates unattached', () => {
    const extra = p({ litres: 250, localDate: '2026-10-08', at: '2026-10-08T12:00:00.000Z' })
    const before = p({ localDate: '2026-10-04', at: '2026-10-04T12:00:00.000Z' })
    const r = by(planFuelAttach([trip()], [extra, before]))
    expect(r[extra.id]).toMatchObject({ tripId: 't1', lineId: null, check: 'no_trip_line' })
    expect(r[before.id]).toMatchObject({ tripId: null, check: null })
  })

  it('attaches reefer fuel through the trailer, DEF to DEF lines, and never gasoline', () => {
    const reefer = p({ unitId: 'r1', unitKind: 'trailer', litres: 80, netMinor: 15_000 })
    const def = p({ kind: 'def', litres: 30, netMinor: 4_000 })
    const gas = p({ kind: 'gasoline', litres: 50 })
    const r = by(planFuelAttach([trip()], [reefer, def, gas]))
    expect(r[reefer.id]).toMatchObject({ tripId: 't1', lineId: 'l3', check: 'matched' })
    expect(r[def.id]).toMatchObject({ tripId: 't1', lineId: 'l4', check: 'matched' })
    expect(r[gas.id]).toBeUndefined()
  })

  it('does not guess when a day falls inside two trips of the same truck', () => {
    const t2 = trip({ id: 't2', startDate: '2026-10-08', endDate: '2026-10-12', lines: [] })
    const both = p({ localDate: '2026-10-08', at: '2026-10-08T12:00:00.000Z', litres: 100 })
    const r = by(planFuelAttach([trip(), t2], [both]))
    expect(r[both.id]).toMatchObject({ tripId: null, check: null })
  })

  it('marks the second of two identical purchases within the hour as a duplicate', () => {
    const a = p({ litres: 400 })
    const b = p({ litres: 400, at: '2026-10-06T15:20:00.000Z' })
    const split = p({ litres: 190, netMinor: 41_000, at: '2026-10-06T15:03:00.000Z' }) // a real split fill is not a duplicate
    const r = by(planFuelAttach([trip()], [a, b, split]))
    expect(r[a.id]!.check).toBe('matched')
    expect(r[b.id]).toMatchObject({ tripId: 't1', check: 'duplicate', lineId: null })
    expect(r[split.id]!.check).toBe('no_trip_line')
  })

  it('detaches a purchase when the trip dates no longer cover it, and keeps a Samsara location result', () => {
    const moved = p({ tripId: 't1', checkStatus: 'matched', localDate: '2026-10-20', at: '2026-10-20T12:00:00.000Z' })
    const far = p({ tripId: 't1', checkStatus: 'far_from_truck', litres: 401 })
    const r = by(planFuelAttach([trip()], [moved, far]))
    expect(r[moved.id]).toMatchObject({ tripId: null, check: null })
    expect(r[far.id]).toMatchObject({ tripId: 't1', lineId: 'l1', check: 'far_from_truck' })
  })
})
