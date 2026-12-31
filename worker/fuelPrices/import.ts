// Apply one morning price file: archive the CSV, then upsert that day's quotes.
// A second copy of a file already applied is skipped. An empty or failed file does not delete stored prices.
import {
  parseFuelPriceFile,
  type FuelPriceFileResult,
  type FuelPriceNetwork,
  type ParsedFuelFile,
  type ParsedFuelQuote,
} from '../../shared/fuelPrices'
import { uuidv7 } from '../lib/ids'

const CHUNK = 40

async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

async function runChunked(db: D1Database, stmts: D1PreparedStatement[]) {
  for (let i = 0; i < stmts.length; i += CHUNK) await db.batch(stmts.slice(i, i + CHUNK))
}

async function archive(bucket: R2Bucket, id: string, bytes: ArrayBuffer): Promise<string | null> {
  const key = `fuel-prices/${id}.csv`
  try {
    await bucket.put(key, bytes, { httpMetadata: { contentType: 'text/csv' } })
    return key
  } catch (err) {
    console.error(JSON.stringify({ route: 'fuel-prices', error: String(err).slice(0, 200) }))
    return null
  }
}

function result(filename: string, status: FuelPriceFileResult['status'], extra: Partial<FuelPriceFileResult> = {}): FuelPriceFileResult {
  return { filename, status, network: null, asOf: null, rowCount: 0, error: null, ...extra }
}

/** Insert or replace the stops in one parsed file. Sites missing from the file are left alone. */
async function applyQuotes(db: D1Database, uploadId: string, file: ParsedFuelFile) {
  const sites = new Map<string, ParsedFuelQuote>()
  for (const q of file.quotes) sites.set(q.siteKey, q)
  const siteStmts = [...sites.values()].map((q) =>
    db
      .prepare(
        `INSERT INTO fuel_price_sites (id, network, site_key, name, region, city, store_no, loc_type)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (network, site_key) DO UPDATE SET
           name = excluded.name,
           region = excluded.region,
           city = COALESCE(excluded.city, fuel_price_sites.city),
           store_no = COALESCE(excluded.store_no, fuel_price_sites.store_no),
           loc_type = COALESCE(excluded.loc_type, fuel_price_sites.loc_type),
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
      )
      .bind(uuidv7(), file.network, q.siteKey, q.name, q.region, q.city, q.storeNo, q.locType),
  )
  await runChunked(db, siteStmts)

  const { results } = await db
    .prepare(`SELECT id, site_key AS siteKey FROM fuel_price_sites WHERE network = ?`)
    .bind(file.network)
    .all<{ id: string; siteKey: string }>()
  const ids = new Map(results.map((r) => [r.siteKey, r.id]))

  const quoteStmts: D1PreparedStatement[] = []
  for (const q of file.quotes) {
    const siteId = ids.get(q.siteKey)
    if (!siteId) continue
    quoteStmts.push(
      db
        .prepare(
          `INSERT INTO fuel_price_quotes (
             id, site_id, upload_id, as_of, product, currency, unit,
             price_micro, base_micro, tax_micro, retail_micro, savings_micro, total_micro, def_micro,
             gst_micro, pst_micro
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (site_id, as_of, product) DO UPDATE SET
             upload_id = excluded.upload_id,
             currency = excluded.currency,
             unit = excluded.unit,
             price_micro = excluded.price_micro,
             base_micro = excluded.base_micro,
             tax_micro = excluded.tax_micro,
             retail_micro = excluded.retail_micro,
             savings_micro = excluded.savings_micro,
             total_micro = excluded.total_micro,
             def_micro = excluded.def_micro,
             gst_micro = excluded.gst_micro,
             pst_micro = excluded.pst_micro`,
        )
        .bind(
          uuidv7(),
          siteId,
          uploadId,
          q.asOf,
          q.product,
          file.currency,
          file.unit,
          q.priceMicro,
          q.baseMicro,
          q.taxMicro,
          q.retailMicro,
          q.savingsMicro,
          q.totalMicro,
          q.defMicro,
          q.gstMicro,
          q.pstMicro,
        ),
    )
  }
  await runChunked(db, quoteStmts)
}

export async function importFuelPriceFile(db: D1Database, bucket: R2Bucket, file: { filename: string; bytes: ArrayBuffer }): Promise<FuelPriceFileResult> {
  const filename = file.filename.trim() || 'upload.csv'
  if (file.bytes.byteLength > 5_000_000) return result(filename, 'failed', { error: 'That file is larger than 5 MB.' })
  if (file.bytes.byteLength === 0) return result(filename, 'failed', { error: 'That file is empty.' })

  const sha = await sha256Hex(file.bytes)
  const prior = await db
    .prepare(`SELECT network, as_of AS asOf, row_count AS rowCount, status FROM fuel_price_uploads WHERE sha256 = ? AND status = 'applied' LIMIT 1`)
    .bind(sha)
    .first<{ network: FuelPriceNetwork | null; asOf: string | null; rowCount: number; status: string }>()
  if (prior) return result(filename, 'skipped', { network: prior.network, asOf: prior.asOf, rowCount: prior.rowCount, error: 'This file was already imported.' })

  const text = new TextDecoder().decode(file.bytes)
  const parsed = parseFuelPriceFile(text, filename)
  const id = uuidv7()
  const r2Key = await archive(bucket, id, file.bytes)

  if (!parsed.ok) {
    await db
      .prepare(`INSERT INTO fuel_price_uploads (id, filename, sha256, row_count, status, error, r2_key) VALUES (?, ?, ?, 0, 'failed', ?, ?)`)
      .bind(id, filename, sha, parsed.error, r2Key)
      .run()
    return result(filename, 'failed', { error: parsed.error })
  }

  const report = parsed.file
  if (!report.quotes.length) {
    const missing = /not found/i.test(report.emptyReason ?? '')
    const status = missing ? 'failed' : 'empty'
    await db
      .prepare(
        `INSERT INTO fuel_price_uploads (id, filename, sha256, network, as_of, account, product_label, currency, unit, row_count, status, error, r2_key)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
      )
      .bind(id, filename, sha, report.network, report.asOf, report.account, report.productLabel, report.currency, report.unit, status, report.emptyReason, r2Key)
      .run()
    return result(filename, status, { network: report.network, asOf: report.asOf, error: report.emptyReason })
  }

  await db
    .prepare(
      `INSERT INTO fuel_price_uploads (id, filename, sha256, network, as_of, account, product_label, currency, unit, row_count, status, r2_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'applied', ?)`,
    )
    .bind(id, filename, sha, report.network, report.asOf, report.account, report.productLabel, report.currency, report.unit, report.quotes.length, r2Key)
    .run()
  await applyQuotes(db, id, report)
  return result(filename, 'applied', { network: report.network, asOf: report.asOf, rowCount: report.quotes.length })
}
