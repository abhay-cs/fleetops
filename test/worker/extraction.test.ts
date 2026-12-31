import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeEach, describe, expect, it } from 'vitest'
import { normalizeExtraction, parseAmountMinor, parseIsoDate } from '../../worker/extraction/workOrder'
import { parseJsonLoose } from '../../worker/extraction/openrouter'
import { runExtractionBatch } from '../../worker/extraction/run'
import worker from '../../worker/index'

const MODEL_JSON = {
  legacyNumber: { value: '1187', confidence: 0.97 },
  openedOn: { value: '2026-09-18', confidence: 0.9 },
  units: { value: '2021, 23, 99', confidence: 0.8 },
  repairsText: { value: 'Replaced drive tires', confidence: 0.85 },
  partsUsed: { value: '10000001 x2, ABC1234', confidence: 0.8 },
  performedByText: { value: 'Mikes Tire', confidence: 0.7 },
  invoiceNumber: { value: 'A-5521', confidence: 0.9 },
  amount: { value: '512.40', confidence: 0.92 },
  currency: { value: null, confidence: 0 },
  odometer: { value: '412,300', confidence: 0.5 },
  safetyDue: { value: null, confidence: 0 },
}

function fakeOpenRouter(payload: unknown, status = 200): typeof fetch {
  return (async () =>
    new Response(JSON.stringify({ model: 'test/model', choices: [{ message: { content: '```json\n' + JSON.stringify(payload) + '\n```' } }] }), { status })) as typeof fetch
}

const testEnv = { ...env, OPENROUTER_API_KEY: 'test-key', EXTRACTION_MODEL: 'test/model' } as Env

async function seedDocument(id = 'd1', type = 'work_order', mime = 'image/jpeg') {
  await env.FILES.put(`documents/${id}/original`, new Uint8Array([1, 2, 3]), { httpMetadata: { contentType: mime } })
  await env.DB.prepare(`INSERT INTO documents (id, doc_type, source_channel, r2_key, status) VALUES (?, ?, 'web', ?, 'received')`).bind(id, type, `documents/${id}/original`).run()
}

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM data_flags`),
    env.DB.prepare(`DELETE FROM work_order_units`),
    env.DB.prepare(`DELETE FROM work_orders`),
    env.DB.prepare(`DELETE FROM extractions`),
    env.DB.prepare(`DELETE FROM field_corrections`),
    env.DB.prepare(`DELETE FROM document_pages`),
    env.DB.prepare(`DELETE FROM documents`),
    env.DB.prepare(`DELETE FROM vendor_aliases`),
    env.DB.prepare(`DELETE FROM vendors`),
    env.DB.prepare(`DELETE FROM units`),
    env.DB.prepare(`INSERT INTO units (id, unit_number, kind) VALUES ('u21', '2021', 'truck'), ('u23', '2023', 'truck')`),
    env.DB.prepare(`INSERT INTO vendors (id, canonical_name) VALUES ('v1', 'Mikes Tire')`),
  ])
})

describe('parsing helpers', () => {
  it('reads amounts, dates and fenced JSON', () => {
    expect(parseAmountMinor('$1,204.5')).toBe(120450)
    expect(parseAmountMinor('512.40')).toBe(51240)
    expect(parseAmountMinor('abc')).toBeNull()
    expect(parseIsoDate('2026-02-30')).toBeNull()
    expect(parseIsoDate('2026-09-18')).toBe('2026-09-18')
    expect(parseJsonLoose('Here you go:\n```json\n{"a":1}\n```')).toEqual({ a: 1 })
  })

  it('turns missing or malformed fields into null reads instead of failing', () => {
    const x = normalizeExtraction({ legacyNumber: { value: 1187, confidence: 95 }, invoiceNumber: { value: 'A1', confidence: 'high' }, amount: 'oops' })
    expect(x.legacyNumber).toEqual({ value: '1187', confidence: 0.95 }) // a percentage is scaled
    expect(x.invoiceNumber).toEqual({ value: 'A1', confidence: 0.5 }) // unreadable confidence keeps the value, flags it for a look
    expect(x.amount).toEqual({ value: null, confidence: 0 })
    expect(x.units).toEqual({ value: null, confidence: 0 })
  })
})

describe('extraction runner', () => {
  it('turns a received photo into a draft work order awaiting review', async () => {
    await seedDocument()
    expect(await runExtractionBatch(testEnv, fakeOpenRouter(MODEL_JSON))).toBe(1)

    const doc = await env.DB.prepare(`SELECT status FROM documents WHERE id = 'd1'`).first()
    expect(doc?.status).toBe('needs_review')

    const wo = await env.DB.prepare(`SELECT * FROM work_orders WHERE document_id = 'd1'`).first<Record<string, unknown>>()
    expect(wo).toMatchObject({
      legacy_number: '1187',
      opened_on: '2026-09-18',
      invoice_number: 'A-5521',
      amount_original_minor: 51240,
      currency_original: 'CAD',
      currency_source: 'assumed',
      amount_cad_minor: 51240,
      odometer: 412300,
      performed_by_vendor_id: 'v1',
      review_status: 'needs_review',
      parts_used_text: '10000001 x2, ABC1234',
    })

    // 2021 + two-digit shorthand 23 -> 2023; unknown 99 -> flagged, not invented
    const { results: units } = await env.DB.prepare(`SELECT unit_id FROM work_order_units ORDER BY unit_id`).all()
    expect(units.map((u) => u.unit_id)).toEqual(['u21', 'u23'])
    const { results: flags } = await env.DB.prepare(`SELECT rule FROM data_flags ORDER BY rule`).all()
    expect(flags.map((f) => f.rule)).toEqual(['currency_assumed', 'unit_unresolved'])

    const ext = await env.DB.prepare(`SELECT model, field_confidence FROM extractions WHERE document_id = 'd1'`).first<{ model: string; field_confidence: string }>()
    expect(ext?.model).toBe('test/model')
    expect(JSON.parse(ext!.field_confidence).odometer).toBe(0.5)
  })

  it('fills the photo day when the sheet has no date, and flags it', async () => {
    await env.FILES.put(`documents/d1/original`, new Uint8Array([1, 2, 3]), { httpMetadata: { contentType: 'image/jpeg' } })
    await env.DB.prepare(
      `INSERT INTO documents (id, doc_type, source_channel, r2_key, status, created_at) VALUES ('d1', 'work_order', 'web', 'documents/d1/original', 'received', '2026-10-20T20:56:27Z')`,
    ).run()
    const blankDate = { ...MODEL_JSON, openedOn: { value: null, confidence: 0 } }
    expect(await runExtractionBatch(testEnv, fakeOpenRouter(blankDate))).toBe(1)

    const wo = await env.DB.prepare(`SELECT opened_on AS openedOn FROM work_orders WHERE document_id = 'd1'`).first<{ openedOn: string }>()
    expect(wo?.openedOn).toBe('2026-10-20')
    const flag = await env.DB.prepare(`SELECT rule, severity, evidence FROM data_flags WHERE rule = 'date_missing'`).first<{ rule: string; severity: string; evidence: string }>()
    expect(flag).toMatchObject({ rule: 'date_missing', severity: 'warning' })
    expect(JSON.parse(flag!.evidence)).toMatchObject({ field: 'openedOn', derivedFrom: 'document' })
  })

  it('marks the document failed when the model call fails, and creates no record', async () => {
    await seedDocument()
    await runExtractionBatch(testEnv, fakeOpenRouter({}, 429))
    expect((await env.DB.prepare(`SELECT status FROM documents WHERE id = 'd1'`).first())?.status).toBe('failed')
    expect((await env.DB.prepare(`SELECT COUNT(*) AS n FROM work_orders`).first())?.n).toBe(0)
  })

  it('fails a non-image file and leaves other document types queued', async () => {
    await seedDocument('d1', 'work_order', 'application/pdf')
    await seedDocument('d2', 'fuel_receipt') // no extractor for this type yet
    await runExtractionBatch(testEnv, fakeOpenRouter(MODEL_JSON))
    expect((await env.DB.prepare(`SELECT status FROM documents WHERE id = 'd1'`).first())?.status).toBe('failed')
    expect((await env.DB.prepare(`SELECT status FROM documents WHERE id = 'd2'`).first())?.status).toBe('received')
  })

  it('does not claim the same document twice', async () => {
    await seedDocument()
    expect(await runExtractionBatch(testEnv, fakeOpenRouter(MODEL_JSON))).toBe(1)
    expect(await runExtractionBatch(testEnv, fakeOpenRouter(MODEL_JSON))).toBe(0)
  })
})

describe('documents routes', () => {
  // Stand-in for the extraction Queue: the real consumer would run in the background and call the model.
  const queued: unknown[] = []
  const queue = { send: async (m: unknown) => void queued.push(m), sendBatch: async () => undefined } as unknown as Queue
  async function call(path: string, init?: RequestInit) {
    const ctx = createExecutionContext()
    const res = await worker.fetch(
      new Request(`https://fleet.test${path}`, init) as Request<unknown, IncomingRequestCfProperties>,
      { ...env, ENVIRONMENT: 'development', DEV_USER_EMAIL: 'ops@example.com', EXTRACTION_QUEUE: queue },
      ctx,
    )
    await waitOnExecutionContext(ctx)
    return res
  }

  it('stores an uploaded photo in R2 and queues it', async () => {
    const form = new FormData()
    form.set('docType', 'work_order')
    form.set('file', new File([new Uint8Array([1, 2, 3])], 'wo.jpg', { type: 'image/jpeg' }))
    const res = await call('/api/documents', { method: 'POST', body: form })
    expect(res.status).toBe(201)
    const doc = (await res.json()) as { id: string; status: string }
    expect(doc.status).toBe('received')
    expect(await env.FILES.head(`documents/${doc.id}/original`)).not.toBeNull()
    expect(queued).toContainEqual({ documentId: doc.id })
    const photo = await call(`/api/documents/${doc.id}/photo`)
    expect(photo.headers.get('Content-Type')).toBe('image/jpeg')
  })

  it('rejects unsupported files and unknown document types', async () => {
    const pdf = new FormData()
    pdf.set('docType', 'work_order')
    pdf.set('file', new File(['x'], 'a.pdf', { type: 'application/pdf' }))
    expect((await call('/api/documents', { method: 'POST', body: pdf })).status).toBe(415)
    const bad = new FormData()
    bad.set('docType', 'banana')
    bad.set('file', new File(['x'], 'a.jpg', { type: 'image/jpeg' }))
    expect((await call('/api/documents', { method: 'POST', body: bad })).status).toBe(400)
  })

  it('returns review fields with model confidence after extraction', async () => {
    await seedDocument()
    await runExtractionBatch(testEnv, fakeOpenRouter(MODEL_JSON))
    const detail = (await (await call('/api/documents/d1')).json()) as { fields: { key: string; value: string; extracted: string | null; confidence: number | null }[]; lowConfidenceFields: number; flags: unknown[] }
    // Only date, unit, repairs, parts used and by are shown; number, invoice, amount, odometer and safety due are not.
    expect(detail.fields.map((f) => f.key)).toEqual(['openedOn', 'units', 'repairsText', 'partsUsed', 'performedByText'])
    expect(detail.fields.find((f) => f.key === 'units')).toMatchObject({ value: '2021, 2023', confidence: 0.8 })
    expect(detail.lowConfidenceFields).toBe(0) // odometer read at 0.5, but it isn't shown, so it doesn't count
    expect(detail.flags.length).toBe(2)
  })

  it('rejects a document with a reason and logs it', async () => {
    await seedDocument()
    const res = await call('/api/documents/d1/reject', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason: 'blurry' }) })
    expect(res.status).toBe(200)
    expect((await env.DB.prepare(`SELECT status FROM documents WHERE id = 'd1'`).first())?.status).toBe('rejected')
    expect((await env.DB.prepare(`SELECT new_value AS v FROM field_corrections WHERE record_id = 'd1'`).first())?.v).toBe('rejected: blurry')
  })
})

describe('model budget', () => {
  const withCost = (cost: number): typeof fetch =>
    (async () => new Response(JSON.stringify({ model: 'test/model', usage: { cost }, choices: [{ message: { content: JSON.stringify(MODEL_JSON) } }] }))) as typeof fetch

  it('records what each read cost and counts it toward the month', async () => {
    await seedDocument()
    expect(await runExtractionBatch(testEnv, withCost(0.0551))).toBe(1)
    const row = await env.DB.prepare(`SELECT cost_micro AS c FROM extractions`).first<{ c: number }>()
    expect(row?.c).toBe(55_100)
    const { monthSpendUsd, budgetUsd } = await import('../../worker/extraction/budget')
    expect(await monthSpendUsd(env.DB)).toBeCloseTo(0.0551, 4)
    expect(budgetUsd({})).toBe(14.5)
    expect(budgetUsd({ MODEL_BUDGET_USD: '5' })).toBe(5)
    expect(budgetUsd({ MODEL_BUDGET_USD: 'x' })).toBe(14.5)
  })

  it('keeps a photo but does not read it once the month is over budget', async () => {
    await seedDocument('first')
    await runExtractionBatch(testEnv, withCost(0.06))
    await seedDocument('second')
    const tight = { ...testEnv, MODEL_BUDGET_USD: '0.05' } as Env
    const { enqueueExtraction } = await import('../../worker/extraction/run')
    // the queue path holds it up front ...
    expect(await enqueueExtraction({ ...tight, EXTRACTION_QUEUE: { send: async () => {} } } as unknown as Env, 'second', 'work_order')).toBe('held')
    expect((await env.DB.prepare(`SELECT held_reason AS h FROM documents WHERE id = 'second'`).first<{ h: string }>())?.h).toBe('monthly_limit')
    // ... and a message already in flight is stopped at the runner too.
    await env.DB.prepare(`UPDATE documents SET held_reason = NULL WHERE id = 'second'`).run()
    const { extractDocument } = await import('../../worker/extraction/run')
    expect(await extractDocument(tight, 'second', { lastAttempt: true }, withCost(0.06))).toBe('skipped')
    expect(await env.DB.prepare(`SELECT status, held_reason AS h FROM documents WHERE id = 'second'`).first()).toEqual({ status: 'received', h: 'monthly_limit' })
  })
})
