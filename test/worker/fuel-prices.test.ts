import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeEach, describe, expect, it } from 'vitest'
import type { FuelPriceBoard, FuelPriceFileResult, FuelPriceHistory } from '../../shared/fuelPrices'
import worker from '../../worker/index'

const DAY1 = `Petro-Canada Petro-Pass Price (Canadian $/Litre),,,,,,,
            (As of: 2026-10-14),,,,,,,
Account: 1000000001 - Example Transport,,,,,,,
Product: D1         - DIESEL - ULS,,,,,,,
SITE NAME,Prv,PST $/L,$/L,$/L,TAX $/L,,,
WINNIPEG-MARION ST, MB, 2.2229,0.0000,0.1250, 2.0979,,,
BRANDON-TCH, MB, 2.0000,0.0000,0.1000, 1.9000,,,
AMOS, QC, 2.4742,0.0000,0.1638, 2.3104,,,
`
const DAY1_REGION = `Petro-Canada Petro-Pass Price (Canadian $/Litre),,,,,,,
            (As of: 2026-10-14),,,,,,,
Product: D1         - DIESEL - ULS,,,,,,,
SITE NAME,Prv,PST $/L,$/L,$/L,TAX $/L,,,
WINNIPEG-MARION ST, MB, 2.1000,0.0000,0.1000, 2.0000,,,
`
const DAY2 = `Petro-Canada Petro-Pass Price (Canadian $/Litre),,,,,,,
            (As of: 2026-10-15),,,,,,,
Product: D1         - DIESEL - ULS,,,,,,,
SITE NAME,Prv,PST $/L,$/L,$/L,TAX $/L,,,
WINNIPEG-MARION ST, MB, 2.3000,0.0000,0.1250, 2.1750,,,
`
const EMPTY = `Petro-Canada Petro-Pass Price (Canadian $/Litre),,,,,,,
            (As of: 2026-10-05),,,,,,,
Product: D1 - DIESEL - ULS,,,,,,,
specified account record 1000000002 not found,,,,,
`
const US = `Petro-Canada Petro-Pass US Site Price ($/Gallon)
(As of: 2026-10-14)
Account: 1000000001
Product: ALL
Loc Type,Store No,Travel Center,State,TChek Site ID,City/State,Rack ID,Product,Eff Date,Eff Time,Index Price,Retail Price,Savings,Def Price
CORP,6352,PETRO GADSDEN,TX,520712,"DALLAS, TX",615,DIESEL ULTRA LOW SULFUR,2026-10-14,00:00:00,5.0000,5.2000,0.2000,4.0000
FRAN,6389,PETRO CLEARWATER,MN,540367,"ROSEVILLE, MN",453,DIESEL BIO ULTRA LS 5%,2026-10-14,00:00:00,5.6600,5.9590,0.2990,4.7990
`

async function call(path: string, init?: RequestInit) {
  const ctx = createExecutionContext()
  const res = await worker.fetch(new Request(`https://fleet.test/api${path}`, init), { ...env, ENVIRONMENT: 'development', DEV_USER_EMAIL: 'ops@example.com' }, ctx)
  await waitOnExecutionContext(ctx)
  return res
}

function filesBody(files: { name: string; text: string }[]) {
  const form = new FormData()
  for (const file of files) form.append('files', new File([file.text], file.name, { type: 'text/csv' }))
  return form
}

async function upload(files: { name: string; text: string }[]) {
  const res = await call('/fuel-prices/uploads', { method: 'POST', body: filesBody(files) })
  expect(res.status).toBe(200)
  return (await res.json()) as { files: FuelPriceFileResult[] }
}

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM fuel_price_quotes`),
    env.DB.prepare(`DELETE FROM fuel_price_sites`),
    env.DB.prepare(`DELETE FROM fuel_price_uploads`),
    env.DB.prepare(`DELETE FROM fx_rates`),
  ])
})

describe('fuel price uploads', () => {
  it('stores a Canada list, replaces one stop from a regional file, and skips the same bytes', async () => {
    const first = await upload([{ name: 'prices.csv', text: DAY1 }])
    expect(first.files[0]).toMatchObject({ status: 'applied', network: 'petro_pass_ca', asOf: '2026-10-14', rowCount: 3 })
    const again = await upload([{ name: 'prices-copy.csv', text: DAY1 }])
    expect(again.files[0]?.status).toBe('skipped')

    const regional = await upload([{ name: 'mb.csv', text: DAY1_REGION }])
    expect(regional.files[0]).toMatchObject({ status: 'applied', rowCount: 1 })

    const board = (await (await call('/fuel-prices?network=petro_pass_ca&product=diesel')).json()) as FuelPriceBoard
    const byName = Object.fromEntries(board.stops.map((s) => [s.name, s.priceMicro]))
    expect(byName['WINNIPEG-MARION ST']).toBe(2_100_000)
    expect(byName.AMOS).toBe(2_474_200)
    expect(byName['BRANDON-TCH']).toBe(2_000_000)
    const uploads = await env.DB.prepare(`SELECT COUNT(*) AS n FROM fuel_price_uploads WHERE status = 'applied'`).first<{ n: number }>()
    expect(uploads?.n).toBe(2)
    const archived = await env.FILES.list({ prefix: 'fuel-prices/' })
    expect(archived.objects.length).toBeGreaterThanOrEqual(2)
  })

  it('keeps the previous day and does not wipe prices when an account file is empty', async () => {
    await upload([{ name: 'd1.csv', text: DAY1 }])
    await upload([{ name: 'd2.csv', text: DAY2 }])
    const empty = await upload([{ name: 'missing.csv', text: EMPTY }])
    expect(empty.files[0]?.status).toBe('failed')
    expect(empty.files[0]?.error).toMatch(/not found/i)

    const board = (await (await call('/fuel-prices?network=petro_pass_ca')).json()) as FuelPriceBoard
    const wpg = board.stops.find((s) => s.name === 'WINNIPEG-MARION ST')!
    expect(wpg.priceMicro).toBe(2_300_000)
    expect(wpg.previousPriceMicro).toBe(2_222_900)
    expect(board.stops).toHaveLength(3)

    const siteId = wpg.siteId
    const history = (await (await call(`/fuel-prices/sites/${siteId}/history?product=${encodeURIComponent(wpg.product)}`)).json()) as FuelPriceHistory
    expect(history.points.map((p) => p.priceMicro)).toEqual([2_222_900, 2_300_000])
    expect(history.points[1]?.changeMicro).toBe(77_100)
  })

  it('pins stops and marks Go or Avoid against the cheapest pinned peer', async () => {
    await upload([{ name: 'd1.csv', text: DAY1 }])
    const board = (await (await call('/fuel-prices?network=petro_pass_ca&pinned=1')).json()) as FuelPriceBoard
    expect(board.stops).toHaveLength(0)
    const all = (await (await call('/fuel-prices?network=petro_pass_ca')).json()) as FuelPriceBoard
    for (const name of ['BRANDON-TCH', 'WINNIPEG-MARION ST']) {
      const id = all.stops.find((s) => s.name === name)!.siteId
      const res = await call(`/fuel-prices/sites/${id}/pin`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pinned: true }) })
      expect(res.status).toBe(200)
    }
    const pinned = (await (await call('/fuel-prices?network=petro_pass_ca&pinned=1')).json()) as FuelPriceBoard
    const signal = Object.fromEntries(pinned.stops.map((s) => [s.name, s.signal]))
    expect(signal['BRANDON-TCH']).toBe('go')
    expect(signal['WINNIPEG-MARION ST']).toBe('avoid')
    expect(pinned.summary.avoid).toBe(1)
  })

  it('converts a US card price to CAD per litre with the latest rate', async () => {
    await env.DB.prepare(`INSERT INTO fx_rates (pair, rate_date, rate_micro) VALUES ('USDCAD', '2026-10-14', 1370000)`).run()
    const up = await upload([{ name: 'us.csv', text: US }])
    expect(up.files[0]).toMatchObject({ status: 'applied', network: 'petro_pass_us', rowCount: 2 })
    const board = (await (await call('/fuel-prices?network=petro_pass_us')).json()) as FuelPriceBoard
    expect(board.stops.map((s) => s.name).sort()).toEqual(['PETRO CLEARWATER', 'PETRO GADSDEN'])
    expect(board.stops.find((s) => s.name === 'PETRO GADSDEN')?.priceMicro).toBe(5_000_000)
    expect(board.stops.find((s) => s.name === 'PETRO GADSDEN')?.locType).toBe('CORP')
    expect(board.stops.find((s) => s.name === 'PETRO GADSDEN')?.cadPerLitreMicro).toBeGreaterThan(1_000_000)
    expect(board.fxRateDate).toBe('2026-10-14')
    const diesel = (await (await call('/fuel-prices?network=petro_pass_us&product=diesel')).json()) as FuelPriceBoard
    expect(diesel.stops.map((s) => s.name).sort()).toEqual(['PETRO CLEARWATER', 'PETRO GADSDEN'])
    expect(diesel.stops.find((s) => s.name === 'PETRO CLEARWATER')?.product).toBe('DIESEL BIO ULTRA LS 5%')
  })

  it('rejects a file that is not a price list', async () => {
    const up = await upload([{ name: 'notes.csv', text: 'hello,world\n1,2\n' }])
    expect(up.files[0]?.status).toBe('failed')
    const board = (await (await call('/fuel-prices')).json()) as FuelPriceBoard
    expect(board.stops).toHaveLength(0)
  })
})
