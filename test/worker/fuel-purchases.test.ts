import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Cell } from '../../shared/fuelPurchases'
import type { FuelCardRow, FuelPurchase, FuelSyncStatus, FuelUploadResult } from '../../shared/types'
import { pdfPagesToRows, type PdfText } from '../../worker/fuelPurchases/pdf'
import { readXlsx } from '../../worker/fuelPurchases/xlsx'
import worker from '../../worker/index'

import { file, HEADER, P1, P2, P3, P4, row, TITLE, totals, xlsx } from './fuel-fixtures'

async function call(path: string, init?: RequestInit) {
  const ctx = createExecutionContext()
  const res = await worker.fetch(new Request(`https://fleet.test/api${path}`, init), { ...env, ENVIRONMENT: 'development', DEV_USER_EMAIL: 'ops@example.com' }, ctx)
  await waitOnExecutionContext(ctx)
  return res
}

async function upload(name: string, bytes: Uint8Array | string): Promise<FuelUploadResult> {
  const form = new FormData()
  form.append('files', new File([bytes as unknown as ArrayBuffer], name))
  const res = await call('/fuel/uploads', { method: 'POST', body: form })
  expect(res.status).toBe(200)
  return ((await res.json()) as { files: FuelUploadResult[] }).files[0]!
}

const purchases = async (qs = '') => (await (await call(`/fuel/purchases${qs}`)).json()) as FuelPurchase[]
const cards = async () => (await (await call('/fuel/cards')).json()) as FuelCardRow[]
const putCard = (card: string, body: unknown) => call(`/fuel/cards/${card}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM fuel_purchases`),
    env.DB.prepare(`DELETE FROM fuel_cards`),
    env.DB.prepare(`DELETE FROM fuel_uploads`),
    env.DB.prepare(`DELETE FROM import_rows WHERE target_table = 'fuel_purchases'`),
    env.DB.prepare(`DELETE FROM data_flags WHERE record_table IN ('fuel_purchases', 'fuel_uploads')`),
    env.DB.prepare(`DELETE FROM fx_rates`),
    env.DB.prepare(`DELETE FROM units WHERE id IN ('fu-7102', 'fu-7103')`),
    env.DB.prepare(`INSERT INTO units (id, unit_number, kind) VALUES ('fu-7102', '7102', 'truck'), ('fu-7103', '7103', 'truck')`),
  ])
})

describe('reading an xlsx', () => {
  it('returns the first sheet as rows, with shared strings, numbers and row gaps', () => {
    const rows = readXlsx(xlsx([['a', 1], [], ['b & c', 2.5]]))
    expect(rows).toEqual([['a', 1], [], ['b & c', 2.5]])
  })

  it('says so when the file is not a workbook', () => {
    expect(() => readXlsx(new Uint8Array([1, 2, 3, 4]))).toThrow(/Excel/)
  })
})

describe('uploading the weekly file', () => {
  it('saves every purchase as it is, with no truck until its card is on the list', async () => {
    const r = await upload('petro-pass.xlsx', file([P1, P2, P3]))
    expect(r).toMatchObject({ status: 'applied', account: '1000000001', periodFrom: '2026-10-07', periodTo: '2026-10-09', rowCount: 3, newCount: 3, duplicateCount: 0, unassignedCount: 3, problems: [] })

    const list = await purchases()
    expect(list).toHaveLength(3)
    expect(list[0]).toMatchObject({ card: '0017', city: 'CALGARY', product: 'diesel', litres: 300, unit: null, check: 'no_unit' })
    const first = list.find((p) => p.card === '0003' && p.product === 'diesel')!
    expect(first).toMatchObject({ at: '2026-10-08T17:09:00.000Z', station: '1 Main St', litres: 200, check: 'no_unit' })
    expect(first.money).toMatchObject({ amountOriginalMinor: 48050, currencyOriginal: 'CAD', amountCadMinor: 48050 })
    expect(first.unitPriceMinor).toBe(240)

    const archived = await env.FILES.list({ prefix: 'fuel-purchases/' })
    expect(archived.objects.length).toBeGreaterThanOrEqual(1)
    const raw = await env.DB.prepare(`SELECT COUNT(*) AS n FROM import_rows WHERE target_table = 'fuel_purchases'`).first<{ n: number }>()
    expect(raw?.n).toBe(3)
  })

  it('skips the same file again, and an overlapping week only adds the new purchases', async () => {
    const bytes = file([P1, P2, P3])
    expect((await upload('week1.xlsx', bytes)).status).toBe('applied')
    expect(await upload('week1-copy.xlsx', bytes)).toMatchObject({ status: 'skipped', rowCount: 3 })

    const second = await upload('week2.xlsx', file([P3, P4]))
    expect(second).toMatchObject({ status: 'applied', rowCount: 2, newCount: 1, duplicateCount: 1 })
    expect(await purchases()).toHaveLength(4)
  })

  it('reads a CSV the same way', async () => {
    const csv = [
      'Account: 1000000001 - EXAMPLE',
      '',
      '"Card #",Date,,Time,Location,City,Prov,Product,"Quantity\n/Volume","Gross\nAmount $",Discount,"Net\nAmount $",FET,PFT,FCT,Urban,GST/HST,PST',
      '0003,2026/10/08,,13:09,1 Main St,THUNDER BAY,ON,DIESEL,"1,200.5","$2,000.00",0,"2,000.00",0,0.09,0,0,230.09,0',
      ',,,,,,,,1200.5,2000,0,2000',
    ].join('\n')
    const r = await upload('petro-pass.csv', csv)
    expect(r).toMatchObject({ status: 'applied', rowCount: 1, newCount: 1, problems: [] })
    expect((await purchases())[0]).toMatchObject({ litres: 1200.5, money: { amountOriginalMinor: 200000 } })
  })

  it('reads a US purchase as US dollars at the purchase day rate, and flags the assumption', async () => {
    await env.DB.prepare(`INSERT INTO fx_rates (pair, rate_date, rate_micro) VALUES ('USDCAD', '2026-10-10', 1370000)`).run()
    const us = row('0017', '2026/10/10', '08:00', '5 I-94', 'FARGO', 'ND', 'DIESEL', 100, 300, 0)
    await upload('us.xlsx', file([us]))
    const p = (await purchases())[0]!
    expect(p.money).toMatchObject({ currencyOriginal: 'USD', currencySource: 'assumed', amountOriginalMinor: 30000, amountCadMinor: 41100, fxRateMicro: 1_370_000 })
    const flag = await env.DB.prepare(`SELECT rule FROM data_flags WHERE record_table = 'fuel_purchases' AND record_id = ?`).bind(p.id).first<{ rule: string }>()
    expect(flag?.rule).toBe('currency_assumed')
  })

  it('flags a totals row that does not match the purchases', async () => {
    const bytes = xlsx([...TITLE, HEADER, P1, P2, totals([P1, P2], 999)])
    const r = await upload('short.xlsx', bytes)
    expect(r.problems[0]).toMatch(/totals/)
    const flag = await env.DB.prepare(`SELECT rule FROM data_flags WHERE record_table = 'fuel_uploads' AND record_id = (SELECT id FROM fuel_uploads LIMIT 1)`).first<{ rule: string }>()
    expect(flag?.rule).toBe('file_problem')
  })

  it('refuses a file that is not a purchases report, and old .xls files', async () => {
    const wrong = await upload('prices.xlsx', xlsx([['Site', 'Price'], ['a', 1]]))
    expect(wrong).toMatchObject({ status: 'failed' })
    expect(wrong.error).toMatch(/Petro-Pass purchases/)
    const old = await upload('old.xls', new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 1, 2, 3]))
    expect(old.error).toMatch(/\.xls/)
    expect(await purchases()).toHaveLength(0)
  })
})

describe('uploading the Purchase Details by Card report', () => {
  // Made-up rows in the report's Excel layout: date and time in one cell, Location spread over three cells.
  const RH: Cell[] = ['Card #', 'Driver Name', null, 'Purchase Date', 'Product', 'Volume\n(L)    ', 'Amount $', 'Document #', 'Location', null, null, null, 'Misc', 'Odometer']
  const rr = (card: string, when: string, product: string, litres: string, amount: string): Cell[] => [card, '.', null, when, product, litres, amount, '10000001', 'P 1 Main St', null, 'THUNDER BAY', 'ON', null, null]
  const report = (rows: Cell[][], from: string, to: string) =>
    xlsx([['Purchase Details by Card'], ['Account: 1000000001 - EXAMPLE TRANSPORT LTD'], [`Selection: Card 0000 to 9999, Purchase date ${from} to ${to}, Product Category: All Transactions`], RH, ...rows])

  it('saves the fuel, skips what is not fuel, and skips purchases the weekly file already saved', async () => {
    expect((await upload('weekly.xlsx', file([P1]))).newCount).toBe(1)
    const r = await upload('Report2.xlsx', report([rr('0003', '2026/10/08 13:09', 'DSL-LS', '200.00', '480.50'), rr('0003', '2026/10/09 08:00', 'DEF BULK', '20.00', '30.00'), rr('0003', '2026/10/09 08:05', 'GROCY', '0', '6.34'), [null, 'Total for Card 0003', null, null, null, '220.00', '516.84']], '2026-10-01', '2026-10-30'))
    expect(r).toMatchObject({ status: 'applied', periodFrom: '2026-10-01', periodTo: '2026-10-30', rowCount: 2, newCount: 1, duplicateCount: 1, notFuel: ['GROCY $6.34 on card 0003, 2026-10-09'], problems: [] })
    const list = await purchases()
    expect(list.map((p) => [p.product, p.litres]).sort()).toEqual([['def', 20], ['diesel', 200]])
  })

  it('saves nothing when the report does not add up', async () => {
    const r = await upload('Report2.xlsx', report([rr('0003', '2026/10/08 13:09', 'DSL-LS', '200.00', '480.50'), [null, 'Total for Card 0003', null, null, null, '200.00', '500.00']], '2026-10-01', '2026-10-30'))
    expect(r).toMatchObject({ status: 'failed' })
    expect(r.error).toMatch(/card 0003/)
    expect(await purchases()).toEqual([])
  })

  it('says so when a .pdf cannot be opened', async () => {
    const r = await upload('Report2.pdf', '%PDF-1.7 not really a pdf')
    expect(r).toMatchObject({ status: 'failed', error: 'That file could not be opened as a PDF.' })
  })
})

describe('reading the report as a PDF', () => {
  // Positioned text as a PDF reader returns it (x from the left, y from the bottom), laid out like the real report.
  const t = (str: string, x: number, y: number, width = str.length * 4.5): PdfText => ({ str, x, y, width })
  const header = (y: number) => [t('Card #', 22.7, y, 24.9), t('Driver Name', 54.4, y, 47.1), t('Purchase Date', 250.5, y, 55.6), t('Product', 325.4, y, 30.2), t('Volume', 401.3, y, 28.9), t('Amount $ Document #', 448.4, y, 84.7), t('Location', 547.7, y, 33.3), t('Misc', 769.5, y, 17.8), t('Odometer', 800.8, y, 37.8), t('(L)', 411, y - 9, 10.2)]
  const purchase = (y: number, card: string, when: string, product: string, litres: string, amountDoc: string, station: string, city: string, region: string, misc?: string) => [
    t(card, 26.3, y, 17.8), t('.', 54.4, y, 2.2), t(when, 247.2, y, 62.3), t(product, 325.4, y), t(litres, 405.6, y, 24.5), t(amountDoc, 458.9, y, 64), t(station, 547.7, y), t(city, 669.7, y), t(region, 743.4, y, 12),
    ...(misc ? [t(misc, 772, y, 20)] : []),
  ]
  const pages: PdfText[][] = [
    [
      t('27-Oct-2026 07:07 Page: 1 / 2', 727.6, 581), t('Account: 1000000001 - EXAMPLE TRANSPORT LTD', 325.1, 538), t('Selection: Card 0000 to 9999, Purchase date 2026-10-14 to 2026-10-27', 20, 514),
      ...header(492),
      ...purchase(473, '0027', '2026/10/19 16:30', 'DSL-LS', '347.00', '800.00 10000002', 'P 5715 STE CATHERINE', 'ST ISIDORE', 'ON', '4307D'),
      t('STREET', 548, 464, 26), t('EF', 773, 464, 10),
      t('Total for Card 0027', 54.4, 450, 68.9), t('347', 401.2, 450, 28.9), t('800.00', 454.4, 450, 28.9),
    ],
    [
      t('27-Oct-2026 07:07 Page: 2 / 2', 727.6, 581),
      ...header(501),
      ...purchase(482, '0031', '2026/10/26 13:50', 'DSL-LS', '523.00', '1,100.00 10000003', 'P 10000 118 AVE NW', 'EDMONTON', 'AB'),
      t('Total for Card 0031', 54.4, 459, 68.9), t('523', 405.6, 459, 24.5), t('1100.00', 454.4, 459, 28.9),
      t('Grand Total:', 54.4, 403, 41.6), t('870.00', 399, 400, 31.1), t('1,900.00', 448.3, 400, 35),
    ],
  ]

  it('puts each piece of text in its column, splits amount from document number, and joins wrapped lines', () => {
    const rows = pdfPagesToRows(pages)
    const header = rows.find((r) => r[0] === 'Card #')!
    expect(header).toEqual(['Card #', 'Driver Name', 'Purchase Date', 'Product', 'Volume (L)', 'Amount $', 'Document #', 'Location', null, null, 'Misc', 'Odometer'])
    expect(rows.filter((r) => r[0] === 'Card #')).toHaveLength(1)
    expect(rows.find((r) => r[0] === '0027')).toEqual(['0027', '.', '2026/10/19 16:30', 'DSL-LS', '347.00', '800.00', '10000002', 'P 5715 STE CATHERINE STREET', 'ST ISIDORE', 'ON', '4307D EF', null])
    expect(rows.find((r) => r[0] === '0031')!.slice(4, 10)).toEqual(['523.00', '1,100.00', '10000003', 'P 10000 118 AVE NW', 'EDMONTON', 'AB'])
    expect(rows.find((r) => r[1] === 'Grand Total:')!.slice(4, 6)).toEqual(['870.00', '1,900.00'])
  })

  it('reads the same purchases as the Excel download, totals checked', async () => {
    const { parsePurchaseRows } = await import('../../shared/fuelPurchases')
    const r = parsePurchaseRows(pdfPagesToRows(pages))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.file).toMatchObject({ account: '1000000001', periodFrom: '2026-10-14', periodTo: '2026-10-27', problems: [] })
    expect(r.file.purchases.map((p) => [p.card, p.station, p.city, p.region, p.litres, p.netMinor])).toEqual([
      ['0027', '5715 STE CATHERINE STREET', 'ST ISIDORE', 'ON', 347, 80000],
      ['0031', '10000 118 AVE NW', 'EDMONTON', 'AB', 523, 110000],
    ])
  })

  // U.S. Purchases by Card: no Driver Name, two Volume columns, date sits left of its heading, totals omit the card #.
  it('reads the US purchases-by-card PDF (gallons, site codes, Total for Card without a number)', async () => {
    const { parsePurchaseRows } = await import('../../shared/fuelPurchases')
    const usHeader = (y: number) => [
      t('Card #', 31.9, y, 24.9), t('Purchase Date', 87.6, y, 55.6), t('Product', 161.9, y, 30.2),
      t('Volume', 249.1, y, 28.9), t('Volume', 306.9, y, 28.9), t('Amount $', 370.1, y, 35), t('Document #', 420.6, y, 44),
      t('Location', 480, y, 33.3), t('Odometer', 672.6, y, 37.8), t('MISC.', 752.3, y, 22),
      t('(L)', 267.8, y - 9, 10.2), t('(US GAL)', 300.2, y - 9, 35),
    ]
    const usBuy = (y: number, card: string, when: string, product: string, gal: string, amount: string, doc: string, site: string, name: string) => [
      t(card, 35.5, y, 17.8), t(when, 78.7, y, 80), t(product, 161.9, y), t(gal, 311.3, y, 24),
      t(amount, 378, y, 28), t(doc, 423.4, y, 40), t(site, 480, y, 28), t(name, 516, y, 80),
    ]
    const usPages: PdfText[][] = [[
      t('U.S. Purchases by Card', 346.3, 581), t('Account: 1000000004 - EXAMPLE TRANSPORT LTD', 307.1, 561),
      t('Selection: Card 0000 to 9999, Purchase date 2026-10-04 to 2026-11-23, Product Category: All Transactions', 20, 534),
      ...usHeader(505),
      ...usBuy(479, '0003', '2026/10/14 19:29:00', 'DEF BULK', '4.90', '$20.00', '000000012', 'ND0056', 'TA EXPRESS GRAND FOR'),
      ...usBuy(466, '0003', '2026/10/14 19:29:00', 'DSL-LS', '160.00', '$900.00', '000000011', 'ND0056', 'TA EXPRESS GRAND FOR'),
      t('Total for Card', 109.1, 450, 50), t('164.90', 304.6, 450, 28), t('$920.00', 373.6, 450, 35),
      t('Grand Total:', 110.4, 400, 41), t('164.90', 300.2, 400, 28), t('$920.00', 364.7, 400, 40),
    ]]
    const rows = pdfPagesToRows(usPages)
    expect(rows.find((r) => r[0] === 'Card #')).toEqual([
      'Card #', 'Purchase Date', 'Product', 'Volume (L)', 'Volume (US GAL)', 'Amount $', 'Document #', 'Location', null, null, 'Odometer', 'MISC.',
    ])
    expect(rows.find((r) => r[0] === '0003')![1]).toBe('2026/10/14 19:29:00')
    const r = parsePurchaseRows(rows)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.file.problems).toEqual([])
    expect(r.file.purchases).toHaveLength(2)
    expect(r.file.purchases[0]).toMatchObject({
      card: '0003', localDate: '2026-10-14', localTime: '19:29', region: 'ND', country: 'US', kind: 'def',
      station: 'TA EXPRESS GRAND FOR', litres: Math.round(4.9 * 3.785411784 * 1000) / 1000, netMinor: 2000,
    })
    expect(r.file.purchases[1]).toMatchObject({ kind: 'diesel', netMinor: 90000 })
  })
})

describe('U.S. Purchases by Card Excel', () => {
  it('uses Volume (US GAL), reads site-code states, and accepts Total for Card without a number', async () => {
    const { parsePurchaseRows } = await import('../../shared/fuelPurchases')
    const RH: Cell[] = ['Card #', 'Purchase Date', 'Product', 'Volume\n(L)', 'Volume\n(US GAL)', 'Amount $', 'Document #', 'Location', 'Odometer', 'MISC.']
    const rows: Cell[][] = [
      ['U.S. Purchases by Card'],
      ['Account: 1000000004 - EXAMPLE TRANSPORT LTD'],
      ['Selection: Card 0000 to 9999, Purchase date 2026-10-04 to 2026-11-23, Product Category:  All Transactions'],
      RH,
      ['0003', '2026/10/14 19:29:00', 'DEF BULK', null, 4.9, 20.00, '000000012', 'ND0056   TA EXPRESS GRAND FOR', '', ''],
      ['0003', '2026/10/14 19:29:00', 'DSL-LS', null, 160.00, 900.00, '000000011', 'ND0056   TA EXPRESS GRAND FOR', '', ''],
      ['', 'Total for Card', '', null, 164.90, 920.00, '', '', '', ''],
      ['Grand Total:', '', '', null, 164.90, 920.00, '', '', '', ''],
    ]
    const r = parsePurchaseRows(rows)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.file).toMatchObject({ account: '1000000004', periodFrom: '2026-10-04', periodTo: '2026-11-23', problems: [] })
    expect(r.file.purchases.map((p) => [p.card, p.region, p.country, p.kind, p.netMinor])).toEqual([
      ['0003', 'ND', 'US', 'def', 2000],
      ['0003', 'ND', 'US', 'diesel', 90000],
    ])
  })
})

describe('the card list', () => {
  it('lists the cards seen in the file, truck not set first, and fills the truck in when one is added', async () => {
    await upload('week1.xlsx', file([P1, P2, P3]))
    expect((await cards()).map((c) => [c.card, c.unit, c.purchases])).toEqual([['0003', null, 2], ['0017', null, 1]])

    const res = await putCard('0003', { unitId: 'fu-7102' })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ card: '0003', unit: { unitNumber: '7102' }, purchases: 2, updated: 2 })

    const list = await purchases()
    expect(list.filter((p) => p.unit?.unitNumber === '7102')).toHaveLength(2)
    expect(list.filter((p) => p.unit?.unitNumber === '7102').every((p) => p.check === 'no_trip')).toBe(true)
    expect(list.find((p) => p.card === '0017')!.check).toBe('no_unit')
    expect((await cards()).map((c) => c.card)).toEqual(['0017', '0003']) // truck not set comes first
  })

  it('puts the truck on purchases saved by the next upload', async () => {
    await putCard('0003', { unitId: 'fu-7102' })
    const r = await upload('week1.xlsx', file([P1, P3]))
    expect(r.unassignedCount).toBe(1)
    expect((await purchases()).find((p) => p.card === '0003')!.unit?.unitNumber).toBe('7102')
  })

  it('moves a card to another truck only from the date given, never rewriting earlier purchases', async () => {
    await upload('week1.xlsx', file([P1, P2]))
    await putCard('0003', { unitId: 'fu-7102' })
    await putCard('0003', { unitId: 'fu-7103' }) // no date: purchases that already have a truck keep it
    expect((await purchases()).every((p) => p.unit?.unitNumber === '7102')).toBe(true)
    const moved = await putCard('0003', { unitId: 'fu-7103', from: '2026-10-08' })
    expect(await moved.json()).toMatchObject({ updated: 1 })
    const byDay = Object.fromEntries((await purchases()).map((p) => [p.at.slice(0, 10), p.unit?.unitNumber]))
    expect(byDay).toEqual({ '2026-10-07': '7102', '2026-10-08': '7103' })
  })

  it('rejects an unknown truck', async () => {
    expect((await putCard('0003', { unitId: 'nope' })).status).toBe(422)
  })
})

describe('adding, removing and cancelling cards', () => {
  const json = { 'Content-Type': 'application/json' }
  const addCard = (body: unknown) => call('/fuel/cards', { method: 'POST', headers: json, body: JSON.stringify(body) })
  const cancel = (card: string, on: string | null) => call(`/fuel/cards/${card}/cancel`, { method: 'POST', headers: json, body: JSON.stringify({ on }) })
  const cancelFlags = async () => (await env.DB.prepare(`SELECT p.local_date AS day FROM data_flags f JOIN fuel_purchases p ON p.id = f.record_id WHERE f.rule = 'card_cancelled' AND f.status = 'open' ORDER BY day`).all<{ day: string }>()).results.map((r) => r.day)

  it('adds a card before any file names it, as printed, and only once', async () => {
    const res = await addCard({ card: ' 00 25', unitId: 'fu-7103' })
    expect(res.status).toBe(201)
    expect(await res.json()).toMatchObject({ card: '0025', unit: { unitNumber: '7103' }, purchases: 0, cancelledOn: null })
    expect((await addCard({ card: '0025' })).status).toBe(409)
    expect((await addCard({ card: '' })).status).toBe(422)
    expect((await addCard({ card: '0026', unitId: 'nope' })).status).toBe(422)
  })

  it('takes a card out of its truck: earlier purchases keep the truck, the next ones wait', async () => {
    await upload('week1.xlsx', file([P1, P2]))
    await putCard('0003', { unitId: 'fu-7102' })
    expect(await (await putCard('0003', { unitId: null })).json()).toMatchObject({ card: '0003', unit: null })
    expect((await purchases()).every((p) => p.unit?.unitNumber === '7102')).toBe(true)
  })

  it('moves purchases already matched to a trip when the card changed trucks from a date', async () => {
    await upload('week1.xlsx', file([P1, P2]))
    await putCard('0003', { unitId: 'fu-7102' })
    await env.DB.prepare(`UPDATE fuel_purchases SET trip_id = 'old-trip' WHERE local_date = '2026-10-08'`).run()
    await putCard('0003', { unitId: 'fu-7103', from: '2026-10-08' })
    const byDay = Object.fromEntries((await purchases()).map((p) => [p.at.slice(0, 10), p.unit?.unitNumber]))
    expect(byDay).toEqual({ '2026-10-07': '7102', '2026-10-08': '7103' })
  })

  it('deletes a card with no purchases, and refuses one with purchases', async () => {
    await addCard({ card: '0099' })
    expect((await call('/fuel/cards/0099', { method: 'DELETE' })).status).toBe(200)
    expect((await cards()).some((c) => c.card === '0099')).toBe(false)
    await upload('week1.xlsx', file([P1, P2]))
    const res = await call('/fuel/cards/0003', { method: 'DELETE' })
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ hasHistory: true, error: expect.stringMatching(/Cancel it instead/) })
  })

  it('cancels a card from a date, flags purchases on or after it, and lists it last', async () => {
    await upload('week1.xlsx', file([P1, P2, P3]))
    const res = await cancel('0003', '2026-10-08')
    expect(await res.json()).toMatchObject({ card: '0003', cancelledOn: '2026-10-08', flagged: 1 })
    expect(await cancelFlags()).toEqual(['2026-10-08'])
    expect((await cards()).map((c) => c.card)).toEqual(['0017', '0003'])
    // An earlier date re-flags; reactivating clears them.
    await cancel('0003', '2026-10-01')
    expect(await cancelFlags()).toEqual(['2026-10-07', '2026-10-08'])
    await cancel('0003', null)
    expect(await cancelFlags()).toEqual([])
  })

  it('flags a purchase on a cancelled card that comes in with a later file', async () => {
    await cancel('0017', '2026-10-10').then(async (r) => expect(r.status).toBe(404))
    await addCard({ card: '0017' })
    await cancel('0017', '2026-10-10')
    await upload('week2.xlsx', file([P3, P4]))
    expect(await cancelFlags()).toEqual(['2026-10-11']) // P3 on Oct 9 is before the cancel date
  })
})

describe('listing and status', () => {
  it('filters by truck, date range and check, and reports the weekly status', async () => {
    await putCard('0017', { unitId: 'fu-7102' })
    await upload('week1.xlsx', file([P1, P2, P3, P4]))

    expect(await purchases('?unit=fu-7102')).toHaveLength(2)
    expect(await purchases('?from=2026-10-09&to=2026-10-10')).toHaveLength(1)
    expect((await purchases('?check=no_unit')).map((p) => p.card)).toEqual(['0003', '0003'])
    expect(await purchases('?check=issues')).toHaveLength(2)
    expect(await purchases('?kind=trailer')).toHaveLength(0)

    const s = (await (await call('/fuel/status')).json()) as FuelSyncStatus
    expect(s).toMatchObject({ inbox: null, weekly: true, staleDays: 0 })
    expect(s.issues).toMatchObject({ no_unit: 2, no_trip: 2 })
    expect(s.reports[0]).toMatchObject({ filename: 'week1.xlsx', rows: 4, added: 4, duplicates: 0, status: 'ok', periodFrom: '2026-10-07', periodTo: '2026-10-11' })
  })
})
