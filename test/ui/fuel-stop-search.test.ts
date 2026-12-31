import { describe, expect, it } from 'vitest'
import { searchFuelStops, type FuelPriceNetwork } from '../../shared/fuelPrices'

const stop = (name: string, region: string, more: { city?: string; storeNo?: string; network?: FuelPriceNetwork; product?: string } = {}) => ({
  name,
  region,
  city: more.city ?? null,
  storeNo: more.storeNo ?? null,
  locType: null,
  product: more.product ?? 'DIESEL',
  note: null,
  network: more.network ?? 'petro_pass_us',
})

const STOPS = [
  stop('PETRO FARGO', 'ND', { city: 'FARGO, ND', storeNo: '6352' }),
  stop('PILOT BISMARCK', 'ND', { city: 'BISMARCK, ND', storeNo: '412' }),
  stop('GRAND FORKS TRAVEL', 'MN', { city: 'GRAND FORKS, MN', storeNo: '7001' }),
  stop('SUNDRE', 'AB', { network: 'petro_pass_ca' }),
  stop('WINNIPEG-MARION ST', 'MB', { network: 'petro_pass_ca' }),
  stop('KENORA STOP ON HWY 17', 'ON', { network: 'petro_pass_ca' }),
  stop('BRANDON KEYSTONE', 'BRANDON, MB', { network: 'cardlock' }),
]
const names = (q: string, rows = STOPS) => searchFuelStops(rows, q).map((s) => s.name)

describe('fuel stop search', () => {
  it('a state code matches that state only, any case', () => {
    expect(names('ND')).toEqual(['PETRO FARGO', 'PILOT BISMARCK'])
    expect(names('nd')).toEqual(['PETRO FARGO', 'PILOT BISMARCK'])
  })
  it('a full name is the same as its code', () => {
    expect(names('North Dakota')).toEqual(['PETRO FARGO', 'PILOT BISMARCK'])
    expect(names('manitoba')).toEqual(['WINNIPEG-MARION ST'])
  })
  it('a code next to a word narrows to that word in that state', () => {
    expect(names('ND fargo')).toEqual(['PETRO FARGO'])
    expect(names('pilot, nd')).toEqual(['PILOT BISMARCK'])
  })
  it('several regions widen', () => {
    expect(names('MB AB')).toEqual(['SUNDRE', 'WINNIPEG-MARION ST'])
  })
  it('other words still match anywhere, as before', () => {
    expect(names('grand')).toEqual(['GRAND FORKS TRAVEL'])
    expect(names('marion')).toEqual(['WINNIPEG-MARION ST'])
    expect(names('7001')).toEqual(['GRAND FORKS TRAVEL'])
    expect(names('cardlock')).toEqual(['BRANDON KEYSTONE'])
  })
  it('a code finds nothing when the list has no stops there', () => {
    expect(names('TX')).toEqual([])
  })
  it('ON alone is Ontario; next to words it is Ontario only if the list has Ontario stops', () => {
    expect(names('ON')).toEqual(['KENORA STOP ON HWY 17'])
    expect(names('kenora on')).toEqual(['KENORA STOP ON HWY 17'])
    const usOnly = STOPS.filter((s) => s.network === 'petro_pass_us')
    const us = [...usOnly, stop('STOP ON MAIN', 'ND')]
    expect(names('stop on', us)).toEqual(['STOP ON MAIN'])
    expect(names('pilot on', us)).toEqual([])
  })
  it('a code never matches inside a Cardlock town name', () => {
    expect(names('LA', [stop('LAC LA BICHE CARDLOCK', 'LAC LA BICHE', { network: 'cardlock' })])).toEqual([])
    expect(names('lac la', [stop('LAC LA BICHE CARDLOCK', 'LAC LA BICHE', { network: 'cardlock' })])).toEqual(['LAC LA BICHE CARDLOCK'])
  })
  it('blank search shows everything', () => {
    expect(names('  ')).toHaveLength(STOPS.length)
  })
})
