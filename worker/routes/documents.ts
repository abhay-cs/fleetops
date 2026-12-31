// Document capture: upload a photo (web; Telegram goes through the same capture/store.ts), list the review queue,
// serve the photo, reject. Extraction runs from the Queue (worker/extraction/run.ts); this route only stores and queues.
import { Hono } from 'hono'
import { z } from 'zod'
import type { DataFlag, DocStatus, DocType, DocumentDetail, DocumentSummary, FieldKind, ReviewField, ScanUsage, SourceChannel } from '../../shared/types'
import type { AppEnv } from '../auth/access'
import { DuplicatePhotoError, MAX_PHOTO_BYTES, PHOTO_MIMES, storeDocument } from '../capture/store'
import { scanLimit, scansUsed } from '../extraction/run'
import { changeStmt } from '../lib/changes'
import { uuidv7 } from '../lib/ids'
import { linkIndexOf, toTrip } from '../../shared/tripModel'
import { buildTripWorld, loadTripRows, newTripId, tripSaveStmts } from '../trips/repo'

export const documentRoutes = new Hono<AppEnv>()

const DOC_TYPES: DocType[] = ['work_order', 'purchase_order', 'trip_sheet', 'fuel_receipt']
const QUEUE: DocStatus[] = ['needs_review', 'received', 'extracting', 'failed']
const LOW_CONFIDENCE = 0.7

interface DocRow {
  id: string
  docType: DocType
  sourceChannel: SourceChannel
  status: DocStatus
  originalFilename: string | null
  submittedBy: string | null
  createdAt: string
  recordTable: 'work_orders' | 'trips' | null
  recordId: string | null
  recordLabel: string | null
  openFlags: number
  confidence: string | null
  heldReason: 'monthly_limit' | null
}

// Work orders and trip envelopes have extractors; purchase orders join the same query later.
const DOC_SQL = `SELECT d.id, d.doc_type AS docType, d.source_channel AS sourceChannel, d.status, d.original_filename AS originalFilename, d.held_reason AS heldReason,
       d.submitted_by AS submittedBy, d.created_at AS createdAt, COALESCE(w.id, tr.id) AS recordId,
       CASE WHEN w.id IS NOT NULL THEN 'work_orders' WHEN tr.id IS NOT NULL THEN 'trips' END AS recordTable,
       -- "7125 · 2026-07-27": the sheet's number isn't shown anywhere (it repeats and isn't used)
       COALESCE(
         NULLIF(TRIM(COALESCE(w.raw_unit_text, '') || COALESCE(' · ' || w.opened_on, ''), ' ·'), ''),
         'Trip ' || COALESCE((SELECT n.number FROM trip_numbers n WHERE n.trip_id = tr.id ORDER BY n.position LIMIT 1), '—') || ' · ' ||
           COALESCE((SELECT uu.unit_number FROM units uu WHERE uu.id = tr.unit_id), NULLIF(tr.raw_unit_text, ''), '?')
       ) AS recordLabel,
       (SELECT COUNT(*) FROM data_flags f WHERE f.status = 'open' AND ((f.record_table = 'work_orders' AND f.record_id = w.id) OR (f.record_table = 'trips' AND f.record_id = tr.id))) AS openFlags,
       (SELECT field_confidence FROM extractions e WHERE e.document_id = d.id ORDER BY e.created_at DESC LIMIT 1) AS confidence
  FROM documents d LEFT JOIN work_orders w ON w.document_id = d.id LEFT JOIN trips tr ON tr.document_id = d.id`

function lowConfidenceCount(json: string | null, table: DocRow['recordTable']): number {
  if (!json) return 0
  try {
    // Only fields the reviewer can see; the model still reads a few the screen no longer shows (odometer, amount...).
    // A trip envelope's confidence is keyed by what the screen shows ("odometerEndKm", "fuel.2.qty").
    const shown = new Set(WO_FIELDS.map((f) => f.key))
    return Object.entries(JSON.parse(json) as Record<string, number>).filter(([k, c]) => (table === 'trips' || shown.has(k)) && typeof c === 'number' && c < LOW_CONFIDENCE).length
  } catch {
    return 0
  }
}

function toSummary(r: DocRow): DocumentSummary {
  return {
    id: r.id,
    docType: r.docType,
    sourceChannel: r.sourceChannel,
    status: r.status,
    originalFilename: r.originalFilename,
    submittedBy: r.submittedBy,
    createdAt: r.createdAt,
    recordTable: r.recordTable,
    recordId: r.recordId,
    recordLabel: r.recordId ? (r.recordLabel ?? (r.recordTable === 'trips' ? 'Trip' : 'Work order')) : null,
    openFlags: r.openFlags,
    lowConfidenceFields: lowConfidenceCount(r.confidence, r.recordTable),
    heldReason: r.heldReason,
    duplicateOf: null,
  }
}

documentRoutes.get('/documents', async (c) => {
  const status = c.req.query('status') ?? 'queue'
  const where = status === 'all' ? '' : status === 'queue' ? `WHERE d.status IN (${QUEUE.map(() => '?').join(',')})` : 'WHERE d.status = ?'
  const binds = status === 'all' ? [] : status === 'queue' ? QUEUE : [status]
  // Oldest first: first in, first reviewed.
  const { results } = await c.env.DB.prepare(`${DOC_SQL} ${where} ORDER BY d.created_at LIMIT 500`).bind(...binds).all<DocRow>()
  return c.json(results.map(toSummary))
})

const uploadSchema = z.object({ docType: z.enum(DOC_TYPES as [DocType, ...DocType[]]) })

/** Multipart: `docType`, `file`, and for a trip sheet optionally `back` (the envelope's back side). */
documentRoutes.post('/documents', async (c) => {
  const form = await c.req.formData()
  const parsed = uploadSchema.safeParse({ docType: form.get('docType') })
  if (!parsed.success) return c.json({ error: 'invalid_doc_type' }, 400)
  if (form.get('channel') === 'manual') {
    // Manual entry is the permanent fallback for a trip sheet: an empty draft trip to fill in at review.
    if (parsed.data.docType !== 'trip_sheet') return c.json({ error: 'manual_entry_not_available' }, 501)
    const docId = uuidv7()
    const tripId = newTripId()
    const today = new Date().toISOString().slice(0, 10)
    await c.env.DB.batch([
      c.env.DB.prepare(`INSERT INTO documents (id, doc_type, source_channel, status, submitted_by) VALUES (?, 'trip_sheet', 'manual', 'needs_review', ?)`).bind(docId, c.get('user').email),
      ...tripSaveStmts(c.env.DB, { id: tripId, tripNumbers: [], unitId: null, rawUnitText: '', drivers: [], startDate: today, endDate: today, startAt: `${today}T13:00:00.000Z`, endAt: `${today}T23:00:00.000Z`, odometerStartKm: null, odometerEndKm: null, personalKm: 0, rateMinorPerMile: null, dispatchIds: [], fuel: [], stops: [], expenses: [], layovers: [], samsaraKm: null, reviewStatus: 'draft', documentId: docId }),
      changeStmt(c.env.DB, 'documents', docId),
      changeStmt(c.env.DB, 'trips', tripId),
    ])
    const made = await c.env.DB.prepare(`${DOC_SQL} WHERE d.id = ?`).bind(docId).first<DocRow>()
    return c.json(toSummary(made!), 201)
  }
  const front = form.get('file')
  const back = parsed.data.docType === 'trip_sheet' ? form.get('back') : null
  if (!(front instanceof File)) return c.json({ error: 'file_required' }, 400)
  const files = back instanceof File ? [front, back] : [front]
  for (const f of files) {
    if (!PHOTO_MIMES.includes(f.type)) return c.json({ error: 'unsupported_file_type', allowed: PHOTO_MIMES }, 415)
    if (f.size > MAX_PHOTO_BYTES) return c.json({ error: 'file_too_large', maxBytes: MAX_PHOTO_BYTES }, 413)
  }
  const pages = await Promise.all(
    files.map(async (f, i) => ({ mime: f.type, bytes: await f.arrayBuffer(), side: files.length === 2 ? (i === 0 ? ('front' as const) : ('back' as const)) : undefined })),
  )
  let id: string
  try {
    ;({ id } = await storeDocument(c.env, { docType: parsed.data.docType, channel: 'web', pages, submittedBy: c.get('user').email, filename: front.name }))
  } catch (err) {
    if (err instanceof DuplicatePhotoError) return c.json({ error: err.message, duplicateOf: err.documentId }, 409)
    throw err
  }
  const row = await c.env.DB.prepare(`${DOC_SQL} WHERE d.id = ?`).bind(id).first<DocRow>()
  return c.json(toSummary(row!), 201)
})

/** `?page=2` (or `?side=back`) for the other side of a trip envelope; page 1 by default. */
documentRoutes.get('/documents/:id/photo', async (c) => {
  const id = c.req.param('id')
  const side = c.req.query('side')
  const page = Number(c.req.query('page') ?? (side === 'back' ? 2 : 1))
  const row =
    (await c.env.DB.prepare(`SELECT r2_key AS key FROM document_pages WHERE document_id = ? AND page_no = ?`).bind(id, page).first<{ key: string }>()) ??
    (page === 1 ? await c.env.DB.prepare(`SELECT r2_key AS key FROM documents WHERE id = ?`).bind(id).first<{ key: string | null }>() : null)
  if (!row?.key) return c.json({ error: 'not_found' }, 404)
  const obj = await c.env.FILES.get(row.key)
  if (!obj) return c.json({ error: 'not_found' }, 404)
  return new Response(obj.body, {
    headers: { 'Content-Type': obj.httpMetadata?.contentType ?? 'application/octet-stream', 'Cache-Control': 'private, max-age=3600' },
  })
})

// Field order follows the paper work order; mirrors src/modules/work-orders/review.ts (date, unit, repairs, parts, by).
const WO_FIELDS: { key: string; label: string; kind: FieldKind; options?: string[] }[] = [
  { key: 'openedOn', label: 'Date', kind: 'date' },
  { key: 'units', label: 'Trucks / Trailer', kind: 'units' },
  { key: 'repairsText', label: 'Repairs done', kind: 'longtext' },
  { key: 'partsUsed', label: 'Parts used (part numbers)', kind: 'longtext' },
  { key: 'performedByText', label: 'By', kind: 'vendor' },
]

interface WoRow {
  legacy_number: string | null
  opened_on: string | null
  repairs_text: string | null
  parts_used_text: string | null
  performed_by_text: string | null
  invoice_number: string | null
  amount_original_minor: number | null
  currency_original: string | null
  odometer: number | null
  safety_due: string | null
}

documentRoutes.get('/documents/:id', async (c) => {
  const db = c.env.DB
  const id = c.req.param('id')
  const row = await db.prepare(`${DOC_SQL} WHERE d.id = ?`).bind(id).first<DocRow>()
  if (!row) return c.json({ error: 'not_found' }, 404)

  const ext = await db
    .prepare(`SELECT model, raw_output AS raw, field_confidence AS confidence FROM extractions WHERE document_id = ? ORDER BY created_at DESC LIMIT 1`)
    .bind(id)
    .first<{ model: string; raw: string; confidence: string | null }>()
  const isTrip = row.recordTable === 'trips'
  const extracted = ext && !isTrip ? (JSON.parse(ext.raw) as Record<string, { value: string | null; confidence: number }>) : {}

  let fields: ReviewField[] = []
  let flags: DataFlag[] = []
  let trip: DocumentDetail['trip']
  if (isTrip && row.recordId) {
    // A trip envelope reviews a structured record. The extraction keeps what the model read per screen path next to the model's JSON.
    const [t] = await loadTripRows(db, 'WHERE t.id = ?', [row.recordId])
    if (t) trip = toTrip(t, await buildTripWorld(db, [t]), linkIndexOf([t]))
    const { results: flagRows } = await db
      .prepare(`SELECT id, record_table AS recordTable, record_id AS recordId, rule, severity, status, detail, created_at AS createdAt, evidence FROM data_flags WHERE record_table = 'trips' AND record_id = ? AND status = 'open'`)
      .bind(row.recordId)
      .all<Omit<DataFlag, 'recordLabel' | 'field' | 'evidence'> & { evidence: string | null }>()
    flags = flagRows.map(({ evidence, ...f }) => {
      const e = evidence ? (JSON.parse(evidence) as Record<string, unknown>) : null
      return { ...f, recordLabel: row.recordLabel ?? 'Trip', field: typeof e?.field === 'string' ? e.field : null, evidence: e }
    })
  } else if (row.recordId) {
    const wo = await db
      .prepare(
        `SELECT legacy_number, opened_on, repairs_text, parts_used_text, performed_by_text, invoice_number, amount_original_minor, currency_original, odometer, safety_due
           FROM work_orders WHERE id = ?`,
      )
      .bind(row.recordId)
      .first<WoRow>()
    const { results: unitRows } = await db
      .prepare(`SELECT u.unit_number AS n FROM work_order_units wu JOIN units u ON u.id = wu.unit_id WHERE wu.work_order_id = ? ORDER BY u.unit_number`)
      .bind(row.recordId)
      .all<{ n: string }>()
    if (wo) {
      const current: Record<string, string> = {
        legacyNumber: wo.legacy_number ?? '',
        openedOn: wo.opened_on ?? '',
        // Unresolved unit tokens aren't stored on the record; show what the model read so the reviewer can fix it.
        units: unitRows.length ? unitRows.map((u) => u.n).join(', ') : (extracted.units?.value ?? ''),
        repairsText: wo.repairs_text ?? '',
        partsUsed: wo.parts_used_text ?? '',
        performedByText: wo.performed_by_text ?? '',
        invoiceNumber: wo.invoice_number ?? '',
        amount: wo.amount_original_minor == null ? '' : (wo.amount_original_minor / 100).toFixed(2),
        currency: wo.currency_original ?? '',
        odometer: wo.odometer == null ? '' : String(wo.odometer),
        safetyDue: wo.safety_due ?? '',
      }
      fields = WO_FIELDS.map((f) => ({
        key: f.key,
        label: f.label,
        kind: f.kind,
        options: f.options,
        value: current[f.key] ?? '',
        extracted: extracted[f.key]?.value ?? null,
        confidence: extracted[f.key]?.value == null ? null : (extracted[f.key]?.confidence ?? null),
      }))
    }
    const { results: flagRows } = await db
      .prepare(`SELECT id, record_table AS recordTable, record_id AS recordId, rule, severity, status, detail, created_at AS createdAt, evidence FROM data_flags WHERE record_table = 'work_orders' AND record_id = ? AND status = 'open'`)
      .bind(row.recordId)
      .all<Omit<DataFlag, 'recordLabel' | 'field' | 'evidence'> & { evidence: string | null }>()
    flags = flagRows.map(({ evidence, ...f }) => {
      const e = evidence ? (JSON.parse(evidence) as Record<string, unknown>) : null
      return { ...f, recordLabel: row.recordLabel ?? 'Work order', field: typeof e?.field === 'string' ? e.field : null, evidence: e }
    })
  }

  const pages = (await db.prepare(`SELECT COUNT(*) AS n FROM document_pages WHERE document_id = ?`).bind(id).first<{ n: number }>())?.n ?? 0
  const { results: queue } = await db.prepare(`SELECT id FROM documents WHERE status = 'needs_review' ORDER BY created_at`).all<{ id: string }>()
  const idx = queue.findIndex((q) => q.id === id)
  const detail: DocumentDetail = {
    ...toSummary(row),
    imageUrl: `/api/documents/${id}/photo`,
    backImageUrl: pages > 1 ? `/api/documents/${id}/photo?page=2` : null,
    ...(isTrip && trip
      ? {
          trip,
          tripConfidence: ext?.confidence ? (JSON.parse(ext.confidence) as Record<string, number>) : {},
          tripRead: ext ? ((JSON.parse(ext.raw) as { read?: Record<string, string | null> }).read ?? {}) : {},
        }
      : {}),
    model: ext?.model ?? null,
    fields,
    flags,
    nextId: idx >= 0 ? (queue[idx + 1]?.id ?? null) : (queue[0]?.id ?? null),
    prevId: idx > 0 ? queue[idx - 1]!.id : null,
  }
  return c.json(detail)
})

documentRoutes.post('/documents/:id/reject', async (c) => {
  const id = c.req.param('id')
  const body = z.object({ reason: z.string().trim().min(1).max(500) }).safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'reason_required' }, 400)
  const doc = await c.env.DB.prepare(`SELECT status FROM documents WHERE id = ?`).bind(id).first<{ status: DocStatus }>()
  if (!doc) return c.json({ error: 'not_found' }, 404)
  if (doc.status === 'approved') return c.json({ error: 'already_approved' }, 409)
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE documents SET status = 'rejected' WHERE id = ?`).bind(id),
    // The reason goes in the corrections log, the audit trail for human decisions.
    c.env.DB
      .prepare(`INSERT INTO field_corrections (id, document_id, record_table, record_id, field, old_value, new_value, corrected_by) VALUES (?, ?, 'documents', ?, 'status', ?, ?, ?)`)
      .bind(uuidv7(), id, id, doc.status, `rejected: ${body.data.reason}`, c.get('user').email),
    changeStmt(c.env.DB, 'documents', id),
  ])
  return c.json({ ok: true })
})

/** Scans this month against the limits (Settings → "Scans this month"). Manual entries never count. */
documentRoutes.get('/usage', async (c) => {
  const db = c.env.DB
  const now = new Date()
  const month = now.toISOString().slice(0, 7)
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 10)
  const usage = async (docType: string) => ({ used: await scansUsed(db, docType), limit: (await scanLimit(db, docType)) ?? 0 })
  const held = (await db.prepare(`SELECT COUNT(*) AS n FROM documents WHERE held_reason IS NOT NULL AND status = 'received'`).first<{ n: number }>())?.n ?? 0
  const body: ScanUsage = { month, resetsOn: next, tripSheets: await usage('trip_sheet'), workOrders: await usage('work_order'), held }
  return c.json(body)
})
