// Cleaning up imported work orders: reject / restore, linking existing POs, and the flags on a record.
import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeEach, describe, expect, it } from 'vitest'
import type { DataFlag, PoSuggestion, PurchaseOrder, WorkOrder } from '../../shared/types'
import worker from '../../worker/index'

async function call(path: string, method = 'GET', body?: unknown) {
  const ctx = createExecutionContext()
  const init: RequestInit = { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }
  const res = await worker.fetch(new Request(`https://fleet.test${path}`, init) as Request<unknown, IncomingRequestCfProperties>, { ...env, ENVIRONMENT: 'development', DEV_USER_EMAIL: 'ops@example.com' }, ctx)
  await waitOnExecutionContext(ctx)
  return res
}
const json = async <T,>(r: Response) => (await r.json()) as T
const workOrders = async () => json<WorkOrder[]>(await call('/api/work-orders'))

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM data_flags`),
    env.DB.prepare(`DELETE FROM field_corrections`),
    env.DB.prepare(`DELETE FROM purchase_order_lines`),
    env.DB.prepare(`DELETE FROM purchase_orders`),
    env.DB.prepare(`DELETE FROM work_order_units`),
    env.DB.prepare(`DELETE FROM work_orders`),
    env.DB.prepare(`DELETE FROM vendor_aliases`),
    env.DB.prepare(`DELETE FROM vendors`),
    env.DB.prepare(`DELETE FROM units`),
    env.DB.prepare(`INSERT INTO units (id, unit_number, kind) VALUES ('u1', '4316', 'truck'), ('u2', '7124', 'truck')`),
    env.DB.prepare(`INSERT INTO vendors (id, canonical_name) VALUES ('keystone', 'Keystone')`),
    env.DB.prepare(
      `INSERT INTO work_orders (id, legacy_number, opened_on, repairs_text, parts_used_text, performed_by_text, performed_by_vendor_id, raw_unit_text, review_status)
       VALUES ('w1', '91', '2026-07-31', 'Fix AC, replace compressor', '10000001', 'Keystone', 'keystone', '4316', 'needs_review'),
              ('w2', '120', '2026-08-21', 'Performed full service', NULL, NULL, NULL, '4316', 'needs_review'),
              ('w3', '7', '2026-07-20', 'Wash trailer', NULL, 'Shop', NULL, '2014', 'needs_review')`,
    ),
    env.DB.prepare(`INSERT INTO work_order_units (work_order_id, unit_id) VALUES ('w1', 'u1'), ('w2', 'u1')`),
    env.DB.prepare(
      `INSERT INTO purchase_orders (id, ledger, po_number, po_date, charge_target, unit_id, vendor_id, raw_vendor_text, description, po_status, review_status, amount_original_minor, currency_original, amount_cad_minor)
       VALUES ('p1', 'main', '503538', '2026-07-31', 'unit', 'u1', 'keystone', 'Keystone', 'AC compressor', 'filled', 'approved', 51240, 'CAD', 51240),
              ('p2', 'main', '503540', '2026-08-02', 'unit', 'u1', NULL, 'Summit', 'Part 10000001', 'filled', 'approved', 5000, 'CAD', 5000),
              ('p3', 'main', '503560', '2026-09-30', 'unit', 'u1', 'keystone', 'Keystone', 'Too late', 'filled', 'approved', 100, 'CAD', 100),
              ('p4', 'main', '503541', '2026-07-31', 'unit', 'u2', 'keystone', 'Keystone', 'Other truck', 'filled', 'approved', 100, 'CAD', 100)`,
    ),
    env.DB.prepare(`INSERT INTO data_flags (id, record_table, record_id, rule, severity, detail) VALUES ('f1', 'work_orders', 'w2', 'possible_duplicate', 'warning', 'Same job as #105'), ('f2', 'work_orders', 'w3', 'unit_unresolved', 'warning', 'Unit 2014 is not in the unit list')`),
  ])
})

describe('imported work orders', () => {
  it('show the unit as written when it did not resolve', async () => {
    const w3 = (await workOrders()).find((w) => w.id === 'w3')!
    expect(w3).toMatchObject({ units: [], rawUnitText: '2014', partsUsed: null })
  })

  it('keeps an approved work order with no date on the grid, at the top', async () => {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO work_orders (id, opened_on, review_status, raw_unit_text) VALUES ('w-nodate', NULL, 'approved', '7117')`),
      env.DB.prepare(`INSERT INTO work_order_units (work_order_id, unit_id) VALUES ('w-nodate', 'u1')`),
      env.DB.prepare(`INSERT INTO work_orders (id, opened_on, review_status) VALUES ('w-old', '2025-01-01', 'approved')`),
    ])
    const ids = (await json<WorkOrder[]>(await call('/api/work-orders?from=2026-05-01&to=2026-10-31'))).map((w) => w.id)
    expect(ids[0]).toBe('w-nodate')
    expect(ids).toContain('w1')
    expect(ids).not.toContain('w-old')
  })

  it('will not approve a work order with no date, and will not let the date be cleared', async () => {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO work_orders (id, opened_on, review_status, raw_unit_text) VALUES ('w-blank', NULL, 'needs_review', '4316')`),
      env.DB.prepare(`INSERT INTO work_order_units (work_order_id, unit_id) VALUES ('w-blank', 'u1')`),
    ])
    const blocked = await call('/api/work-orders/review-status', 'POST', { ids: ['w-blank'], status: 'approved' })
    expect(blocked.status).toBe(422)
    expect(((await blocked.json()) as { error: string }).error).toContain('no date')
    expect((await call('/api/work-orders/w1', 'PATCH', { field: 'openedOn', value: '' })).status).toBe(422)
    expect((await call('/api/work-orders/w1', 'PATCH', { field: 'openedOn', value: '2026-10-20' })).status).toBe(200)
  })
})

describe('reject / restore', () => {
  it('takes a work order out of the grid, logs the reason, and Undo brings it back', async () => {
    expect((await call('/api/work-orders/w2/reject', 'POST', { reason: 'duplicate of #105' })).status).toBe(200)
    expect((await workOrders()).map((w) => w.id)).not.toContain('w2')
    const log = await env.DB.prepare(`SELECT field, new_value FROM field_corrections WHERE record_id = 'w2'`).first()
    expect(log).toEqual({ field: 'rejected', new_value: 'duplicate of #105' })
    expect((await call('/api/work-orders/w2', 'PATCH', { field: 'repairsText', value: 'x' })).status).toBe(409)
    expect((await call('/api/work-orders/review-status', 'POST', { ids: ['w2'], status: 'approved' })).status).toBe(422)
    expect((await call('/api/work-orders/w2/restore', 'POST')).status).toBe(200)
    expect((await workOrders()).map((w) => w.id)).toContain('w2')
  })
  it('needs a reason, and refuses while POs are linked', async () => {
    expect((await call('/api/work-orders/w2/reject', 'POST', { reason: ' ' })).status).toBe(422)
    await env.DB.prepare(`UPDATE purchase_orders SET work_order_id = 'w1' WHERE id = 'p1'`).run()
    expect((await call('/api/work-orders/w1/reject', 'POST', { reason: 'dup' })).status).toBe(409)
  })
})

describe('PO suggestions and linking', () => {
  it('suggests unlinked POs for the same unit within two weeks, best first', async () => {
    const sug = await json<PoSuggestion[]>(await call('/api/work-orders/w1/po-suggestions'))
    expect(sug.map((s) => s.po.poNumber)).toEqual(['503538', '503540'])
    expect(sug[0]!.reasons).toEqual(['same day', 'same shop'])
    expect(sug[1]!.reasons).toEqual(['2 days apart', 'part 10000001'])
  })
  it('links an approved PO (only the link changes), refuses a second work order, and unlinks', async () => {
    const linked = await json<PurchaseOrder>(await call('/api/purchase-orders/p1/work-order', 'POST', { workOrderId: 'w1' }))
    expect(linked).toMatchObject({ workOrderId: 'w1', reviewStatus: 'approved' })
    expect((await json<PurchaseOrder[]>(await call('/api/purchase-orders?workOrder=w1'))).map((p) => p.id)).toEqual(['p1'])
    expect((await json<PoSuggestion[]>(await call('/api/work-orders/w1/po-suggestions'))).map((s) => s.po.id)).not.toContain('p1')
    expect((await call('/api/purchase-orders/p1/work-order', 'POST', { workOrderId: 'w2' })).status).toBe(409)
    expect((await json<PurchaseOrder>(await call('/api/purchase-orders/p1/work-order', 'POST', { workOrderId: null }))).workOrderId).toBeNull()
    const logs = await env.DB.prepare(`SELECT COUNT(*) AS n FROM field_corrections WHERE record_id = 'p1' AND field = 'workOrderId'`).first<{ n: number }>()
    expect(logs?.n).toBe(2)
  })
})

describe('flags on a record', () => {
  it('lists open flags and dismisses one', async () => {
    const flags = await json<DataFlag[]>(await call('/api/flags?table=work_orders&record=w2'))
    expect(flags.map((f) => [f.rule, f.detail])).toEqual([['possible_duplicate', 'Same job as #105']])
    expect((await call(`/api/flags/${flags[0]!.id}/dismiss`, 'POST')).status).toBe(200)
    expect(await json<DataFlag[]>(await call('/api/flags?table=work_orders&record=w2'))).toEqual([])
    expect((await call('/api/flags?table=nope&record=w2')).status).toBe(400)
  })
})
