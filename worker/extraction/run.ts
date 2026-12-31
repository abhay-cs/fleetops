// Extraction runner: claims a `received` document, reads its photo(s) from R2, calls the model, stores the immutable
// extraction and a draft record for review (a work order from one photo, a trip envelope from its front and back). Each document arrives as a message on the extraction Queue (jobs/scheduled.ts);
// the per-minute cron only sweeps up documents whose message was lost or whose run crashed.
import { changeStmt } from '../lib/changes'
import { uuidv7 } from '../lib/ids'
import { attachFuelToTrip } from '../fuelPurchases/attach'
import { loadTripContext } from '../trips/context'
import { enqueueTripVerification } from '../verify/queue'
import { overBudget } from './budget'
import { ExtractionError, type ModelImage } from './openrouter'
import { createDraftTrip, readTripSheet } from './tripSheet'
import { createDraftWorkOrder, readWorkOrder } from './workOrder'

const IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp'])

/** Document types with an extractor. Others (purchase orders, fuel receipts) are stored and stay `received`. */
export const EXTRACTABLE = ['work_order', 'trip_sheet']
export const MAX_ATTEMPTS = 3

export interface ExtractionMessage {
  documentId: string
}

interface Claimed {
  id: string
  doc_type: string
  r2_key: string
}

const TYPES_SQL = EXTRACTABLE.map(() => '?').join(',')

/** Atomic: only one runner gets a document, however many messages or sweeps point at it. */
export async function claimDocument(db: D1Database, id: string): Promise<Claimed | null> {
  return db
    .prepare(
      `UPDATE documents SET status = 'extracting', extracting_since = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = ? AND status = 'received' AND held_reason IS NULL AND r2_key IS NOT NULL AND doc_type IN (${TYPES_SQL})
       RETURNING id, doc_type, r2_key`,
    )
    .bind(id, ...EXTRACTABLE)
    .first<Claimed>()
}

async function fail(db: D1Database, id: string, reason: string) {
  console.error(JSON.stringify({ job: 'extraction', documentId: id, failed: reason.slice(0, 200) }))
  await db.batch([db.prepare(`UPDATE documents SET status = 'failed' WHERE id = ?`).bind(id), changeStmt(db, 'documents', id)])
}

export type ExtractionOutcome = 'done' | 'failed' | 'retry' | 'skipped'

/**
 * Runs one document end to end. A retryable error (rate limit, model hiccup) puts the document back to `received` and
 * returns 'retry', unless this is the last attempt, in which case it is marked failed.
 */
export async function extractDocument(env: Env, id: string, opts: { lastAttempt: boolean }, fetcher?: typeof fetch): Promise<ExtractionOutcome> {
  const doc = await claimDocument(env.DB, id)
  if (!doc) return 'skipped'
  // The month's model budget is spent: keep the photo, don't read it (it waits like a photo over the scan count).
  if (await overBudget(env)) {
    await env.DB.batch([env.DB.prepare(`UPDATE documents SET status = 'received', extracting_since = NULL, held_reason = 'monthly_limit' WHERE id = ?`).bind(doc.id), changeStmt(env.DB, 'documents', doc.id)])
    return 'skipped'
  }
  const photos = await loadPhotos(env, doc)
  if ('error' in photos) {
    await fail(env.DB, doc.id, photos.error)
    return 'failed'
  }

  try {
    if (doc.doc_type === 'trip_sheet') await draftTripSheet(env, doc.id, photos.images, fetcher)
    else await draftWorkOrder(env, doc.id, photos.images[0]!, fetcher)
    return 'done'
  } catch (err) {
    if (err instanceof ExtractionError && err.retryable && !opts.lastAttempt) {
      await env.DB.prepare(`UPDATE documents SET status = 'received', extracting_since = NULL WHERE id = ?`).bind(doc.id).run()
      return 'retry'
    }
    await fail(env.DB, doc.id, err instanceof ExtractionError ? err.message : `unexpected: ${String(err)}`)
    return 'failed'
  }
}

/** The photo(s) to read: a trip envelope's front then back (document_pages), else the document's one photo. */
async function loadPhotos(env: Env, doc: Claimed): Promise<{ images: ModelImage[] } | { error: string }> {
  let pages: { r2_key: string; mime: string | null }[] = []
  if (doc.doc_type === 'trip_sheet') {
    pages = (
      await env.DB
        .prepare(`SELECT r2_key, mime FROM document_pages WHERE document_id = ? ORDER BY CASE side WHEN 'front' THEN 0 WHEN 'back' THEN 1 ELSE 2 END, page_no LIMIT 2`)
        .bind(doc.id)
        .all<{ r2_key: string; mime: string | null }>()
    ).results
  }
  if (!pages.length) pages = [{ r2_key: doc.r2_key, mime: null }]
  const images: ModelImage[] = []
  for (const p of pages) {
    const obj = await env.FILES.get(p.r2_key)
    if (!obj) return { error: 'photo missing from storage' }
    const mime = obj.httpMetadata?.contentType || p.mime || ''
    if (!IMAGE_MIMES.has(mime)) return { error: `unsupported file type ${mime || 'unknown'}` }
    images.push({ bytes: await obj.arrayBuffer(), mime })
  }
  return { images }
}

async function draftWorkOrder(env: Env, documentId: string, image: ModelImage, fetcher?: typeof fetch) {
  const { extraction, result } = await readWorkOrder(env, image, fetcher)
  // Blank fields carry no confidence: they are not "uncertain reads", just empty.
  const confidence = Object.fromEntries(Object.entries(extraction).filter(([, v]) => v.value != null).map(([k, v]) => [k, v.confidence]))
  // Record first, then flip the document: if the batch fails midway the document is marked failed below, not half-approved.
  const workOrderId = await createDraftWorkOrder(env.DB, documentId, extraction)
  await env.DB.batch([
    env.DB
      .prepare(`INSERT INTO extractions (id, document_id, model, raw_output, field_confidence, cost_micro) VALUES (?, ?, ?, ?, ?, ?)`)
      .bind(uuidv7(), documentId, result.model, JSON.stringify(extraction), JSON.stringify(confidence), result.costUsd == null ? null : Math.round(result.costUsd * 1_000_000)),
    env.DB.prepare(`UPDATE documents SET status = 'needs_review' WHERE id = ?`).bind(documentId),
    changeStmt(env.DB, 'documents', documentId),
    changeStmt(env.DB, 'work_orders', workOrderId),
  ])
}

/** One model call for both sides, then one atomic write (trip, flags, extraction, document status). */
async function draftTripSheet(env: Env, documentId: string, images: ModelImage[], fetcher?: typeof fetch) {
  const { extraction, modelJson, result } = await readTripSheet(env, images, fetcher)
  const { tripId } = await createDraftTrip(env.DB, documentId, extraction, await loadTripContext(env.DB), { model: result.model, costUsd: result.costUsd, modelJson, pages: images.length })
  // The trip is saved and waiting for review; what follows only adds to it, so a hiccup here never fails the document.
  try {
    await attachFuelToTrip(env.DB, tripId, env.SAMSARA_QUEUE) // fuel bought in these dates on this truck / its trailers
    await enqueueTripVerification(env.SAMSARA_QUEUE, [tripId]) // odometer, driver and distance against Samsara
  } catch (err) {
    console.warn(JSON.stringify({ job: 'extraction', documentId, tripId, afterRead: String(err).slice(0, 200) }))
  }
}

/** Photos read this calendar month (UTC) for a document type. Manual entries and held photos don't count. */
export async function scansUsed(db: D1Database, docType: string, excludeId: string | null = null): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM documents WHERE doc_type = ? AND source_channel <> 'manual' AND held_reason IS NULL
         AND created_at >= strftime('%Y-%m-01T00:00:00.000Z', 'now') AND id <> ?`,
    )
    .bind(docType, excludeId ?? '')
    .first<{ n: number }>()
  return row?.n ?? 0
}

export async function scanLimit(db: D1Database, docType: string): Promise<number | null> {
  return (await db.prepare(`SELECT monthly_limit AS n FROM capture_limits WHERE doc_type = ?`).bind(docType).first<{ n: number }>())?.n ?? null
}

export type EnqueueResult = 'queued' | 'held' | 'no_extractor'

/** Sends a document to the extraction Queue if it has an extractor and the month's scan limit isn't used up. Over the
 * limit the photo is kept but not read (held_reason), for manual entry or next month. */
export async function enqueueExtraction(env: Env, documentId: string, docType: string): Promise<EnqueueResult> {
  if (!EXTRACTABLE.includes(docType)) return 'no_extractor'
  const limit = await scanLimit(env.DB, docType)
  if ((limit != null && (await scansUsed(env.DB, docType, documentId)) >= limit) || (await overBudget(env))) {
    await env.DB.batch([env.DB.prepare(`UPDATE documents SET held_reason = 'monthly_limit' WHERE id = ?`).bind(documentId), changeStmt(env.DB, 'documents', documentId)])
    return 'held'
  }
  await env.EXTRACTION_QUEUE.send({ documentId } satisfies ExtractionMessage)
  return 'queued'
}

/**
 * Cron safety net: re-sends documents still `received` a few minutes after upload (message lost) and resets runs stuck
 * in `extracting` (Worker crashed mid-call). The atomic claim makes a duplicate message harmless.
 */
export async function sweepExtraction(env: Env): Promise<number> {
  await env.DB
    .prepare(
      `UPDATE documents SET status = 'received', extracting_since = NULL
       WHERE status = 'extracting' AND extracting_since < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-10 minutes')`,
    )
    .run()
  const { results } = await env.DB
    .prepare(
      `SELECT id FROM documents WHERE status = 'received' AND held_reason IS NULL AND r2_key IS NOT NULL AND doc_type IN (${TYPES_SQL})
         AND created_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-5 minutes') ORDER BY created_at LIMIT 50`,
    )
    .bind(...EXTRACTABLE)
    .all<{ id: string }>()
  if (results.length) await env.EXTRACTION_QUEUE.sendBatch(results.map((r) => ({ body: { documentId: r.id } satisfies ExtractionMessage })))
  return results.length
}

/** Processes every waiting document in this invocation, oldest first (tests and local runs without a Queue). */
export async function runExtractionBatch(env: Env, fetcher?: typeof fetch, limit = 3): Promise<number> {
  const { results } = await env.DB
    .prepare(`SELECT id FROM documents WHERE status = 'received' AND held_reason IS NULL AND r2_key IS NOT NULL AND doc_type IN (${TYPES_SQL}) ORDER BY created_at LIMIT ?`)
    .bind(...EXTRACTABLE, limit)
    .all<{ id: string }>()
  let claimed = 0
  for (const r of results) if ((await extractDocument(env, r.id, { lastAttempt: true }, fetcher)) !== 'skipped') claimed++
  return claimed
}
