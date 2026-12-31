import { describe, expect, it } from 'vitest'
import { cleanVin, normalizeOwnership, vinProblem, vinYearProblem } from './unitImport'

// Made-up VINs: 1ZZEX0001P0000001 has a valid check digit, and its 10th character (P) means model year 2023.
describe('unit list cells', () => {
  it('normalises ownership spellings', () => {
    expect(['Owned ', 'operator ', 'Leased', ''].map(normalizeOwnership)).toEqual(['owned', 'owner_operator', 'leased', null])
  })
  it('checks VINs', () => {
    expect(vinProblem(cleanVin('1ZZEX0001P\n0000001'))).toBeNull()
    expect(vinProblem('1ZZEX0001P000000')).toMatch(/16 characters/)
    expect(vinProblem('1ZZEX0002P0000001')).toMatch(/check digit/)
  })
  it('matches the 10th character to the model year', () => {
    expect(vinYearProblem('1ZZEX0001P0000001', 2023)).toBeNull()
    expect(vinYearProblem('1ZZEX0001P0000001', 2024)).toBe('Model year 2024, but the VIN says 2023.')
  })
})
