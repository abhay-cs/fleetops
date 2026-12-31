// The mechanic list: a work order's "By" matches a mechanic or a vendor, and only a name on neither is flagged.
import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Mechanic } from '../../shared/types'
import { runExtractionBatch } from '../../worker/extraction/run'
import worker from '../../worker/index'

const modelJson = (by: string) => ({
  legacyNumber: { value: '4305', confidence: 0.9 },
  openedOn: { value: '2026-08-22', confidence: 0.9 },
  units: { value: '2021', confidence: 0.9 },
  repairsText: { value: 'replace brakes', confidence: 0.8 },
  partsUsed: { value: '4707', confidence: 0.8 },
  performedByText: { value: by, confidence: 0.5 },
  invoiceNumber: { value: null, confidence: 0 },
  amount: { value: null, confidence: 0 },
  currency: { value: null, confidence: 0 },
  odometer: { value: null, confidence: 0 },
  safetyDue: { value: null, confidence: 0 },
})
const fakeOpenRouter = (payload: unknown): typeof fetch =>
  (async () => new Response(JSON.stringify({ model: 'test/model', choices: [{ message: { content: JSON.stringify(payload) } }] }), { status: 200 })) as typeof fetch
const testEnv = { ...env, OPENROUTER_API_KEY: 'test-key', EXTRACTION_MODEL: 'test/model' } as Env

async function extract(by: string, id: string) {
  await env.FILES.put(`documents/${id}/original`, new Uint8Array([1]), { httpMetadata: { contentType: 'image/jpeg' } })
  await env.DB.prepare(`INSERT INTO documents (id, doc_type, source_channel, r2_key, status) VALUES (?, 'work_order', 'web', ?, 'received')`).bind(id, `documents/${id}/original`).run()
  await runExtractionBatch(testEnv, fakeOpenRouter(modelJson(by)))
  return env.DB.prepare(`SELECT id, performed_by_vendor_id AS vendorId, performed_by_mechanic_id AS mechanicId FROM work_orders WHERE document_id = ?`).bind(id).first<{ id: string; vendorId: string | null; mechanicId: string | null }>()
}
const unknownVendorFlags = async () => (await env.DB.prepare(`SELECT status FROM data_flags WHERE rule = 'unknown_vendor'`).all<{ status: string }>()).results.map((r) => r.status)

async function call(path: string, method = 'GET', body?: unknown) {
  const ctx = createExecutionContext()
  const init: RequestInit = { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }
  const res = await worker.fetch(new Request(`https://fleet.test${path}`, init) as Request<unknown, IncomingRequestCfProperties>, { ...env, ENVIRONMENT: 'development', DEV_USER_EMAIL: 'ops@example.com' }, ctx)
  await waitOnExecutionContext(ctx)
  return res
}

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM data_flags`),
    env.DB.prepare(`DELETE FROM work_order_units`),
    env.DB.prepare(`DELETE FROM work_orders`),
    env.DB.prepare(`DELETE FROM extractions`),
    env.DB.prepare(`DELETE FROM document_pages`),
    env.DB.prepare(`DELETE FROM documents`),
    env.DB.prepare(`DELETE FROM field_corrections`),
    env.DB.prepare(`DELETE FROM vendor_aliases`),
    env.DB.prepare(`DELETE FROM vendors`),
    env.DB.prepare(`DELETE FROM mechanics`),
    env.DB.prepare(`DELETE FROM units`),
    env.DB.prepare(`INSERT INTO units (id, unit_number, kind) VALUES ('u21', '2021', 'truck')`),
    env.DB.prepare(`INSERT INTO mechanics (id, name) VALUES ('m1', 'Septien')`),
    env.DB.prepare(`INSERT INTO vendors (id, canonical_name) VALUES ('v1', 'Keystone')`),
  ])
})

describe('work order "By"', () => {
  it('links a mechanic and raises no unknown-vendor flag', async () => {
    const wo = await extract('septien', 'd1')
    expect(wo).toMatchObject({ mechanicId: 'm1', vendorId: null })
    expect(await unknownVendorFlags()).toEqual([])
  })

  it('still links a vendor, and flags a name on neither list', async () => {
    expect(await extract('Keystone- $512.40', 'd2')).toMatchObject({ vendorId: 'v1', mechanicId: null })
    expect(await unknownVendorFlags()).toEqual([])
    expect(await extract('Nobody', 'd3')).toMatchObject({ vendorId: null, mechanicId: null })
    expect(await unknownVendorFlags()).toEqual(['open'])
  })

  it('adding the mechanic links waiting work orders and settles their flag', async () => {
    const wo = await extract('Raj', 'd4')
    expect(await unknownVendorFlags()).toEqual(['open'])
    const res = await call('/api/mechanics', 'POST', { name: ' Raj ' })
    expect(res.status).toBe(201)
    const m = (await res.json()) as Mechanic
    const after = await env.DB.prepare(`SELECT performed_by_mechanic_id AS id FROM work_orders WHERE id = ?`).bind(wo!.id).first<{ id: string }>()
    expect(after?.id).toBe(m.id)
    expect(await unknownVendorFlags()).toEqual(['resolved'])
  })
})

describe('mechanic routes', () => {
  it('lists, rejects a duplicate active name, and edits name and status with a log row', async () => {
    expect(((await (await call('/api/mechanics')).json()) as Mechanic[]).map((m) => m.name)).toEqual(['Septien'])
    expect((await call('/api/mechanics', 'POST', { name: 'septien' })).status).toBe(409)
    expect((await call('/api/mechanics', 'POST', { name: 'x' })).status).toBe(422)
    expect(((await (await call('/api/mechanics/m1', 'PATCH', { field: 'name', value: 'Septien R' })).json()) as Mechanic).name).toBe('Septien R')
    expect(((await (await call('/api/mechanics/m1', 'PATCH', { field: 'status', value: 'inactive' })).json()) as Mechanic).status).toBe('inactive')
    const log = await env.DB.prepare(`SELECT COUNT(*) AS n FROM field_corrections WHERE record_table = 'mechanics'`).first<{ n: number }>()
    expect(log?.n).toBe(2)
    expect((await call('/api/mechanics/nope', 'PATCH', { field: 'name', value: 'Abc' })).status).toBe(404)
  })

  it('editing a work order\'s By to a mechanic name links them', async () => {
    const wo = await extract('Nobody', 'd5')
    const res = await call(`/api/work-orders/${wo!.id}`, 'PATCH', { field: 'performedByText', value: 'Septien' })
    expect(res.status).toBe(200)
    const row = await env.DB.prepare(`SELECT performed_by_mechanic_id AS id FROM work_orders WHERE id = ?`).bind(wo!.id).first<{ id: string }>()
    expect(row?.id).toBe('m1')
  })
})
