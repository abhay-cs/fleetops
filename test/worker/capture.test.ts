import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeEach, describe, expect, it } from 'vitest'
import type { WorkOrder } from '../../shared/types'
import { sweepExtraction, type ExtractionMessage } from '../../worker/extraction/run'
import { handleExtractionQueue } from '../../worker/jobs/scheduled'
import worker from '../../worker/index'

const MODEL_JSON = {
  legacyNumber: { value: '1187', confidence: 0.97 },
  openedOn: { value: '2026-09-18', confidence: 0.9 },
  units: { value: '2021', confidence: 0.8 },
  amount: { value: '100.00', confidence: 0.92 },
}

function model(status = 200): typeof fetch {
  return (async () => new Response(JSON.stringify({ model: 'test/model', choices: [{ message: { content: JSON.stringify(MODEL_JSON) } }] }), { status })) as typeof fetch
}

const queued: ExtractionMessage[] = []
const queue = {
  send: async (m: ExtractionMessage) => void queued.push(m),
  sendBatch: async (ms: { body: ExtractionMessage }[]) => void queued.push(...ms.map((m) => m.body)),
} as unknown as Queue
const testEnv = { ...env, OPENROUTER_API_KEY: 'k', EXTRACTION_MODEL: 'test/model', TELEGRAM_BOT_TOKEN: '', EXTRACTION_QUEUE: queue } as Env

/** A one-message batch with the outcome recorded instead of sent to a real Queue. */
function message(documentId: string, attempts: number) {
  const m = { body: { documentId }, attempts, acked: false, retried: null as null | number, ack() { m.acked = true }, retry(o?: { delaySeconds?: number }) { m.retried = o?.delaySeconds ?? 0 } }
  return { m, batch: { queue: 'fleet-ops-extraction', messages: [m] } as unknown as MessageBatch<ExtractionMessage> }
}

async function seedDocument(id = 'd1', createdAt?: string) {
  await env.FILES.put(`documents/${id}/original`, new Uint8Array([1, 2, 3]), { httpMetadata: { contentType: 'image/jpeg' } })
  await env.DB.prepare(`INSERT INTO documents (id, doc_type, source_channel, r2_key, status, created_at) VALUES (?, 'work_order', 'telegram', ?, 'received', COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))`)
    .bind(id, `documents/${id}/original`, createdAt ?? null)
    .run()
}

const docStatus = async (id = 'd1') => (await env.DB.prepare(`SELECT status FROM documents WHERE id = ?`).bind(id).first<{ status: string }>())?.status

beforeEach(async () => {
  queued.length = 0
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM data_flags`),
    env.DB.prepare(`DELETE FROM field_corrections`),
    env.DB.prepare(`DELETE FROM work_order_units`),
    env.DB.prepare(`DELETE FROM work_orders`),
    env.DB.prepare(`DELETE FROM extractions`),
    env.DB.prepare(`DELETE FROM document_pages`),
    env.DB.prepare(`DELETE FROM documents`),
    env.DB.prepare(`DELETE FROM fx_rates`),
    env.DB.prepare(`DELETE FROM units`),
    env.DB.prepare(`INSERT INTO units (id, unit_number, kind) VALUES ('u21', '2021', 'truck'), ('u22', '2022', 'trailer')`),
  ])
})

describe('extraction queue', () => {
  it('reads a document and acks the message', async () => {
    await seedDocument()
    const { m, batch } = message('d1', 1)
    await handleExtractionQueue(batch, testEnv, model())
    expect(m.acked).toBe(true)
    expect(await docStatus()).toBe('needs_review')
  })

  it('backs off on a rate limit, then marks the document failed on the last attempt', async () => {
    await seedDocument()
    const first = message('d1', 1)
    await handleExtractionQueue(first.batch, testEnv, model(429))
    expect(first.m.retried).toBe(30)
    expect(await docStatus()).toBe('received')

    const last = message('d1', 3)
    await handleExtractionQueue(last.batch, testEnv, model(429))
    expect(last.m.acked).toBe(true)
    expect(await docStatus()).toBe('failed')
  })

  it('ignores a duplicate message for a document already read', async () => {
    await seedDocument()
    await handleExtractionQueue(message('d1', 1).batch, testEnv, model())
    await handleExtractionQueue(message('d1', 1).batch, testEnv, model())
    expect((await env.DB.prepare(`SELECT COUNT(*) AS n FROM work_orders`).first())?.n).toBe(1)
  })

  it('the sweeper re-sends lost documents and resets stuck runs', async () => {
    await seedDocument('old', '2026-01-01T00:00:00.000Z')
    await seedDocument('fresh')
    await seedDocument('stuck', '2026-01-01T00:00:00.000Z')
    await env.DB.prepare(`UPDATE documents SET status = 'extracting', extracting_since = '2026-01-01T00:00:00.000Z' WHERE id = 'stuck'`).run()
    expect(await sweepExtraction(testEnv)).toBe(2)
    expect(queued.map((q) => q.documentId).sort()).toEqual(['old', 'stuck'])
    expect(await docStatus('stuck')).toBe('received')
  })
})

async function call(path: string, method = 'GET', body?: unknown) {
  const ctx = createExecutionContext()
  const init: RequestInit = body instanceof FormData ? { method, body } : { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }
  const res = await worker.fetch(new Request(`https://fleet.test${path}`, init) as Request<unknown, IncomingRequestCfProperties>, { ...testEnv, ENVIRONMENT: 'development', DEV_USER_EMAIL: 'ops@example.com' }, ctx)
  await waitOnExecutionContext(ctx)
  return res
}

const upload = (bytes: number[], docType = 'work_order') => {
  const form = new FormData()
  form.set('docType', docType)
  form.set('file', new File([new Uint8Array(bytes)], 'wo.jpg', { type: 'image/jpeg' }))
  return call('/api/documents', 'POST', form)
}

describe('same photo twice', () => {
  it('refuses an identical photo with a 409 that points at the original', async () => {
    const first = await upload([7, 7, 7])
    expect(first.status).toBe(201)
    const { id } = (await first.json()) as { id: string }
    const again = await upload([7, 7, 7])
    expect(again.status).toBe(409)
    expect(await again.json()).toMatchObject({ duplicateOf: id, error: expect.stringContaining('Already received') })
    expect((await upload([7, 7, 8])).status).toBe(201)
  })
  it('accepts the photo again once the earlier document was rejected', async () => {
    const { id } = (await (await upload([9, 9])).json()) as { id: string }
    await env.DB.prepare(`UPDATE documents SET status = 'rejected' WHERE id = ?`).bind(id).run()
    expect((await upload([9, 9])).status).toBe(201)
  })
})

describe('monthly scan limits', () => {
  it('keeps photos over the limit but does not read them, and the sweeper leaves them alone', async () => {
    await env.DB.prepare(`UPDATE capture_limits SET monthly_limit = 1 WHERE doc_type = 'work_order'`).run()
    try {
      await upload([1])
      const second = (await (await upload([2])).json()) as { id: string; heldReason: string | null }
      expect(second.heldReason).toBe('monthly_limit')
      expect(queued.map((q) => q.documentId)).not.toContain(second.id)
      await env.DB.prepare(`UPDATE documents SET created_at = '2000-01-01T00:00:00.000Z' WHERE id = ?`).bind(second.id).run()
      queued.length = 0
      await sweepExtraction(testEnv)
      expect(queued.map((q) => q.documentId)).not.toContain(second.id)
      // manual entries never count toward the limit
      const usage = (await (await call('/api/usage')).json()) as { workOrders: { used: number; limit: number }; held: number }
      expect(usage.workOrders).toEqual({ used: 1, limit: 1 })
      expect(usage.held).toBe(1)
    } finally {
      await env.DB.prepare(`UPDATE capture_limits SET monthly_limit = 200 WHERE doc_type = 'work_order'`).run()
    }
  })
})

describe('web upload', () => {
  it('stores a trip sheet front and back as one document with two photos', async () => {
    const form = new FormData()
    form.set('docType', 'trip_sheet')
    form.set('file', new File([new Uint8Array([1])], 'front.jpg', { type: 'image/jpeg' }))
    form.set('back', new File([new Uint8Array([2, 2])], 'back.png', { type: 'image/png' }))
    const res = await call('/api/documents', 'POST', form)
    expect(res.status).toBe(201)
    const { id } = (await res.json()) as { id: string }
    const back = await call(`/api/documents/${id}/photo?page=2`)
    expect(back.headers.get('Content-Type')).toBe('image/png')
    expect((await back.arrayBuffer()).byteLength).toBe(2)
    const detail = (await (await call(`/api/documents/${id}`)).json()) as { backImageUrl: string | null }
    expect(detail.backImageUrl).toBe(`/api/documents/${id}/photo?page=2`)
    expect(queued.map((q) => q.documentId)).toEqual([id]) // the envelope is queued once, both photos read in one call
  })
})

describe('work order review', () => {
  async function draft() {
    await seedDocument()
    await handleExtractionQueue(message('d1', 1).batch, testEnv, model())
    return (await env.DB.prepare(`SELECT id FROM work_orders`).first<{ id: string }>())!.id
  }

  it('lists drafts in the grid with their units', async () => {
    const id = await draft()
    const rows = (await (await call('/api/work-orders?from=2026-09-01&to=2026-09-30')).json()) as WorkOrder[]
    expect(rows.map((r) => [r.id, r.units.map((u) => u.unitNumber), r.reviewStatus])).toEqual([[id, ['2021'], 'needs_review']])
    expect(((await (await call('/api/work-orders?kind=trailer')).json()) as WorkOrder[]).length).toBe(0)
  })

  it('edits a field, logs the correction against the photo, and converts USD at the BoC rate', async () => {
    const id = await draft()
    await env.DB.prepare(`INSERT INTO fx_rates (rate_date, rate_micro) VALUES ('2026-09-17', 1380000)`).run()
    const res = await call(`/api/work-orders/${id}`, 'PATCH', { field: 'currency', value: 'USD' })
    expect(res.status).toBe(200)
    const wo = (await res.json()) as WorkOrder
    // Thursday's rate for a Friday with no rate yet synced: provisional until the next sync
    expect(wo.money).toMatchObject({ amountOriginalMinor: 10000, currencyOriginal: 'USD', currencySource: 'explicit', amountCadMinor: 13800, fxRateDate: '2026-09-17', fxProvisional: true })
    const log = await env.DB.prepare(`SELECT document_id AS doc, field, old_value AS o, new_value AS n, corrected_by AS who FROM field_corrections WHERE record_id = ?`).bind(id).first()
    expect(log).toEqual({ doc: 'd1', field: 'currency', o: 'CAD', n: 'USD', who: 'ops@example.com' })
    const open = await env.DB.prepare(`SELECT rule FROM data_flags WHERE record_id = ? AND status = 'open'`).bind(id).all()
    expect(open.results.map((r) => r.rule)).not.toContain('currency_assumed')
  })

  it('refuses unknown units and bad values', async () => {
    const id = await draft()
    expect((await call(`/api/work-orders/${id}`, 'PATCH', { field: 'units', value: '9999' })).status).toBe(422)
    expect((await call(`/api/work-orders/${id}`, 'PATCH', { field: 'amount', value: '$500 + $25 core' })).status).toBe(422)
    expect((await call(`/api/work-orders/${id}`, 'PATCH', { field: 'review_status', value: 'approved' })).status).toBe(422)
  })

  it('fills the photo day when the sheet has no date and will not let that date be cleared', async () => {
    await env.FILES.put(`documents/d1/original`, new Uint8Array([1, 2, 3]), { httpMetadata: { contentType: 'image/jpeg' } })
    await env.DB.prepare(
      `INSERT INTO documents (id, doc_type, source_channel, r2_key, status, created_at) VALUES ('d1', 'work_order', 'telegram', 'documents/d1/original', 'received', '2026-10-20T20:56:27Z')`,
    ).run()
    const blank = { ...MODEL_JSON, openedOn: { value: null, confidence: 0 } }
    const blankModel: typeof fetch = (async () =>
      new Response(JSON.stringify({ model: 'test/model', choices: [{ message: { content: JSON.stringify(blank) } }] }))) as typeof fetch
    await handleExtractionQueue(message('d1', 1).batch, testEnv, blankModel)
    const wo = await env.DB.prepare(`SELECT id, opened_on AS openedOn FROM work_orders`).first<{ id: string; openedOn: string }>()
    expect(wo?.openedOn).toBe('2026-10-20')
    expect((await call(`/api/work-orders/${wo!.id}`, 'PATCH', { field: 'openedOn', value: '' })).status).toBe(422)
    const detail = (await (await call('/api/documents/d1')).json()) as { flags: { field: string | null; rule: string }[] }
    expect(detail.flags).toContainEqual(expect.objectContaining({ rule: 'date_missing', field: 'openedOn' }))
  })

  it('approves only with a unit, then marks the photo approved and locks the record', async () => {
    const id = await draft()
    await call(`/api/work-orders/${id}`, 'PATCH', { field: 'units', value: '' })
    const blocked = await call('/api/work-orders/review-status', 'POST', { ids: [id], status: 'approved' })
    expect(blocked.status).toBe(422)
    expect(((await blocked.json()) as { error: string }).error).toContain('no unit')

    await call(`/api/work-orders/${id}`, 'PATCH', { field: 'units', value: '2021, 22' })
    const ok = await call('/api/work-orders/review-status', 'POST', { ids: [id], status: 'approved' })
    expect(await ok.json()).toEqual({ changed: 1 })
    expect(await env.DB.prepare(`SELECT review_status AS s, approved_by AS who FROM work_orders WHERE id = ?`).bind(id).first()).toEqual({ s: 'approved', who: 'ops@example.com' })
    expect(await docStatus()).toBe('approved')
    expect((await call(`/api/work-orders/${id}`, 'PATCH', { field: 'repairsText', value: 'late change' })).status).toBe(409)
  })
})
