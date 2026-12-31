import { describe, expect, it } from 'vitest'
import { groupBySupplier, linesTotalMinor, partsFromWorkOrder } from './poFromWorkOrder'

const wo = (lines: [string, string][], repairsText: string | null = null) => ({ lines: lines.map(([task, partsUsed]) => ({ task, partsUsed })), inspection: null, repairsText })

describe('partsFromWorkOrder', () => {
  it('reads parts per repair line, with quantities and part numbers', () => {
    const parts = partsFromWorkOrder(wo([
      ['Replace cab airbags', '10000001 x2'],
      ['Oil and filter change', '38 L 15W-40, LF9009 filter'],
      ['Replace drive tires', '4 × 11R22.5 drive'],
      ['Adjust brakes', ''],
      ['Wipers', '2 × 22" blades'],
    ]))
    expect(parts).toEqual([
      { partNumber: '10000001', description: null, quantity: 2, task: 'Replace cab airbags' },
      { partNumber: '15W-40', description: '(38 L)', quantity: 38, task: 'Oil and filter change' },
      { partNumber: 'LF9009', description: 'filter', quantity: 1, task: 'Oil and filter change' },
      { partNumber: '11R22.5', description: 'drive', quantity: 4, task: 'Replace drive tires' },
      { partNumber: null, description: '22" blades', quantity: 2, task: 'Wipers' },
    ])
  })
  it('finds "part no" mentions in Excel-style text when there are no lines', () => {
    const parts = partsFromWorkOrder(wo([], 'Replace RFD, LFD, LRD airbags *3 part no. 566.ER 9759*3 ,Fix both mud flaps, Replace drift lock sensor part no- 0010000003, adjust brakes'))
    expect(parts).toEqual([
      { partNumber: '566.ER 9759', description: 'LRD airbags *3', quantity: 3, task: 'LRD airbags *3' },
      { partNumber: '0010000003', description: 'Replace drift lock sensor', quantity: 1, task: 'Replace drift lock sensor' },
    ])
  })
  it('reads the Parts used field first', () => {
    expect(partsFromWorkOrder({ ...wo([]), repairsText: 'part no- 999', partsUsed: '10000001 x2, ABC1234' })).toEqual([
      { partNumber: '10000001', description: null, quantity: 2, task: null },
      { partNumber: 'ABC1234', description: null, quantity: 1, task: null },
    ])
  })
  it('returns nothing for a labour-only job', () => {
    expect(partsFromWorkOrder(wo([['Inside washed', '']], 'inside washed'))).toEqual([])
  })
})

describe('groupBySupplier', () => {
  const row = (vendor: string, partNumber: string, include = true) => ({ include, vendor, partNumber, description: null, quantity: 1 })
  it('makes one group per supplier however it was typed, unpicked last, skips unticked rows', () => {
    const groups = groupBySupplier([row('Keystone', '10000001'), row('', 'X1'), row('Summit', 'ABC1234'), row(' keystone ', '10000002'), row('Summit', '10005', false)])
    expect(groups.map((g) => [g.vendor, g.lines.map((l) => l.partNumber)])).toEqual([
      ['Keystone', ['10000001', '10000002']],
      ['Summit', ['ABC1234']],
      ['', ['X1']],
    ])
  })
})

describe('linesTotalMinor', () => {
  it('adds qty × price once every line is priced', () => {
    expect(linesTotalMinor([{ quantity: 2, unitPriceMinor: 20_600 }, { quantity: 1, unitPriceMinor: 9_650 }])).toBe(50_850)
    expect(linesTotalMinor([{ quantity: 2, unitPriceMinor: 20_600 }, { quantity: 1, unitPriceMinor: null }])).toBeNull()
  })
})
