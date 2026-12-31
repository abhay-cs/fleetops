import { describe, expect, it } from 'vitest'
import {
  AVOID_RULE,
  assembleFuelPriceBoard,
  buildDriverPdf,
  buildDriverSheet,
  cadPerUsGallonMicro,
  formatDriverPrice,
  formatDriverSheet,
  formatFuelDelta,
  isDefaultDiesel,
  parseFuelPriceFile,
  parsePriceMicro,
  perUsGallonFromLitreMicro,
  usdPerGallonToCadPerLitreMicro,
  type FuelPriceQuoteView,
} from './fuelPrices'

const CANADA = `Petro-Canada Petro-Pass Price (Canadian $/Litre)                Page:   1      ,,,,,,,
            (As of: 2026-10-14)                    Created on: 2026-10-14      ,,,,,,,
Account: 1000000001 - Example Transport                                          ,,,,,,,
Product: D1         - DIESEL - ULS                                             ,,,,,,,
                          ,   ,PRICE* ,      , CBN+ ,BASE   ,         ,       ,
SITE NAME                 ,Prv,PST $/L,  $/L , $/L  ,TAX $/L,         ,       ,
--------------------------,---,-------,------,------,-------,         ,       ,
WINNIPEG-MARION ST        , MB, 2.2229,0.0000,0.1250, 2.0979,         ,       ,
Petro-Canada Petro-Pass Price (Canadian $/Litre)                Page:   2      ,,,,,,,
SITE NAME                 ,Prv,PST $/L,  $/L , $/L  ,TAX $/L,         ,       ,
AMOS                      , QC, 2.4742,0.0000,0.1638, 2.3104,         ,       ,
AMOS                      , QC, 2.4800,0.0000,0.1638, 2.3162,         ,       ,
* Price = (Base Price excl. Tax) + (FET+FCT)+(UTT+PFT+CBN where applicable)    ,,,,,,,
`

const EMPTY_ACCOUNT = `Petro-Canada Petro-Pass Price (Canadian $/Litre)                Page:   1      ,,,,,,,
            (As of: 2026-10-05)                    Created on: 2026-10-05      ,,,,,,,
Account: 1000000002 -                                                          ,,,,,,,
Product: D1         - DIESEL - ULS                                             ,,,,,,,
specified account record 1000000002 not found                                  ,,,,,
`

const CARDLOCK = `Product,Region,Name,Net Price,FET,PFT,PCT,LOCAL,Price/Ltr,GST/HST/FNT,PST/QST,Total Price
DIESEL LS,WINNIPEG,ESSO WINNIPEG,2.1790,0.0000,0.0000,0.0000,0.0000,2.1790,0.1089,0.0000,2.2879
ETHANOL REG,WINNIPEG,ESSO WINNIPEG,1.5100,0.0000,0.0000,0.0000,0.0000,1.5100,0.0755,0.0000,1.5855
ETHANOL REG,ABBOTSFORD,ESSO ABBOTSFORD,1.7140,0.0000,0.1450,0.0000,0.0000,1.8590,0.0930,0.0000,1.9519
`

const US = `Petro-Canada Petro-Pass US Site Price ($/Gallon)
(As of: 2026-10-14)                    Created on: 2026-10-14
Account: 1000000001
Product: ALL

Loc Type,Store No,Travel Center,State,TChek Site ID,City/State,Rack ID,Product,Eff Date,Eff Time,Index Price,Retail Price,Savings,Def Price
CORP,6352,PETRO GADSDEN,AL,520712,"BIRMINGHAM, AL",615,DIESEL ULTRA LOW SULFUR,2026-10-14,00:00:00,5.5450,5.7990,0.2540,4.8990
CORP,6352,PETRO GADSDEN,AL,520712,"BIRMINGHAM, AL",615,DIESEL BIO ULTRA LS 20%,2026-10-14,00:00:00,5.7000,5.9000,0.2000,4.8990
`

describe('fuel price parser', () => {
  it('parses four-decimal rates as micro-units, including a zero tax', () => {
    expect(parsePriceMicro('2.4742')).toBe(2_474_200)
    expect(parsePriceMicro(' 0.0000 ')).toBe(0)
    expect(parsePriceMicro('5.5450')).toBe(5_545_000)
    expect(parsePriceMicro('')).toBeNull()
    expect(parsePriceMicro('n/a')).toBeNull()
  })

  it('reads a Petro-Pass Canada list: price excl. GST/HST equals base plus fuel tax', () => {
    const parsed = parseFuelPriceFile(CANADA, '1000000003.csv')
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.file.network).toBe('petro_pass_ca')
    expect(parsed.file.asOf).toBe('2026-10-14')
    expect(parsed.file.currency).toBe('CAD')
    expect(parsed.file.unit).toBe('L')
    expect(parsed.file.productLabel).toBe('D1 - DIESEL - ULS')
    expect(parsed.file.quotes.map((q) => q.siteKey).sort()).toEqual(['AMOS|QC', 'WINNIPEG-MARION ST|MB'])
    const amos = parsed.file.quotes.find((q) => q.siteKey === 'AMOS|QC')!
    expect(amos.priceMicro).toBe(2_480_000) // last row wins
    expect(amos.priceMicro).toBe((amos.baseMicro ?? 0) + (amos.taxMicro ?? 0))
    const wpg = parsed.file.quotes.find((q) => q.region === 'MB')!
    expect(wpg.priceMicro).toBe(2_222_900)
    expect(wpg.priceMicro).toBe((wpg.baseMicro ?? 0) + (wpg.taxMicro ?? 0))
  })

  it('reads the Oct 2026 Canada layout: site number first, effective date and time last', () => {
    const NEW_LAYOUT = `Petro-Canada Petro-Pass Price (Canadian $/Litre)                Page:   1      ,,,,,,,,
            (As of: 2026-10-22)                    Created on: 2026-10-22      ,,,,,,,,
Account: 1000000003 - Example Transport                                ,,,,,,,,
Product: D1         - DIESEL - ULS                                             ,,,,,,,,
Region :        Provinces: AB BC MB ON SK                                      ,,,,,,,,
        ,                          ,   ,PRICE* ,      , CBN+ ,BASE   ,           ,
        ,                          ,   ,EXCL.  , FCT+ , PFT+ ,PRICE  ,           ,
SITE    ,                          ,   ,GST/HST,  FET , UTT  ,EXCL.  ,EFFECTIVE  ,EFFECTIVE
NUMBER  ,SITE NAME                 ,Prv,PST $/L,  $/L , $/L  ,TAX $/L,DATE       ,TIME
--------,--------------------------,---,-------,------,------,-------,-----------,----------
42500   ,BARRIE                    , ON, 1.6800,0.0000,0.0900, 1.5900,2026-10-22 ,00:00
4041    ,BRADFORD (SITE 04041)     , ON, 1.6810,0.0000,0.0900, 1.5910,2026-10-22 ,00:00
65871   ,WINNIPEG-MARION ST        , MB, 1.6299,0.0000,0.1250, 1.5049,2026-10-22 ,00:00
`
    const parsed = parseFuelPriceFile(NEW_LAYOUT, '1000000003 (12).csv')
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.file.asOf).toBe('2026-10-22')
    expect(parsed.file.emptyReason).toBeNull()
    expect(parsed.file.quotes.map((q) => q.siteKey)).toEqual(['BARRIE|ON', 'BRADFORD (SITE 04041)|ON', 'WINNIPEG-MARION ST|MB'])
    const wpg = parsed.file.quotes.find((q) => q.region === 'MB')!
    // Same stop key as the old layout, so its price history carries on; the site number is kept too.
    expect(wpg).toMatchObject({ siteKey: 'WINNIPEG-MARION ST|MB', storeNo: '65871', priceMicro: 1_629_900, baseMicro: 1_504_900, taxMicro: 125_000 })
    expect(wpg.priceMicro).toBe((wpg.baseMicro ?? 0) + (wpg.taxMicro ?? 0))
  })

  it('reports an unknown Petro-Pass account without inventing stops', () => {
    const parsed = parseFuelPriceFile(EMPTY_ACCOUNT, '1000000004.csv')
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.file.quotes).toHaveLength(0)
    expect(parsed.file.emptyReason).toMatch(/not found/i)
  })

  it('reads Cardlock from the filename date and keeps diesel and ethanol apart', () => {
    const parsed = parseFuelPriceFile(CARDLOCK, 'NewCardlock_EXAMPLE_2026-10-14.csv')
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.file.asOf).toBe('2026-10-14')
    expect(parsed.file.quotes).toHaveLength(3)
    const diesel = parsed.file.quotes.find((q) => q.product === 'DIESEL LS')!
    expect(diesel.priceMicro).toBe(2_179_000)
    expect(diesel.totalMicro).toBe(2_287_900)
    expect(diesel.gstMicro).toBe(108_900)
    expect(diesel.pstMicro).toBe(0)
    expect(diesel.siteKey).toBe('ESSO WINNIPEG')
    const abbotsford = parsed.file.quotes.find((q) => q.name === 'ESSO ABBOTSFORD')!
    expect(abbotsford.gstMicro).toBe(93_000)
    expect(abbotsford.pstMicro).toBe(0)
    expect(parseFuelPriceFile(CARDLOCK, 'NewCardlock.csv').ok).toBe(false)
  })

  it('reads a US truck price: index is the card rate, retail minus index is the savings', () => {
    const parsed = parseFuelPriceFile(US, 'USTruckPriceReport.csv')
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.file.currency).toBe('USD')
    expect(parsed.file.unit).toBe('gal')
    expect(parsed.file.quotes).toHaveLength(2)
    const ulsd = parsed.file.quotes.find((q) => q.product === 'DIESEL ULTRA LOW SULFUR')!
    expect(ulsd.siteKey).toBe('6352')
    expect(ulsd.locType).toBe('CORP')
    expect(ulsd.gstMicro).toBeNull()
    expect(ulsd.city).toBe('BIRMINGHAM, AL')
    expect(ulsd.priceMicro).toBe(5_545_000)
    expect((ulsd.retailMicro ?? 0) - ulsd.priceMicro).toBe(ulsd.savingsMicro)
    expect(isDefaultDiesel('petro_pass_us', ulsd.product)).toBe(true)
    expect(isDefaultDiesel('petro_pass_us', 'DIESEL BIO ULTRA LS 20%')).toBe(true)
    expect(isDefaultDiesel('cardlock', 'DIESEL LS')).toBe(true)
    expect(isDefaultDiesel('cardlock', 'ETHANOL REG')).toBe(false)
  })

  it('treats US biodiesel blends as diesel', () => {
    const us = (p: string) => isDefaultDiesel('petro_pass_us', p)
    expect(us('DIESEL BIO ULTRA LS 5%')).toBe(true)
    expect(us('DIESEL BIO 20% ULTRA LS CARB')).toBe(true)
    expect(us('BIO DIESEL 11% ULS')).toBe(true)
    expect(us('DSL BIO 20% TEX LED ULS (BOM)')).toBe(true)
    expect(us('TEX LED ULSD #2 - BIO 20%')).toBe(true)
    expect(us('DEF')).toBe(false)
    expect(us('GASOLINE')).toBe(false)
  })

  it('rejects a file that is none of the three reports', () => {
    const parsed = parseFuelPriceFile('hello,world\n1,2\n', 'notes.csv')
    expect(parsed.ok).toBe(false)
  })

  it('converts a litre price to US gallons and a US gallon price to CAD', () => {
    expect(perUsGallonFromLitreMicro(2_222_900)).toBe(8_414_592)
    expect(cadPerUsGallonMicro(5_545_000, 1_370_000)).toBe(7_596_650)
    expect(usdPerGallonToCadPerLitreMicro(5_545_000, 1_370_000)).toBe(Math.round(7_596_650 / 3.785411784))
  })
})

describe('go and avoid', () => {
  const row = (over: Partial<FuelPriceQuoteView>): FuelPriceQuoteView => ({
    siteId: 's',
    network: 'petro_pass_ca',
    siteKey: 'A|MB',
    name: 'A',
    region: 'MB',
    city: null,
    storeNo: null,
    locType: null,
    pinned: true,
    note: null,
    product: 'D1 - DIESEL - ULS',
    asOf: '2026-10-14',
    currency: 'CAD',
    unit: 'L',
    priceMicro: 2_000_000,
    previousAsOf: '2026-10-09',
    previousPriceMicro: 1_879_000,
    baseMicro: null,
    retailMicro: null,
    savingsMicro: null,
    totalMicro: null,
    defMicro: null,
    gstMicro: null,
    pstMicro: null,
    ...over,
  })

  it('marks the cheapest pinned peer Go, and a stop more than 8¢/L higher Avoid', () => {
    const board = assembleFuelPriceBoard(
      [
        row({ siteId: 'cheap', name: 'OAK', priceMicro: 2_000_000 }),
        row({ siteId: 'close', name: 'DEACONS', siteKey: 'D|MB', priceMicro: 2_080_000 }),
        row({ siteId: 'far', name: 'MARION', siteKey: 'M|MB', priceMicro: 2_080_001 }),
        row({ siteId: 'other', name: 'AMOS', region: 'QC', siteKey: 'AMOS|QC', priceMicro: 2_500_000 }),
        row({ siteId: 'open', name: 'BRANDON', siteKey: 'B|MB', pinned: false, priceMicro: 1_000_000 }),
      ],
      { pinnedOnly: false, region: null, q: null, fxRateMicro: null, fxRateDate: null, uploadCount: 1 },
    )
    const by = Object.fromEntries(board.stops.map((s) => [s.siteId, s.signal]))
    expect(by).toEqual({ cheap: 'go', close: null, far: 'avoid', other: 'go', open: null })
    expect(board.summary.avoid).toBe(1)
    expect(board.summary.cheapest?.name).toBe('OAK')
    expect(formatFuelDelta(121_000, 'L')).toBe('+12.1¢/L')
  })

  it('uses 30¢/gal on US stops and converts the card price to CAD per litre', () => {
    const board = assembleFuelPriceBoard(
      [
        row({ siteId: 'a', network: 'petro_pass_us', currency: 'USD', unit: 'gal', region: 'TX', priceMicro: 5_000_000, product: 'DIESEL ULTRA LOW SULFUR' }),
        row({ siteId: 'b', network: 'petro_pass_us', currency: 'USD', unit: 'gal', region: 'TX', priceMicro: 5_300_001, product: 'DIESEL ULTRA LOW SULFUR', name: 'DEAR' }),
      ],
      { pinnedOnly: true, region: null, q: null, fxRateMicro: 1_370_000, fxRateDate: '2026-10-14', uploadCount: 1 },
    )
    expect(board.stops.map((s) => s.signal)).toEqual(['go', 'avoid'])
    expect(board.stops[0]?.cadPerLitreMicro).toBe(usdPerGallonToCadPerLitreMicro(5_000_000, 1_370_000))
  })
})

describe('driver sheet', () => {
  const row = (over: Partial<FuelPriceQuoteView>): FuelPriceQuoteView => ({
    siteId: 's',
    network: 'petro_pass_ca',
    siteKey: 'A|MB',
    name: 'A',
    region: 'MB',
    city: null,
    storeNo: null,
    locType: null,
    pinned: true,
    note: null,
    product: 'D1 - DIESEL - ULS',
    asOf: '2026-10-14',
    currency: 'CAD',
    unit: 'L',
    priceMicro: 2_000_000,
    previousAsOf: null,
    previousPriceMicro: null,
    baseMicro: null,
    retailMicro: null,
    savingsMicro: null,
    totalMicro: null,
    defMicro: null,
    gstMicro: null,
    pstMicro: null,
    ...over,
  })

  it('lists pinned Manitoba stops as Go, Ok, and Avoid, with a US-gallon price', () => {
    const board = assembleFuelPriceBoard(
      [
        row({ siteId: 'brandon', name: 'BRANDON-TCH', priceMicro: 2_000_000 }),
        row({ siteId: 'deacons', name: 'DEACONS', siteKey: 'D|MB', priceMicro: 2_050_000 }),
        row({ siteId: 'marion', name: 'WINNIPEG-MARION ST', siteKey: 'M|MB', priceMicro: 2_222_900 }),
        row({ siteId: 'open', name: 'AMOS', region: 'QC', siteKey: 'AMOS|QC', pinned: false, priceMicro: 1_000_000 }),
      ],
      { pinnedOnly: false, region: null, q: null, fxRateMicro: null, fxRateDate: null, uploadCount: 1 },
    )
    const text = formatDriverSheet(buildDriverSheet(board.stops, { productLabel: 'Diesel', fxRateMicro: null }))
    expect(text).toBe(`Where to fuel
Petro-Pass Canada · Diesel · as of 2026-10-14

MB
GO  BRANDON-TCH  $2.0000/L  · $7.5708/US gal
OK  DEACONS  $2.0500/L  · $7.7601/US gal
AVOID  WINNIPEG-MARION ST  $2.2229/L  · $8.4146/US gal

${AVOID_RULE}
`)
    expect(text).not.toContain('AMOS')
  })

  it('prints CAD per gallon and per litre on a US stop', () => {
    const board = assembleFuelPriceBoard(
      [
        row({
          siteId: 'gadsden',
          name: 'PETRO GADSDEN',
          network: 'petro_pass_us',
          currency: 'USD',
          unit: 'gal',
          region: 'TX',
          city: 'DALLAS, TX',
          priceMicro: 5_545_000,
          product: 'DIESEL ULTRA LOW SULFUR',
        }),
      ],
      { pinnedOnly: true, region: null, q: null, fxRateMicro: 1_370_000, fxRateDate: '2026-10-14', uploadCount: 1 },
    )
    const text = formatDriverSheet(buildDriverSheet(board.stops, { productLabel: 'Diesel', fxRateMicro: 1_370_000 }))
    expect(text).toContain('GO  PETRO GADSDEN  DALLAS, TX  US$5.5450/gal  · $7.5967 CAD/US gal · $2.0068 CAD/L')
    expect(text).toContain('Petro-Pass US · Diesel · as of 2026-10-14')
  })
  it('ranks every pinned stop 1, 2, 3… in the PDF, then lists each Avoid stop, however many are pinned', () => {
    const okPrices = [2_000_000, 2_010_000, 2_020_000, 2_030_000, 2_040_000, 2_050_000, 2_060_000, 2_070_000]
    const board = assembleFuelPriceBoard(
      [
        ...okPrices.map((priceMicro, i) => row({ siteId: `ok${i}`, siteKey: `OK${i}|MB`, name: `STOP ${i + 1}`, priceMicro })),
        row({ siteId: 'x1', siteKey: 'X1|MB', name: 'DEAR ONE', priceMicro: 2_090_000 }),
        row({ siteId: 'x2', siteKey: 'X2|MB', name: 'DEAR TWO', city: 'THOMPSON', priceMicro: 2_150_000 }),
        row({ siteId: 'ab', siteKey: 'AB|AB', name: 'MEDICINE HAT', region: 'AB', priceMicro: 1_900_000 }),
        row({ siteId: 'open', siteKey: 'O|MB', name: 'NOT PINNED', pinned: false, priceMicro: 1_000_000 }),
      ],
      { pinnedOnly: false, region: null, q: null, fxRateMicro: null, fxRateDate: null, uploadCount: 1 },
    )
    const sheet = buildDriverPdf(board.stops, { productLabel: 'Diesel' })
    expect(sheet.groups.map((g) => g.heading)).toEqual(['Alberta', 'Manitoba'])
    const mb = sheet.groups[1]!
    expect(mb.choices.map((c) => c.name)).toEqual(okPrices.map((_, i) => `STOP ${i + 1}`))
    expect(mb.choices[0]?.price).toBe('$2.000/L')
    expect(mb.avoid).toEqual([
      { name: 'DEAR ONE', city: null, price: '$2.090/L' },
      { name: 'DEAR TWO', city: 'THOMPSON', price: '$2.150/L' },
    ])
    expect(sheet.groups[0]?.choices).toHaveLength(1)
    expect(sheet).toMatchObject({ product: 'Diesel', network: 'Petro-Pass Canada', asOf: '2026-10-14', place: 'province', avoidGap: '8¢/L' })
  })

  it('words the PDF rule for US states and names the list and product when the sheet mixes them', () => {
    const us = { network: 'petro_pass_us' as const, currency: 'USD' as const, unit: 'gal' as const, region: 'ND', product: 'DIESEL ULTRA LOW SULFUR' }
    const board = assembleFuelPriceBoard(
      [row({ siteId: 'f', siteKey: 'F|ND', name: 'FARGO', ...us, priceMicro: 3_619_000 }), row({ siteId: 'b', name: 'BRANDON', priceMicro: 1_412_000 })],
      { pinnedOnly: true, region: null, q: null, fxRateMicro: null, fxRateDate: null, uploadCount: 1 },
    )
    const sheet = buildDriverPdf(board.stops, { productLabel: 'Diesel' })
    expect(sheet.groups.map((g) => g.heading)).toEqual(['Manitoba · Petro-Pass Canada', 'North Dakota · Petro-Pass US'])
    expect(sheet).toMatchObject({ network: null, place: 'province or state', avoidGap: '8¢/L or 30¢/gal' })
    expect(sheet.groups[1]?.choices[0]?.price).toBe('US$3.619/gal')
  })

  it('rounds driver prices to three decimals in whole numbers', () => {
    expect(formatDriverPrice(1_412_900, 'CAD', 'L')).toBe('$1.413/L')
    expect(formatDriverPrice(1_999_600, 'CAD', 'L')).toBe('$2.000/L')
    expect(formatDriverPrice(3_619_000, 'USD', 'gal')).toBe('US$3.619/gal')
    expect(formatDriverPrice(5_000, 'CAD', 'L')).toBe('$0.005/L')
  })
})
