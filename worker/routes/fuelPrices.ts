// Morning fuel-stop prices. Office staff upload one or more partner CSVs; the board is the latest rate per stop.
import { Hono } from 'hono'
import { z } from 'zod'
import {
  assembleFuelPriceBoard,
  FUEL_PRICE_NETWORKS,
  isDefaultDiesel,
  type FuelPriceHistory,
  type FuelPriceHistoryPoint,
  type FuelPriceNetwork,
  type FuelPriceQuoteView,
  type FuelPriceUploadRow,
} from '../../shared/fuelPrices'
import type { AppEnv } from '../auth/access'
import { importFuelPriceFile } from '../fuelPrices/import'

export const fuelPriceRoutes = new Hono<AppEnv>()

const Pin = z.object({
  pinned: z.boolean(),
  note: z.string().max(200).nullable().optional(),
})

function isNetwork(value: string): value is FuelPriceNetwork {
  return (FUEL_PRICE_NETWORKS as readonly string[]).includes(value)
}

interface RankedQuote {
  siteId: string
  network: FuelPriceNetwork
  siteKey: string
  name: string
  region: string
  city: string | null
  storeNo: string | null
  locType: string | null
  pinned: number
  note: string | null
  product: string
  asOf: string
  currency: 'CAD' | 'USD'
  unit: 'L' | 'gal'
  priceMicro: number
  baseMicro: number | null
  retailMicro: number | null
  savingsMicro: number | null
  totalMicro: number | null
  defMicro: number | null
  gstMicro: number | null
  pstMicro: number | null
  rn: number
}

fuelPriceRoutes.get('/fuel-prices', async (c) => {
  const network = c.req.query('network') ?? ''
  if (network && !isNetwork(network)) return c.json({ error: 'Unknown price list.' }, 422)
  const product = (c.req.query('product') ?? 'diesel').trim()
  const region = c.req.query('region') ?? ''
  const q = c.req.query('q') ?? ''
  const pinnedOnly = c.req.query('pinned') === '1'
  const db = c.env.DB

  const { results } = await db
    .prepare(
      `WITH ranked AS (
         SELECT q.site_id, q.product, q.as_of, q.currency, q.unit, q.price_micro, q.base_micro,
                q.retail_micro, q.savings_micro, q.total_micro, q.def_micro, q.gst_micro, q.pst_micro,
                ROW_NUMBER() OVER (PARTITION BY q.site_id, q.product ORDER BY q.as_of DESC) AS rn
           FROM fuel_price_quotes q
           JOIN fuel_price_sites s ON s.id = q.site_id
          WHERE (? = '' OR s.network = ?)
       )
       SELECT s.id AS siteId, s.network, s.site_key AS siteKey, s.name, s.region, s.city,
              s.store_no AS storeNo, s.loc_type AS locType, s.pinned, s.note,
              r.product, r.as_of AS asOf, r.currency, r.unit, r.price_micro AS priceMicro,
              r.base_micro AS baseMicro, r.retail_micro AS retailMicro, r.savings_micro AS savingsMicro,
              r.total_micro AS totalMicro, r.def_micro AS defMicro, r.gst_micro AS gstMicro, r.pst_micro AS pstMicro, r.rn
         FROM ranked r
         JOIN fuel_price_sites s ON s.id = r.site_id
        WHERE r.rn <= 2`,
    )
    .bind(network, network)
    .all<RankedQuote>()

  const previous = new Map<string, RankedQuote>()
  const latest: RankedQuote[] = []
  for (const row of results) {
    const key = `${row.siteId}\0${row.product}`
    if (row.rn === 2) previous.set(key, row)
    else latest.push(row)
  }

  const views: FuelPriceQuoteView[] = []
  for (const row of latest) {
    if (!isNetwork(row.network)) continue
    const keep = product === 'all' ? true : product === 'diesel' ? isDefaultDiesel(row.network, row.product) : row.product.toLowerCase() === product.toLowerCase()
    if (!keep) continue
    const prev = previous.get(`${row.siteId}\0${row.product}`)
    views.push({
      siteId: row.siteId,
      network: row.network,
      siteKey: row.siteKey,
      name: row.name,
      region: row.region,
      city: row.city,
      storeNo: row.storeNo,
      locType: row.locType,
      pinned: row.pinned === 1,
      note: row.note,
      product: row.product,
      asOf: row.asOf,
      currency: row.currency,
      unit: row.unit,
      priceMicro: row.priceMicro,
      previousAsOf: prev?.asOf ?? null,
      previousPriceMicro: prev?.priceMicro ?? null,
      baseMicro: row.baseMicro,
      retailMicro: row.retailMicro,
      savingsMicro: row.savingsMicro,
      totalMicro: row.totalMicro,
      defMicro: row.defMicro,
      gstMicro: row.gstMicro,
      pstMicro: row.pstMicro,
    })
  }

  const fx = await db
    .prepare(`SELECT rate_date AS rateDate, rate_micro AS rateMicro FROM fx_rates WHERE pair = 'USDCAD' ORDER BY rate_date DESC LIMIT 1`)
    .first<{ rateDate: string; rateMicro: number }>()
  const asOf = views.reduce<string | null>((max, r) => (max == null || r.asOf > max ? r.asOf : max), null)
  const count = asOf
    ? await db
        .prepare(`SELECT COUNT(*) AS n FROM fuel_price_uploads WHERE status = 'applied' AND as_of = ? AND (? = '' OR network = ?)`)
        .bind(asOf, network, network)
        .first<{ n: number }>()
    : null

  return c.json(
    assembleFuelPriceBoard(views, {
      pinnedOnly,
      region: region || null,
      q: q || null,
      fxRateMicro: fx?.rateMicro ?? null,
      fxRateDate: fx?.rateDate ?? null,
      uploadCount: count?.n ?? 0,
    }),
  )
})

fuelPriceRoutes.post('/fuel-prices/uploads', async (c) => {
  const form = await c.req.formData().catch(() => null)
  if (!form) return c.json({ error: 'Send the CSV files as multipart form data.' }, 422)
  const incoming = [...form.getAll('files'), ...form.getAll('file')]
  const files = incoming.filter((item): item is File => item instanceof File)
  if (!files.length) return c.json({ error: 'Choose one or more CSV files.' }, 422)
  if (files.length > 20) return c.json({ error: 'Upload at most 20 files at a time.' }, 422)

  const results = []
  for (const file of files) {
    results.push(await importFuelPriceFile(c.env.DB, c.env.FILES, { filename: file.name, bytes: await file.arrayBuffer() }))
  }
  return c.json({ files: results })
})

fuelPriceRoutes.get('/fuel-prices/uploads', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT id, filename, network, as_of AS asOf, status, row_count AS rowCount, error, created_at AS createdAt
       FROM fuel_price_uploads ORDER BY created_at DESC LIMIT 30`,
  ).all<FuelPriceUploadRow>()
  return c.json(results)
})

fuelPriceRoutes.post('/fuel-prices/sites/:id/pin', async (c) => {
  const body = Pin.safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'Say whether the stop is pinned.' }, 422)
  const id = c.req.param('id')
  const db = c.env.DB
  const exists = await db.prepare(`SELECT id FROM fuel_price_sites WHERE id = ?`).bind(id).first()
  if (!exists) return c.json({ error: 'Stop not found.' }, 404)
  if (body.data.note !== undefined) {
    await db
      .prepare(`UPDATE fuel_price_sites SET pinned = ?, note = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`)
      .bind(body.data.pinned ? 1 : 0, body.data.note, id)
      .run()
  } else {
    await db
      .prepare(`UPDATE fuel_price_sites SET pinned = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`)
      .bind(body.data.pinned ? 1 : 0, id)
      .run()
  }
  const row = await db.prepare(`SELECT id, pinned, note FROM fuel_price_sites WHERE id = ?`).bind(id).first<{ id: string; pinned: number; note: string | null }>()
  return c.json({ id: row!.id, pinned: row!.pinned === 1, note: row!.note })
})

fuelPriceRoutes.get('/fuel-prices/sites/:id/history', async (c) => {
  const id = c.req.param('id')
  const db = c.env.DB
  const site = await db
    .prepare(`SELECT id, name, region, network FROM fuel_price_sites WHERE id = ?`)
    .bind(id)
    .first<{ id: string; name: string; region: string; network: FuelPriceNetwork }>()
  if (!site || !isNetwork(site.network)) return c.json({ error: 'Stop not found.' }, 404)
  const product = (c.req.query('product') ?? '').trim()
  const { results } = await db
    .prepare(
      `SELECT as_of AS asOf, product, price_micro AS priceMicro, currency, unit
         FROM fuel_price_quotes WHERE site_id = ? AND (? = '' OR product = ?)
        ORDER BY product, as_of`,
    )
    .bind(id, product, product)
    .all<{ asOf: string; product: string; priceMicro: number; currency: 'CAD' | 'USD'; unit: 'L' | 'gal' }>()

  const points: FuelPriceHistoryPoint[] = []
  let lastProduct = ''
  let lastPrice: number | null = null
  for (const row of results) {
    const changeMicro = row.product === lastProduct && lastPrice != null ? row.priceMicro - lastPrice : null
    points.push({ ...row, changeMicro })
    lastProduct = row.product
    lastPrice = row.priceMicro
  }
  const history: FuelPriceHistory = { site, points }
  return c.json(history)
})
