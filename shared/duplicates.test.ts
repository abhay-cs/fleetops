import { describe, expect, it } from 'vitest'
import { textSimilarity, tripDuplicates, workOrderDuplicates, type TripKey } from './duplicates'

const trip = (id: string, over: Partial<TripKey> = {}): TripKey => ({ id, tripNumbers: ['1795', '1821'], unit: '4307', startDate: '2026-02-01', endDate: '2026-02-03', odometerStartKm: 1234567, ...over })

describe('tripDuplicates', () => {
  it('finds the same envelope sent again', () => {
    const found = tripDuplicates(trip('b'), [trip('a')])
    expect(found).toEqual([{ id: 'a', reason: expect.stringContaining('1795, 1821') }])
  })
  it('ignores itself, other trucks and other dates', () => {
    expect(tripDuplicates(trip('a'), [trip('a')])).toEqual([])
    expect(tripDuplicates(trip('b'), [trip('a', { unit: '7102' })])).toEqual([])
    expect(tripDuplicates(trip('b'), [trip('a', { startDate: '2026-03-01', endDate: '2026-03-04', odometerStartKm: 1 })])).toEqual([])
  })
  it('catches a re-photographed sheet whose trip number was misread, by odometer', () => {
    const found = tripDuplicates(trip('b', { tripNumbers: ['6798'] }), [trip('a')])
    expect(found[0]?.reason).toContain('odometer')
  })
})

describe('workOrderDuplicates', () => {
  it('matches the same unit, date and work', () => {
    const a = { id: 'a', unit: '7118', date: '2026-10-02', lines: ['Replace drive tires x4', 'Balance'] }
    const b = { id: 'b', unit: '7118', date: '2026-10-02', lines: ['replace drive tires (4)'] }
    expect(workOrderDuplicates(b, [a]).map((x) => x.id)).toEqual(['a'])
    expect(workOrderDuplicates({ ...b, unit: '7119' }, [a])).toEqual([])
    expect(workOrderDuplicates({ ...b, lines: ['Oil change'] }, [a])).toEqual([])
  })
  it('scores word overlap', () => {
    expect(textSimilarity(['air dryer cartridge'], ['Air dryer cartridge'])).toBe(1)
    expect(textSimilarity([], ['x'])).toBe(0)
  })
})
