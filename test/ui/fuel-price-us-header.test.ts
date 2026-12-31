import { describe, expect, it } from 'vitest'
import { parseFuelPriceFile } from '../../shared/fuelPrices'

const TOP = `Petro-Canada Petro-Pass US Site Price ($/Gallon)\n(As of: 2026-10-26)\nAccount: 1\nProduct: ALL\n\n`
const ROW = 'CORP,6352,PETRO GADSDEN,AL,520712,"BIRMINGHAM, AL",615,DIESEL ULTRA LOW SULFUR,2026-10-26,00:00:00,5.5450,5.7990,0.2540,4.8990'
const STD = 'Loc Type,Store No,Travel Center,State,TChek Site ID,City/State,Rack ID,Product,Eff Date,Eff Time,Index Price,Retail Price,Savings,Def Price'

const prices = (text: string) => {
  const r = parseFuelPriceFile(text, 'us.csv')
  if (!r.ok) throw new Error(r.error)
  return r.file.quotes
}

describe('Petro-Pass US header', () => {
  it('reads the standard layout', () => {
    expect(prices(`${TOP}${STD}\n${ROW}\n`)[0]).toMatchObject({ storeNo: '6352', priceMicro: 5545000 })
  })
  it('ignores a "Loc Type, ALL" filter line before the table', () => {
    expect(prices(`${TOP}Loc Type,ALL\n${STD}\n${ROW}\n`)).toHaveLength(1)
  })
  it('accepts renamed columns, spacing and case', () => {
    const h = 'LOC TYPE,Store  Number,Travel Center,State,TChek Site ID,City/State,Rack ID,Product,Eff. Date,Eff Time,Index  Price,Retail Price,Savings,DEF Price'
    expect(prices(`${TOP}${h}\n${ROW}\n`)).toHaveLength(1)
  })
  it('joins a heading wrapped onto the next line', () => {
    const h = 'Loc Type,Store,Travel Center,State,TChek Site ID,City/State,Rack ID,Product,Eff Date,Eff Time,Index,Retail Price,Savings,Def Price'
    const wrapped = h.replace('Store,', '"Store\nNo",').replace('Index,', '"Index\nPrice",')
    expect(prices(`${TOP}${wrapped}\n${ROW}\n`)).toHaveLength(1)
    const twoRows = `Loc Type,Store,Travel Center,State,TChek Site ID,City/State,Rack ID,Product,Eff Date,Eff Time,Index,Retail Price,Savings,Def Price\n,No,,,,,,,,,Price,,,\n${ROW}\n`
    expect(prices(`${TOP}${twoRows}`)).toHaveLength(1)
  })
  it('works without a Product column when the preamble names one', () => {
    const h = 'Loc Type,Store No,Travel Center,State,City/State,Index Price'
    const q = prices(`${TOP.replace('Product: ALL', 'Product: DIESEL')}${h}\nCORP,6352,PETRO GADSDEN,AL,"X, AL",5.5450\n`)
    expect(q[0]?.product).toBe('DIESEL')
  })
  it('names the columns it saw when the table cannot be read', () => {
    const r = parseFuelPriceFile(`${TOP}Loc Type,Site,Price\nCORP,1,5\n`, 'us.csv')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('Loc Type | Site | Price')
  })

  it('reads Your Price as the card rate and leaves retail and savings on those columns', () => {
    const h = 'Loc Type,Store No,Travel Center,State,TChek Site ID,City/State,Rack ID,Product,Eff Date,Eff Time,Your Price,Retail Price,Savings,Def Price'
    const row = 'CORP,6352,PETRO GADSDEN,AL,520712,"BIRMINGHAM, AL",615,DIESEL ULTRA LOW SULFUR,2026-10-26,00:00:00,5.6780,6.0590,0.3810,4.8990'
    const r = parseFuelPriceFile(`${TOP}${h}\n${row}\n`, 'USTruckPriceReport_1000000003 (12).csv')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.file.network).toBe('petro_pass_us')
    expect(r.file.quotes[0]).toMatchObject({
      storeNo: '6352',
      priceMicro: 5_678_000,
      retailMicro: 6_059_000,
      savingsMicro: 381_000,
    })
  })

  it('reads an Excel-stripped US file with no title, using Eff Date as as-of', () => {
    const text = `Loc Type,Store No,Travel Center,State,TChek Site ID,City/State,Rack ID,Product,Eff Date,Eff Time,Your Price,Retail Price,Savings,Def Price
CORP,6352,PETRO GADSDEN,AL,520712,"BIRMINGHAM, AL",615,DIESEL ULTRA LOW SULFUR,2026-10-26,0:00:00,5.678,6.059,0.381,4.899
`
    const r = parseFuelPriceFile(text, 'USTruckPriceReport_1000000003 (14).csv')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.file.network).toBe('petro_pass_us')
    expect(r.file.asOf).toBe('2026-10-26')
    expect(r.file.quotes[0]).toMatchObject({ storeNo: '6352', priceMicro: 5_678_000 })
  })

  it('uses a date in the filename when the file has no As of or Eff Date', () => {
    const text = `Loc Type,Store No,Travel Center,State,Product,Your Price
CORP,1,PETRO,TX,DIESEL ULTRA LOW SULFUR,5.0000
`
    const r = parseFuelPriceFile(text, 'USTruckPriceReport_2026-10-26.csv')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.file.network).toBe('petro_pass_us')
    expect(r.file.asOf).toBe('2026-10-26')
    expect(r.file.quotes[0]?.priceMicro).toBe(5_000_000)
  })
})
