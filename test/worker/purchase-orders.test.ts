import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeEach, describe, expect, it } from 'vitest'
import type { PurchaseOrder } from '../../shared/types'
import worker from '../../worker/index'

async function call(path: string, method = 'GET', body?: unknown) {
  const ctx = createExecutionContext()
  const init: RequestInit = { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }
  const res = await worker.fetch(new Request(`https://fleet.test${path}`, init) as Request<unknown, IncomingRequestCfProperties>, { ...env, ENVIRONMENT: 'development', DEV_USER_EMAIL: 'ops@example.com' }, ctx)
  await waitOnExecutionContext(ctx)
  return res
}

const list = async (qs = '') => (await (await call(`/api/purchase-orders${qs}`)).json()) as PurchaseOrder[]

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
    env.DB.prepare(`DELETE FROM fx_rates`),
    env.DB.prepare(`DELETE FROM work_order_units`),
    env.DB.prepare(`DELETE FROM units`),
    env.DB.prepare(`INSERT INTO units (id, unit_number, kind) VALUES ('u1', '7106', 'truck'), ('u2', 'R5002', 'trailer')`),
    env.DB.prepare(`INSERT INTO vendors (id, canonical_name) VALUES ('v1', 'Summit')`),
    env.DB.prepare(`INSERT INTO vendor_aliases (alias, vendor_id) VALUES ('summit', 'v1')`),
    env.DB.prepare(`INSERT INTO fx_rates (rate_date, rate_micro) VALUES ('2025-10-10', 1400000)`),
    env.DB.prepare(
      `INSERT INTO purchase_orders (id, ledger, po_number, po_date, charge_target, unit_id, raw_unit_text, vendor_id, raw_vendor_text, po_status, review_status,
         amount_original_minor, currency_original, currency_source, amount_cad_minor, fx_rate_micro)
       VALUES ('p1', 'main', '503001', '2025-10-14', 'unit', 'u1', '7106', 'v1', 'Summit', 'filled', 'approved', 10000, 'CAD', 'assumed', 10000, 1000000),
              ('p2', 'main', '503002', '2025-10-15', 'unit', NULL, '7109', NULL, 'Lakeside', 'filled', 'needs_review', 5000, 'USD', 'explicit', 7000, 1400000),
              ('p3', 'main', '503003', '2025-10-16', 'unit', 'u2', 'r5002', 'v1', 'summit', 'filled', 'approved', 2000, 'CAD', 'assumed', 2000, 1000000),
              ('p4', 'main', '503004', NULL, 'unit', NULL, NULL, NULL, NULL, 'issued', 'draft', NULL, NULL, NULL, NULL, NULL),
              ('p5', 'main', '503005', '2024-01-05', 'shop', NULL, 'Shop', 'v1', 'Summit', 'filled', 'approved', 3000, 'CAD', 'assumed', 3000, 1000000)`,
    ),
    env.DB.prepare(`INSERT INTO work_orders (id, opened_on) VALUES ('w1', '2025-10-15')`),
    env.DB.prepare(`UPDATE purchase_orders SET work_order_id = 'w1' WHERE id IN ('p1', 'p3')`),
    env.DB.prepare(`INSERT INTO purchase_order_lines (id, purchase_order_id, part_number, description, quantity, unit_price_minor) VALUES ('l1', 'p1', '10000001', 'Cab airbag', 2, 20600), ('l2', 'p1', '10000002', NULL, 1, NULL)`),
    env.DB.prepare(`INSERT INTO data_flags (id, record_table, record_id, rule, severity, detail) VALUES ('f1', 'purchase_orders', 'p2', 'unit_unresolved', 'warning', 'x'), ('f2', 'purchase_orders', 'p1', 'currency_assumed', 'info', 'x')`),
  ])
})

describe('GET /api/purchase-orders', () => {
  it('lists filled rows newest first, then blanks; counts only non-info flags', async () => {
    const rows = await list('?from=2025-10-01&to=2025-10-31')
    expect(rows.map((r) => r.poNumber)).toEqual(['503003', '503002', '503001', '503004'])
    expect(rows.find((r) => r.id === 'p2')!.openFlags).toBe(1)
    expect(rows.find((r) => r.id === 'p1')!.openFlags).toBe(0)
    expect(rows.find((r) => r.id === 'p1')!).toMatchObject({ unit: { unitNumber: '7106', kind: 'truck' }, vendorName: 'Summit' })
  })
  it('returns part lines, and a work order\'s POs whatever the date range', async () => {
    const p1 = (await list('?from=2025-10-01&to=2025-10-31')).find((r) => r.id === 'p1')!
    expect(p1.lines).toEqual([
      { id: 'l1', partNumber: '10000001', description: 'Cab airbag', quantity: 2, unitPriceMinor: 20600 },
      { id: 'l2', partNumber: '10000002', description: null, quantity: 1, unitPriceMinor: null },
    ])
    expect((await list('?workOrder=w1&from=2030-01-01&to=2030-01-31')).map((r) => r.id)).toEqual(['p1', 'p3'])
  })
  it('filters by unit and kind, hiding blanks', async () => {
    expect((await list('?unit=u1')).map((r) => r.id)).toEqual(['p1'])
    expect((await list('?kind=trailer')).map((r) => r.id)).toEqual(['p3'])
  })
  it('keeps unapproved rows outside the date range', async () => {
    expect((await list('?from=2026-01-01&to=2026-01-31')).map((r) => r.id)).toEqual(['p2', 'p4'])
  })
})

describe('PATCH /api/purchase-orders/:id', () => {
  it('links a unit, settles the flag and logs the correction', async () => {
    const res = await call('/api/purchase-orders/p2', 'PATCH', { field: 'unit', value: 'r5002' })
    expect(res.status).toBe(200)
    expect(((await res.json()) as PurchaseOrder).unit?.unitNumber).toBe('R5002')
    const flag = await env.DB.prepare(`SELECT status FROM data_flags WHERE id = 'f1'`).first<{ status: string }>()
    expect(flag?.status).toBe('resolved')
    const log = await env.DB.prepare(`SELECT old_value, new_value, corrected_by FROM field_corrections WHERE record_id = 'p2'`).first()
    expect(log).toEqual({ old_value: '7109', new_value: 'r5002', corrected_by: 'ops@example.com' })
  })
  it('re-converts USD at the BoC rate when the amount changes', async () => {
    const po = (await (await call('/api/purchase-orders/p2', 'PATCH', { field: 'amount', value: '100.00' })).json()) as PurchaseOrder
    expect(po.money).toMatchObject({ amountOriginalMinor: 10000, currencyOriginal: 'USD', amountCadMinor: 14000, fxRateDate: '2025-10-10' })
  })
  it('sets Shop as a charge target, not a unit', async () => {
    const po = (await (await call('/api/purchase-orders/p2', 'PATCH', { field: 'unit', value: 'Shop' })).json()) as PurchaseOrder
    expect(po).toMatchObject({ chargeTarget: 'shop', unit: null, rawUnitText: 'Shop' })
  })
  it('refuses two units, unknown units and two amounts', async () => {
    expect((await call('/api/purchase-orders/p2', 'PATCH', { field: 'unit', value: '7106/R5002' })).status).toBe(422)
    expect((await call('/api/purchase-orders/p2', 'PATCH', { field: 'unit', value: '9999' })).status).toBe(422)
    expect((await call('/api/purchase-orders/p2', 'PATCH', { field: 'amount', value: '$800.00 core 150.00' })).status).toBe(422)
  })
  it('locks approved rows', async () => {
    expect((await call('/api/purchase-orders/p1', 'PATCH', { field: 'description', value: 'x' })).status).toBe(409)
  })
  it('turns a blank pre-issued number into a PO to review', async () => {
    const po = (await (await call('/api/purchase-orders/p4', 'PATCH', { field: 'vendor', value: 'SUMMIT' })).json()) as PurchaseOrder
    expect(po).toMatchObject({ poStatus: 'filled', reviewStatus: 'needs_review', vendorId: 'v1' })
  })
})

describe('POST /api/purchase-orders/review-status', () => {
  it('approves and sends back', async () => {
    expect((await call('/api/purchase-orders/review-status', 'POST', { ids: ['p2'], status: 'approved' })).status).toBe(200)
    expect((await call('/api/purchase-orders/review-status', 'POST', { ids: ['p1'], status: 'needs_review' })).status).toBe(200)
    const rows = await list()
    expect(rows.find((r) => r.id === 'p2')!.reviewStatus).toBe('approved')
    expect(rows.find((r) => r.id === 'p1')!.reviewStatus).toBe('needs_review')
  })
  it('refuses to approve a blank number', async () => {
    expect((await call('/api/purchase-orders/review-status', 'POST', { ids: ['p4'], status: 'approved' })).status).toBe(422)
  })
})

describe('POST /api/work-orders/:id/purchase-orders (Create PO)', () => {
  const create = (groups: unknown) => call('/api/work-orders/w1/purchase-orders', 'POST', { groups })
  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM work_order_units`),
      env.DB.prepare(`INSERT INTO work_order_units (work_order_id, unit_id) VALUES ('w1', 'u1')`),
      env.DB.prepare(`UPDATE work_orders SET legacy_number = '16', parts_used_text = '10000001 x2, ABC1234' WHERE id = 'w1'`),
    ])
  })

  it('makes one PO per supplier on the next blank numbers, with part lines, charged to the unit and linked', async () => {
    await env.DB.prepare(
      `INSERT INTO purchase_orders (id, ledger, po_number, po_status, review_status) VALUES ('b1', 'main', '503010', 'issued', 'draft'), ('b2', 'main', '503011', 'issued', 'draft')`,
    ).run()
    const res = await create([
      { vendor: 'summit', lines: [{ partNumber: 'ABC1234', description: 'Airbag lock', quantity: 1 }] },
      { vendor: 'Keystone', lines: [{ partNumber: '10000001', description: 'Cab airbag', quantity: 2 }, { partNumber: '10000002', description: null, quantity: 1 }] },
    ])
    expect(res.status).toBe(200)
    const pos = (await res.json()) as PurchaseOrder[]
    expect(pos.map((p) => [p.poNumber, p.vendorId, p.rawVendorText, p.lines.length])).toEqual([
      ['503010', 'v1', 'summit', 1], // 503004 is an older unused blank (before the last used number 503005): skipped
      ['503011', null, 'Keystone', 2],
    ])
    for (const p of pos) expect(p).toMatchObject({ workOrderId: 'w1', poStatus: 'filled', reviewStatus: 'draft', paymentStatus: 'due', unit: { id: 'u1' }, chargeTarget: 'unit' })
    expect(pos[1]!.lines[0]).toMatchObject({ partNumber: '10000001', quantity: 2, unitPriceMinor: null })
    expect(pos[0]!.description).toBe('Parts for work order 7106 2025-10-15: ABC1234 Airbag lock')
    const crownFlag = await env.DB.prepare(`SELECT rule FROM data_flags WHERE record_id = ?`).bind(pos[1]!.id).first<{ rule: string }>()
    expect(crownFlag?.rule).toBe('unknown_vendor')
    expect((await list('?workOrder=w1')).map((p) => p.poNumber)).toEqual(expect.arrayContaining(['503010', '503011']))
  })

  it('issues the next number when no blank is left, and never reuses older or reserved blanks', async () => {
    await env.DB.prepare(`INSERT INTO purchase_orders (id, ledger, po_number, po_status, review_status, raw_vendor_text) VALUES ('b3', 'main', '503007', 'issued', 'draft', 'North Side')`).run()
    const [po] = (await (await create([{ vendor: 'Summit', lines: [{ partNumber: 'X1', description: null, quantity: 1 }] }])).json()) as PurchaseOrder[]
    expect(po!.poNumber).toBe('503008') // 503004 is older than the last used; 503007 is reserved for North Side
  })

  it('flags a work order with several units instead of guessing', async () => {
    await env.DB.prepare(`INSERT INTO work_order_units (work_order_id, unit_id) VALUES ('w1', 'u2')`).run()
    const [po] = (await (await create([{ vendor: 'Summit', lines: [{ partNumber: 'X1', description: null, quantity: 1 }] }])).json()) as PurchaseOrder[]
    expect(po).toMatchObject({ unit: null, rawUnitText: '7106, R5002' })
    const rules = (await env.DB.prepare(`SELECT rule FROM data_flags WHERE record_id = ?`).bind(po!.id).all<{ rule: string }>()).results.map((r) => r.rule)
    expect(rules).toContain('unit_multiple')
  })

  it('refuses an empty order and an unknown work order', async () => {
    expect((await create([])).status).toBe(422)
    expect((await create([{ vendor: 'Summit', lines: [{ partNumber: '', description: '', quantity: 1 }] }])).status).toBe(422)
    expect((await call('/api/work-orders/nope/purchase-orders', 'POST', { groups: [{ vendor: 'E', lines: [{ partNumber: 'X', description: null, quantity: 1 }] }] })).status).toBe(404)
  })
})

describe('PUT /api/purchase-orders/:id/lines', () => {
  it('replaces lines with prices and logs the change', async () => {
    await env.DB.prepare(`UPDATE purchase_orders SET review_status = 'needs_review' WHERE id = 'p1'`).run()
    const res = await call('/api/purchase-orders/p1/lines', 'PUT', { lines: [{ partNumber: '10000001', description: 'Cab airbag', quantity: 2, unitPriceMinor: 20600 }] })
    expect(res.status).toBe(200)
    expect(((await res.json()) as PurchaseOrder).lines).toMatchObject([{ partNumber: '10000001', quantity: 2, unitPriceMinor: 20600 }])
    const log = await env.DB.prepare(`SELECT field FROM field_corrections WHERE record_id = 'p1'`).first<{ field: string }>()
    expect(log?.field).toBe('lines')
  })
  it('locks approved POs and rejects bad lines', async () => {
    expect((await call('/api/purchase-orders/p1/lines', 'PUT', { lines: [] })).status).toBe(409)
    expect((await call('/api/purchase-orders/p2/lines', 'PUT', { lines: [{ partNumber: 'X', description: null, quantity: 0, unitPriceMinor: null }] })).status).toBe(422)
  })
})

describe('work order Parts used', () => {
  it('is returned and editable on the work order', async () => {
    await env.DB.prepare(`UPDATE work_orders SET review_status = 'needs_review' WHERE id = 'w1'`).run()
    const res = await call('/api/work-orders/w1', 'PATCH', { field: 'partsUsed', value: '10000001 x2, ABC1234' })
    expect(res.status).toBe(200)
    expect(((await res.json()) as { partsUsed: string | null }).partsUsed).toBe('10000001 x2, ABC1234')
  })
})
