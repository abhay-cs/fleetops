// Save one Petro-Pass purchases file (the weekly file, or the card report as xlsx, CSV or PDF): archive the original, read
// the purchases, and store the ones not already saved.
// Nothing waits for approval. A purchase on a card with no truck yet is saved too and shows "truck not set" until the
// card is added to the card list. Uploading the same file again, an overlapping range, or the PDF and Excel of the same report never double-counts.
import { pickRate, toCadMoney } from '../../shared/fx'
import { parseCsv } from '../../shared/fuelPrices'
import { parsePurchaseRows, type ParsedPurchase } from '../../shared/fuelPurchases'
import type { FuelUploadResult } from '../../shared/types'
import { changeStmt } from '../lib/changes'
import { uuidv7 } from '../lib/ids'
import { attachFuelForUnits } from './attach'
import { PdfError, readPdf } from './pdf'
import { readXlsx, XlsxError } from './xlsx'

const CHUNK = 40
const CONTENT_TYPE: Record<string, string> = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
  csv: 'text/csv',
}
const DAY_MS = 86_400_000

async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

async function runChunked(db: D1Database, stmts: D1PreparedStatement[]) {
  for (let i = 0; i < stmts.length; i += CHUNK) await db.batch(stmts.slice(i, i + CHUNK))
}

async function archive(bucket: R2Bucket, id: string, bytes: ArrayBuffer, ext: string): Promise<string | null> {
  const key = `fuel-purchases/${id}.${ext}`
  try {
    await bucket.put(key, bytes, { httpMetadata: { contentType: CONTENT_TYPE[ext] ?? 'application/octet-stream' } })
    return key
  } catch (err) {
    console.error(JSON.stringify({ route: 'fuel-purchases', error: String(err).slice(0, 200) }))
    return null
  }
}

function result(filename: string, status: FuelUploadResult['status'], extra: Partial<FuelUploadResult> = {}): FuelUploadResult {
  return { filename, status, account: null, periodFrom: null, periodTo: null, rowCount: 0, newCount: 0, duplicateCount: 0, unassignedCount: 0, problems: [], notFuel: [], error: null, ...extra }
}

const insertPurchase = (db: D1Database) =>
  db.prepare(
    `INSERT OR IGNORE INTO fuel_purchases (
       id, upload_id, card, unit_id, purchased_at, local_date, local_time, station, city, region, country,
       product_raw, kind, litres, gross_minor, discount_minor, gst_minor, pst_minor, odometer_raw, misc_raw, driver_raw,
       dedupe_key, amount_original_minor, currency_original, currency_source, amount_cad_minor, fx_rate_micro, fx_rate_date,
       fx_provisional, review_status, approved_by, approved_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )

export async function importFuelFile(db: D1Database, bucket: R2Bucket, file: { filename: string; bytes: ArrayBuffer }, queue?: Queue): Promise<FuelUploadResult> {
  const filename = file.filename.trim() || 'upload'
  if (file.bytes.byteLength > 5_000_000) return result(filename, 'failed', { error: 'That file is larger than 5 MB.' })
  if (file.bytes.byteLength === 0) return result(filename, 'failed', { error: 'That file is empty.' })

  const sha = await sha256Hex(file.bytes)
  const prior = await db
    .prepare(`SELECT account, period_from AS periodFrom, period_to AS periodTo, row_count AS rowCount FROM fuel_uploads WHERE sha256 = ? AND status = 'applied' LIMIT 1`)
    .bind(sha)
    .first<{ account: string | null; periodFrom: string | null; periodTo: string | null; rowCount: number }>()
  if (prior) return result(filename, 'skipped', { ...prior, error: 'This exact file was already uploaded. Nothing was added.' })

  const head = new Uint8Array(file.bytes, 0, 4)
  const ext = head[0] === 0x50 && head[1] === 0x4b ? 'xlsx' : String.fromCharCode(...head) === '%PDF' ? 'pdf' : 'csv'
  const id = uuidv7()
  const failed = async (error: string, r2Key: string | null = null) => {
    await db.prepare(`INSERT INTO fuel_uploads (id, filename, sha256, r2_key, status, error) VALUES (?, ?, ?, ?, 'failed', ?)`).bind(id, filename, sha, r2Key, error).run()
    return result(filename, 'failed', { error })
  }
  if (head[0] === 0xd0 && head[1] === 0xcf) return failed('Old .xls files are not supported. Save it as .xlsx or CSV and upload again.')

  let rows
  try {
    rows = ext === 'xlsx' ? readXlsx(new Uint8Array(file.bytes)) : ext === 'pdf' ? await readPdf(new Uint8Array(file.bytes)) : parseCsv(new TextDecoder().decode(file.bytes))
  } catch (err) {
    return failed(err instanceof XlsxError || err instanceof PdfError ? err.message : 'That file could not be read.')
  }
  const r2Key = await archive(bucket, id, file.bytes, ext)
  const parsed = parsePurchaseRows(rows)
  if (!parsed.ok) return failed(parsed.error, r2Key)
  const report = parsed.file
  if (!report.purchases.length) {
    await db
      .prepare(`INSERT INTO fuel_uploads (id, filename, sha256, r2_key, account, status, error) VALUES (?, ?, ?, ?, ?, 'empty', 'There are no purchases in this file.')`)
      .bind(id, filename, sha, r2Key, report.account)
      .run()
    return result(filename, 'empty', { account: report.account, error: 'There are no purchases in this file.', problems: report.problems, notFuel: report.notFuel })
  }

  // Which purchases are already saved: the file's own days, a day either side.
  const times = report.purchases.map((p) => Date.parse(p.purchasedAt))
  const { results: have } = await db
    .prepare(`SELECT dedupe_key AS k FROM fuel_purchases WHERE purchased_at BETWEEN ? AND ?`)
    .bind(new Date(Math.min(...times) - DAY_MS).toISOString(), new Date(Math.max(...times) + DAY_MS).toISOString())
    .all<{ k: string }>()
  const saved = new Set(have.map((r) => r.k))
  const fresh: ParsedPurchase[] = report.purchases.filter((p) => !saved.has(p.dedupeKey))

  const { results: cardRows } = await db.prepare(`SELECT card, unit_id AS unitId, cancelled_on AS cancelledOn FROM fuel_cards`).all<{ card: string; unitId: string | null; cancelledOn: string | null }>()
  const unitOf = new Map(cardRows.filter((c) => c.unitId).map((c) => [c.card, c.unitId!]))
  const cancelledOn = new Map(cardRows.filter((c) => c.cancelledOn).map((c) => [c.card, c.cancelledOn!]))

  // One FX load for the whole file — a US card report is hundreds of rows; a D1 round-trip per purchase times out.
  const needsUsd = fresh.some((p) => p.country === 'US')
  const rates = needsUsd
    ? (
        await db
          .prepare(`SELECT rate_date AS date, rate_micro AS rateMicro FROM fx_rates WHERE pair = 'USDCAD' ORDER BY rate_date`)
          .all<{ date: string; rateMicro: number }>()
      ).results
    : []

  const now = new Date().toISOString()
  const batchId = uuidv7()
  const stmts: D1PreparedStatement[] = []
  const flag = (table: string, recordId: string, rule: string, severity: 'info' | 'warning', detail: string) =>
    db.prepare(`INSERT INTO data_flags (id, record_table, record_id, rule, severity, detail) VALUES (?, ?, ?, ?, ?, ?)`).bind(uuidv7(), table, recordId, rule, severity, detail)
  const flags: D1PreparedStatement[] = []
  let unassigned = 0
  const importRows: D1PreparedStatement[] = []

  for (const p of fresh) {
    const purchaseId = uuidv7()
    const unitId = unitOf.get(p.card) ?? null
    if (!unitId) unassigned++
    // The file prints no currency. A Canadian station is CAD; a US one is assumed USD and flagged.
    const currency = p.country === 'US' ? 'USD' : 'CAD'
    const source = p.country === 'US' ? 'assumed' : 'explicit'
    const money = toCadMoney(p.netMinor, currency, source, p.localDate, currency === 'USD' ? pickRate(rates, p.localDate) : null)
    stmts.push(
      insertPurchase(db).bind(
        purchaseId, id, p.card, unitId, p.purchasedAt, p.localDate, p.localTime, p.station, p.city, p.region, p.country,
        p.productRaw, p.kind, p.litres, p.grossMinor, p.discountMinor, p.gstMinor, p.pstMinor, p.odometerRaw, p.miscRaw, p.driverRaw,
        p.dedupeKey, money.amountOriginalMinor, money.currencyOriginal, money.currencySource, money.amountCadMinor, money.fxRateMicro, money.fxRateDate,
        money.fxProvisional ? 1 : 0, unitId ? 'approved' : 'needs_review', unitId ? 'petro_pass_file' : null, unitId ? now : null,
      ),
    )
    importRows.push(
      db
        .prepare(`INSERT INTO import_rows (id, batch_id, row_number, raw_json, target_table, target_id, status) VALUES (?, ?, ?, ?, 'fuel_purchases', ?, 'imported')`)
        .bind(uuidv7(), batchId, p.rowNumber, JSON.stringify(p.raw), purchaseId),
    )
    if (p.country === 'US') flags.push(flag('fuel_purchases', purchaseId, 'currency_assumed', 'warning', `Bought in ${p.region}: the file shows no currency, so the amount is read as US dollars.`))
    if (p.timeAssumed) flags.push(flag('fuel_purchases', purchaseId, 'time_assumed', 'info', p.localTime ? `No time zone known for ${p.region || 'this station'}: the time is read as UTC.` : 'No time in the file: read as noon.'))
    const off = cancelledOn.get(p.card)
    if (off && p.localDate >= off) flags.push(flag('fuel_purchases', purchaseId, 'card_cancelled', 'warning', cancelledDetail(p.card, off)))
  }
  for (const problem of report.problems) flags.push(flag('fuel_uploads', id, 'file_problem', 'warning', problem))

  // upload_id is a FK, so the upload row must exist before purchases. Mark applied only after the rows land; on failure
  // undo so a stuck "applied" file cannot block the next upload of the same bytes.
  await db
    .prepare(
      `INSERT INTO fuel_uploads (id, filename, sha256, r2_key, account, period_from, period_to, row_count, new_count, duplicate_count, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'applied')`,
    )
    .bind(id, filename, sha, r2Key, report.account, report.periodFrom, report.periodTo, report.purchases.length, fresh.length, report.purchases.length - fresh.length)
    .run()
  try {
    await db.prepare(`INSERT INTO import_batches (id, source_file, sheet_name, row_count) VALUES (?, ?, NULL, ?)`).bind(batchId, filename, fresh.length).run()
    await runChunked(db, stmts)
    await runChunked(db, importRows)
    await runChunked(db, [...flags, changeStmt(db, 'fuel'), ...(flags.length ? [changeStmt(db, 'flags')] : [])])
  } catch (err) {
    await db.batch([
      db.prepare(`DELETE FROM data_flags WHERE record_table = 'fuel_purchases' AND record_id IN (SELECT id FROM fuel_purchases WHERE upload_id = ?)`).bind(id),
      db.prepare(`DELETE FROM import_rows WHERE batch_id = ?`).bind(batchId),
      db.prepare(`DELETE FROM import_batches WHERE id = ?`).bind(batchId),
      db.prepare(`DELETE FROM fuel_purchases WHERE upload_id = ?`).bind(id),
      db.prepare(`UPDATE fuel_uploads SET status = 'failed', error = ?, new_count = 0 WHERE id = ?`).bind('Saving the purchases failed. Try uploading again.', id),
    ])
    console.error(JSON.stringify({ route: 'fuel-purchases', error: String(err).slice(0, 300) }))
    return result(filename, 'failed', { error: 'Saving the purchases failed. Try uploading again.' })
  }
  // A trip sheet that was read before this file arrived picks up its purchases now.
  await attachFuelForUnits(db, [...new Set(fresh.map((p) => unitOf.get(p.card)).filter((u): u is string => !!u))], queue)

  return result(filename, 'applied', {
    account: report.account,
    periodFrom: report.periodFrom,
    periodTo: report.periodTo,
    rowCount: report.purchases.length,
    newCount: fresh.length,
    duplicateCount: report.purchases.length - fresh.length,
    unassignedCount: unassigned,
    problems: report.problems,
    notFuel: report.notFuel,
  })
}

/**
 * Put a card in a truck (or take it out). Saved purchases on that card that have no truck yet get it. With `from`, the
 * card's purchases on or after that date move to the new truck too (a card that changed trucks); without it, a truck
 * already on a purchase is never rewritten. Purchases a trip has already picked up are left alone.
 */
export const cancelledDetail = (card: string, on: string) => `Card ${card} was cancelled on ${on}, but this purchase was made on it after that. Check who used it.`

/**
 * Cancel a card from a date (or reactivate it, `on` null) and re-flag its purchases: each one on or after the date gets
 * a card_cancelled flag; open flags from an earlier cancel date are replaced.
 */
export function cancelCardStmts(db: D1Database, card: string, on: string | null, user: string): D1PreparedStatement[] {
  return [
    db
      .prepare(`INSERT INTO fuel_cards (card, cancelled_on) VALUES (?, ?) ON CONFLICT (card) DO UPDATE SET cancelled_on = excluded.cancelled_on, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`)
      .bind(card, on),
    db.prepare(`DELETE FROM data_flags WHERE rule = 'card_cancelled' AND status = 'open' AND record_table = 'fuel_purchases' AND record_id IN (SELECT id FROM fuel_purchases WHERE card = ?)`).bind(card),
    ...(on
      ? [
          db
            .prepare(
              `INSERT INTO data_flags (id, record_table, record_id, rule, severity, detail)
               SELECT lower(hex(randomblob(16))), 'fuel_purchases', id, 'card_cancelled', 'warning', ? FROM fuel_purchases WHERE card = ? AND local_date >= ?`,
            )
            .bind(cancelledDetail(card, on), card, on),
        ]
      : []),
    db
      .prepare(`INSERT INTO field_corrections (id, document_id, record_table, record_id, field, old_value, new_value, corrected_by) VALUES (?, NULL, 'fuel_cards', ?, 'cancelledOn', NULL, ?, ?)`)
      .bind(uuidv7(), card, on, user),
    changeStmt(db, 'fuel'),
    changeStmt(db, 'flags'),
  ]
}

/**
 * Put a card in a truck (or no truck, `unitId` null: new purchases then wait for one). Purchases with no truck fill in.
 * With `from` (the card moved trucks that day), every purchase on or after it moves to the new truck, attached to a trip
 * or not; earlier ones stay with the old truck. Both trucks' trips are re-matched afterwards.
 */
export async function setCardUnit(db: D1Database, card: string, unitId: string | null, note: string | null, from: string | null, queue?: Queue): Promise<number> {
  const now = new Date().toISOString()
  const before = (await db.prepare(`SELECT unit_id AS u FROM fuel_cards WHERE card = ?`).bind(card).first<{ u: string | null }>())?.u ?? null
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO fuel_cards (card, unit_id, note) VALUES (?, ?, ?)
         ON CONFLICT (card) DO UPDATE SET unit_id = excluded.unit_id, note = COALESCE(excluded.note, fuel_cards.note), updated_at = ?`,
      )
      .bind(card, unitId, note, now),
  ]
  if (unitId) {
    stmts.push(
      db
        .prepare(
          `UPDATE fuel_purchases SET unit_id = ?, review_status = 'approved', approved_by = 'card list', approved_at = ?, updated_at = ?
            WHERE card = ? AND (unit_id IS NULL OR (? IS NOT NULL AND local_date >= ?))`,
        )
        .bind(unitId, now, now, card, from, from),
    )
  }
  stmts.push(changeStmt(db, 'fuel'))
  const out = await db.batch(stmts)
  if (unitId) await attachFuelForUnits(db, [...new Set([unitId, ...(from && before && before !== unitId ? [before] : [])])], queue)
  return unitId ? (out[1]?.meta.changes ?? 0) : 0
}
