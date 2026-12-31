import { describe, expect, it } from 'vitest'
import { localToUtc, parsePurchaseRows, type Cell } from './fuelPurchases'

// Made-up rows in the layout of the real weekly file: a title block, a header row whose cells contain line breaks, a
// blank spacer column, and an unlabelled totals row at the bottom.
const HEADER: Cell[] = ['Card #', 'Date', '', 'Time', 'Location', 'City', 'Prov', 'Product', 'Quantity\n/Volume', 'Gross\nAmount $', 'Discount', 'Net\nAmount $', 'FET', 'PFT', 'FCT', 'Urban', 'GST/HST', 'PST', 'Odometer', 'Misc', 'Driver Name 1', 'Driver Name 2']
const row = (card: string, date: string, time: string, station: string, city: string, prov: string, product: string, qty: number, amount: number, gst: number, pst = 0, extra: Cell[] = []): Cell[] =>
  [card, date, null, time, station, city, prov, product, qty, amount, 0, amount, 0, 0.09, 0, 0, gst, pst, ...extra]

const TITLE: Cell[][] = [[], ['Purchases Based on Statement Period 14-Oct-2026'], [], ['Account: 1000000001 - EXAMPLE TRANSPORT LTD'], [], []]
const A = row('0003', '2026/10/08', '13:09', '1 Main St', 'THUNDER BAY', 'ON', 'DIESEL', 200, 480.5, 55.29)
const B = row('0003', '2026/10/07', '17:15', '2 Prairie Rd', 'WINNIPEG', 'MB', 'DEF BULK', 40, 60, 2.86)
const C = row('0017', '2026/10/09', '09:30', '3 Hwy 1', 'CALGARY', 'AB', 'REGULAR GASOLINE', 50, 90.25, 4.3, 0, ['0000001', '1'])
const TOTALS: Cell[] = [null, null, null, null, null, null, null, null, 290, 630.75, 0, 630.75]

function parse(rows: Cell[][]) {
  const r = parsePurchaseRows(rows)
  if (!r.ok) throw new Error(r.error)
  return r.file
}

describe('localToUtc', () => {
  it('reads station-local time through daylight saving', () => {
    expect(localToUtc('2026-10-08', '13:09', 'America/Toronto')).toBe('2026-10-08T17:09:00.000Z') // EDT, UTC-4
    expect(localToUtc('2026-10-07', '17:15', 'America/Winnipeg')).toBe('2026-10-07T22:15:00.000Z') // CDT, UTC-5
    expect(localToUtc('2026-01-15', '08:00', 'America/Winnipeg')).toBe('2026-01-15T14:00:00.000Z') // CST, UTC-6 (Manitoba stays on UTC-5 from 2026-10-31)
    expect(localToUtc('2026-10-09', '09:30', 'America/Regina')).toBe('2026-10-09T15:30:00.000Z') // Saskatchewan has no daylight saving
  })
})

describe('parsePurchaseRows', () => {
  it('reads the title block, headers with line breaks, and the purchases', () => {
    const f = parse([...TITLE, HEADER, A, B, C, TOTALS])
    expect(f.account).toBe('1000000001')
    expect(f.statementDate).toBe('2026-10-14')
    expect(f.purchases).toHaveLength(3)
    expect(f.periodFrom).toBe('2026-10-07')
    expect(f.periodTo).toBe('2026-10-09')
    expect(f.purchases[0]).toMatchObject({ card: '0003', localDate: '2026-10-08', localTime: '13:09', purchasedAt: '2026-10-08T17:09:00.000Z', station: '1 Main St', city: 'THUNDER BAY', region: 'ON', country: 'CA', kind: 'diesel', litres: 200, netMinor: 48050, gstMinor: 5529 })
    expect(f.purchases[1]).toMatchObject({ kind: 'def', litres: 40 })
    expect(f.purchases[2]).toMatchObject({ kind: 'gasoline', odometerRaw: '0000001', miscRaw: '1' })
  })

  it('keeps the card as printed, leading zeros included', () => {
    expect(parse([HEADER, A]).purchases[0]!.card).toBe('0003')
    expect(parse([HEADER, row('7', '2026/10/08', '13:09', 'x', 'y', 'ON', 'DIESEL', 1, 1, 0)]).purchases[0]!.card).toBe('7')
  })

  it('stops at the totals row and checks it against the purchases', () => {
    expect(parse([HEADER, A, B, C, TOTALS]).problems).toEqual([])
    const off = parse([HEADER, A, B, C, [...TOTALS.slice(0, 8), 290, 700, 0, 700]])
    expect(off.problems[0]).toMatch(/totals/)
    expect(off.purchases).toHaveLength(3)
  })

  it('skips a row it cannot read and says so', () => {
    const f = parse([HEADER, A, row('0004', 'not a date', '10:00', 'x', 'y', 'MB', 'DIESEL', 5, 5, 0)])
    expect(f.purchases).toHaveLength(1)
    expect(f.problems[0]).toMatch(/Row 3 .*date/)
  })

  it('gives two identical fills in one file different keys, and the same keys again on a second parse', () => {
    const f = parse([HEADER, A, A])
    expect(f.purchases[0]!.dedupeKey).not.toBe(f.purchases[1]!.dedupeKey)
    expect(parse([HEADER, A]).purchases[0]!.dedupeKey).toBe(f.purchases[0]!.dedupeKey)
  })

  it('reads a US state as US, and a region with no known time zone as assumed', () => {
    const f = parse([HEADER, row('0004', '2026/10/08', '10:00', 'x', 'FARGO', 'ND', 'DIESEL', 100, 300, 0), row('0004', '2026/10/08', '10:00', 'y', 'SOMEWHERE', 'ZZ', 'DIESEL', 10, 30, 0)])
    expect(f.purchases[0]).toMatchObject({ country: 'US', purchasedAt: '2026-10-08T15:00:00.000Z', timeAssumed: false })
    expect(f.purchases[1]!.timeAssumed).toBe(true)
  })

  it('reads CSV-style text cells the same as typed ones', () => {
    const text = parse([HEADER, ['0003', '2026/10/08', '', '13:09', '1 Main St', 'THUNDER BAY', 'ON', 'DIESEL', '1,200.5', '$2,000.00', '0', '2,000.00', '', '', '', '', '230.09', '0', '', '', '', '']])
    expect(text.purchases[0]).toMatchObject({ litres: 1200.5, netMinor: 200000, gstMinor: 23009 })
  })

  it('reads Excel date and time serial numbers', () => {
    const f = parse([HEADER, ['0003', 46303, null, 0.5465, '1 Main St', 'THUNDER BAY', 'ON', 'DIESEL', 10, 20, 0, 20, 0, 0, 0, 0, 2, 0]])
    expect(f.purchases[0]).toMatchObject({ localDate: '2026-10-08', localTime: '13:07' })
  })

  it('refuses a file that is not a purchases report', () => {
    const r = parsePurchaseRows([['Site', 'Price'], ['a', 1]])
    expect(r.ok).toBe(false)
  })
})

// Made-up rows in the layout of the "Purchase Details by Card" report (its Excel download, or the PDF read into rows): date
// and time in one cell, one Amount $, Location spanning three cells (the last two unlabelled), and total rows.
const R_TITLE: Cell[][] = [['Purchase Details by Card'], ['Account: 1000000001 - EXAMPLE TRANSPORT LTD'], ['Selection: Card 0000 to 9999, Purchase date 2026-10-14 to 2026-10-27, Product Category:  All Transactions']]
const R_HEADER: Cell[] = ['Card #', 'Driver Name', null, 'Purchase Date', 'Product', 'Volume\n(L)    ', 'Amount $', 'Document #', 'Location', null, null, null, 'Misc', 'Odometer']
const rr = (card: string, when: string, product: string, litres: string, amount: string, place: [string, string, string], driver = '.'): Cell[] =>
  [card, driver, null, when, product, litres, amount, '10000004', place[0], null, place[1], place[2], '         ', null]
const R1 = rr('0003', '2026/10/21 16:05', 'DEF BULK', '20.05', '30.00', ['P 100 MARION ST', 'WINNIPEG', 'MB'])
const R2 = rr('0003', '2026/10/21 16:14', 'DSL-LS', '400.00', '900.00', ['P 100 MARION ST', 'WINNIPEG', 'MB'])
const R3 = rr('0013', '2026/10/22 16:03', 'REG  GAS', '57.32', '1,109.96', ['R HWY 1 E & HWY 207', 'WINNIPEG', 'MB'], 'A DRIVER')
const R4 = rr('0013', '2026/10/22 16:10', 'GROCY', '0', '6.34', ['R HWY 1 E & HWY 207', 'WINNIPEG', 'MB'])
const cardTotal = (card: string, litres: string, amount: string): Cell[] => [null, `Total for Card ${card}`, null, null, null, litres, amount]
const R_TOTALS = [cardTotal('0003', '420.05', '930.00'), cardTotal('0013', '57.32', '1116.30'), [null, 'Grand Total:', null, null, null, ' \n477.37\n ', ' \n2,046.30\n ']]

describe('parsePurchaseRows: the Purchase Details by Card report', () => {
  it('reads date and time from one cell, the three Location cells, and the selected dates', () => {
    const f = parse([...R_TITLE, [], R_HEADER, R1, R2, R_TOTALS[0]!, R3, R4, R_TOTALS[1]!, [], R_TOTALS[2]!])
    expect(f).toMatchObject({ account: '1000000001', periodFrom: '2026-10-14', periodTo: '2026-10-27', problems: [] })
    expect(f.purchases).toHaveLength(3)
    expect(f.purchases[0]).toMatchObject({ card: '0003', localDate: '2026-10-21', localTime: '16:05', purchasedAt: '2026-10-21T21:05:00.000Z', station: '100 MARION ST', city: 'WINNIPEG', region: 'MB', kind: 'def', litres: 20.05, netMinor: 3000, grossMinor: 3000, discountMinor: 0, gstMinor: 0, driverRaw: null })
    expect(f.purchases[1]!.kind).toBe('diesel')
    expect(f.purchases[2]).toMatchObject({ productRaw: 'REG GAS', kind: 'gasoline', station: 'HWY 1 E & HWY 207', netMinor: 110996, driverRaw: 'A DRIVER' })
  })

  it('keeps fuel only and lists the rest', () => {
    const f = parse([R_HEADER, R3, R4, R_TOTALS[1]!])
    expect(f.purchases.map((p) => p.productRaw)).toEqual(['REG GAS'])
    expect(f.notFuel).toEqual(['GROCY $6.34 on card 0013, 2026-10-22'])
  })

  it('refuses the file when a card or the grand total does not add up', () => {
    const r = parsePurchaseRows([R_HEADER, R1, R2, cardTotal('0003', '420.05', '950.00')])
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toMatch(/card 0003.*\$950\.00.*\$930\.00/)
    expect(parsePurchaseRows([R_HEADER, R1, [null, 'Grand Total:', null, null, null, '20.05', '31.00']]).ok).toBe(false)
  })

  it('gives a purchase the same key as the same fill in the weekly file', () => {
    const weekly = parse([HEADER, row('0003', '2026/10/21', '16:14', '100 Marion St', 'WINNIPEG', 'MB', 'DIESEL', 400, 900.00, 43.56)]).purchases[0]!
    expect(parse([R_HEADER, R2]).purchases[0]!.dedupeKey).toBe(weekly.dedupeKey)
  })

  it('converts a report in US gallons to litres', () => {
    const header = R_HEADER.map((h) => (h === 'Volume\n(L)    ' ? 'Volume (G)' : h))
    const f = parse([header, rr('0004', '2026/10/21 10:00', 'DSL', '100.00', '350.00', ['1 MAIN', 'FARGO', 'ND']), cardTotal('0004', '100.00', '350.00')])
    expect(f.purchases[0]).toMatchObject({ litres: 378.541, country: 'US', region: 'ND', purchasedAt: '2026-10-21T15:00:00.000Z' })
  })
})
