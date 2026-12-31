import { describe, expect, it } from 'vitest'
import { combinedConfidence, matchBest, normalize, REGIONS, sameTown, unitForRegion, type Candidate } from './match'

const units: Candidate[] = ['4307', '4309', '7101', '7102', 'R5024', 'R5001', 'R6001', '5020'].map((n) => ({ value: n, label: n, keys: n === '5020' ? ['5020', 'R5020'] : [n] }))
const drivers: Candidate[] = [
  { value: 'd1', label: 'Nathaniel Martin Reyes', keys: ['Nathaniel Martin Reyes'] },
  { value: 'd2', label: 'Harrison Martin', keys: ['Harrison Martin'] },
  { value: 'd3', label: 'Sebastian Martin', keys: ['Sebastian Martin'] },
  { value: 'd4', label: 'Harris Cole', keys: ['Harris Cole'] },
]

describe('normalize', () => {
  it('cleans codes and text', () => {
    expect(normalize('R-5004', 'code')).toBe('R5004')
    expect(normalize('1,234,560 km', 'code')).toBe('1234560')
    expect(normalize(' nathaniel  m. ', 'name')).toBe('NATHANIEL M')
  })
})

describe('matchBest: units', () => {
  it('finds the exact unit and scores it 1', () => {
    expect(matchBest('4307', units, 'code').best).toMatchObject({ candidate: { value: '4307' }, score: 1 })
  })
  it('recovers handwriting confusions with a lower score', () => {
    const r = matchBest('4301', units, 'code') // a 7 read as 1
    expect(r.best?.candidate.value).toBe('4307')
    expect(r.best!.score).toBeLessThan(1)
    expect(r.alternatives.map((a) => a.candidate.value)).toContain('4309')
  })
  it('reads a trailer with a dash or a mangled digit', () => {
    expect(matchBest('R-5024', units, 'code').best?.candidate.value).toBe('R5024')
    expect(matchBest('R502y', units, 'code').best?.candidate.value).toBe('R5024')
  })
  it('prefers the same number without its letter prefix over a changed digit', () => {
    const fleet: Candidate[] = ['R5004', '5024'].map((n) => ({ value: n, label: n, keys: [n] }))
    expect(matchBest('R5024', fleet, 'code').best).toMatchObject({ candidate: { value: '5024' }, score: 0.9 })
  })
  it('uses approved aliases as keys', () => {
    expect(matchBest('R5020', units, 'code').best).toMatchObject({ candidate: { value: '5020' }, score: 1 })
  })
  it('gives no guess for noise', () => {
    expect(matchBest('XQ', units, 'code').best).toBeNull()
    expect(matchBest('', units, 'code').best).toBeNull()
  })
})

describe('matchBest: drivers', () => {
  it('matches a partial name', () => {
    expect(matchBest('Nathaniel M', drivers, 'name').best?.candidate.value).toBe('d1')
    expect(matchBest('Nathaniel M Reyes', drivers, 'name').best?.candidate.value).toBe('d1')
  })
  it('matches a misread first letter', () => {
    expect(matchBest('MARRISON MARTIN', drivers, 'name').best?.candidate.value).toBe('d2')
  })
  it('keeps similar names apart', () => {
    expect(matchBest('Harris Martin', drivers, 'name').best?.candidate.value).not.toBe('d3')
    expect(matchBest('Sebastian', drivers, 'name').best?.candidate.value).toBe('d3')
  })
})

describe('regions and units', () => {
  it('matches codes and full names', () => {
    expect(matchBest('ND', REGIONS, 'code').best?.candidate.value).toBe('ND')
    expect(matchBest('PQ', REGIONS, 'code').best?.candidate.value).toBe('QC')
    expect(matchBest('Ontario', REGIONS, 'text').best?.candidate.value).toBe('ON')
  })
  it('picks L in Canada and gal in the US', () => {
    expect(unitForRegion('MB')).toBe('L')
    expect(unitForRegion('ND')).toBe('gal')
    expect(unitForRegion(null)).toBeNull()
  })
  it('combines model and match confidence', () => {
    expect(combinedConfidence(0.9, 0.8)).toBe(0.72)
    expect(combinedConfidence(0.9, null)).toBe(0.9)
    expect(combinedConfidence(null, null)).toBeNull()
  })
})

describe('town names', () => {
  it('treats Saint / St., Sainte / Ste., Mount / Mt., Fort / Ft. as the same town', () => {
    expect(sameTown('Saint Malo', 'St. Malo')).toBe(true)
    expect(sameTown('ST MALO', 'st malo')).toBe(true)
    expect(sameTown('Sainte-Anne', 'Ste. Anne')).toBe(true)
    expect(sameTown('Saint-Pierre-Jolys', 'St Pierre Jolys')).toBe(true)
    expect(sameTown('Mount Vernon', 'Mt. Vernon')).toBe(true)
    expect(sameTown('Fort Frances', 'Ft Frances')).toBe(true)
    expect(sameTown('Saint-Jérôme', 'St Jerome')).toBe(true)
  })
  it('still tells different towns apart, and never matches a blank', () => {
    expect(sameTown('St. Adolphe', 'St. Malo')).toBe(false)
    expect(sameTown('Steinbach', 'St. Einbach')).toBe(false)
    expect(sameTown('', '')).toBe(false)
    expect(sameTown(null, 'St. Malo')).toBe(false)
  })
})
