import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeEach, describe, expect, it } from 'vitest'
import worker from '../../worker/index'

async function call(path: string, method = 'GET', body?: unknown) {
  const ctx = createExecutionContext()
  const res = await worker.fetch(
    new Request(`https://fleet.test${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }) as Request<unknown, IncomingRequestCfProperties>,
    { ...env, ENVIRONMENT: 'development', DEV_USER_EMAIL: 'ops@example.com', ORS_API_KEY: '', GOOGLE_PLACES_KEY: '' },
    ctx,
  )
  await waitOnExecutionContext(ctx)
  return res
}

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM field_corrections`),
    env.DB.prepare(`DELETE FROM change_log`),
    env.DB.prepare(`DELETE FROM units`),
    env.DB.prepare(`INSERT INTO units (id, unit_number, kind, status) VALUES ('u1', '7101', 'truck', 'active')`),
  ])
})

describe('unit status', () => {
  it('retires a unit with a date, frees the number and logs it', async () => {
    const res = await call('/api/units/u1/status', 'POST', { status: 'sold', date: '2026-09-30' })
    expect(res.status).toBe(200)
    const row = await env.DB.prepare(`SELECT status, active_to AS activeTo FROM units WHERE id = 'u1'`).first()
    expect(row).toEqual({ status: 'sold', activeTo: '2026-09-30' })
    // the number can now be given to a new unit (partial unique index on active numbers)
    await env.DB.prepare(`INSERT INTO units (id, unit_number, kind, status) VALUES ('u2', '7101', 'truck', 'active')`).run()
    const log = await env.DB.prepare(`SELECT field, new_value AS v, corrected_by AS who FROM field_corrections WHERE record_id = 'u1'`).first()
    expect(log).toEqual({ field: 'status', v: 'sold since 2026-09-30', who: 'ops@example.com' })
    expect((await env.DB.prepare(`SELECT topic FROM change_log`).first())?.topic).toBe('units')
  })

  it('refuses to reactivate while another active unit has the number', async () => {
    await call('/api/units/u1/status', 'POST', { status: 'sold', date: '2026-09-30' })
    await env.DB.prepare(`INSERT INTO units (id, unit_number, kind, status) VALUES ('u2', '7101', 'truck', 'active')`).run()
    const res = await call('/api/units/u1/status', 'POST', { status: 'active' })
    expect(res.status).toBe(422)
    expect(((await res.json()) as { error: string }).error).toMatch(/in use by another active unit/)
  })

  it('validates the body and unknown units', async () => {
    expect((await call('/api/units/u1/status', 'POST', { status: 'scrapped' })).status).toBe(422)
    expect((await call('/api/units/nope/status', 'POST', { status: 'sold' })).status).toBe(404)
  })
})

describe('tank size', () => {
  it('saves a tank size and rejects silly values', async () => {
    expect((await call('/api/units/u1', 'PATCH', { field: 'tankLitres', value: '900' })).status).toBe(200)
    expect((await env.DB.prepare(`SELECT fuel_tank_litres AS t FROM units WHERE id = 'u1'`).first())?.t).toBe(900)
    expect((await call('/api/units/u1', 'PATCH', { field: 'tankLitres', value: '5' })).status).toBe(422)
    expect((await call('/api/units/u1', 'PATCH', { field: 'odometer', value: 'x' })).status).toBe(422)
    const units = (await (await call('/api/units')).json()) as { tankLitres: number; tankSource: string; activeTo: string | null }[]
    expect(units[0]).toMatchObject({ tankLitres: 900, tankSource: 'estimated', activeTo: null })
  })
})

describe('adding, editing and deleting units', () => {
  it('adds a unit with cleaned fields and logs it', async () => {
    const res = await call('/api/units', 'POST', { unitNumber: ' r 5030 ', kind: 'trailer', unitType: 'Reefer', plate: 'tk 1234', vin: '1zz aa0621dw00012', modelYear: '2021', ownership: 'Leased' })
    expect(res.status).toBe(201)
    const u = (await res.json()) as { id: string; unitNumber: string; plate: string; vin: string; modelYear: number; ownership: string; status: string }
    expect(u).toMatchObject({ unitNumber: 'R5030', plate: 'TK 1234', vin: '1ZZAA0621DW00012', modelYear: 2021, ownership: 'leased', status: 'active' })
    const log = await env.DB.prepare(`SELECT field, new_value AS v FROM field_corrections WHERE record_id = ?`).bind(u.id).first()
    expect(log).toEqual({ field: 'created', v: 'R5030' })
  })

  it('refuses a number an active unit already has, and bad input', async () => {
    expect((await call('/api/units', 'POST', { unitNumber: '7101', kind: 'truck' })).status).toBe(409)
    expect((await call('/api/units', 'POST', { unitNumber: '', kind: 'truck' })).status).toBe(422)
    expect((await call('/api/units', 'POST', { unitNumber: '9200', kind: 'bus' })).status).toBe(422)
    expect((await call('/api/units', 'POST', { unitNumber: '9200', kind: 'truck', modelYear: '1890' })).status).toBe(422)
  })

  it('edits one field at a time and logs old and new', async () => {
    expect((await call('/api/units/u1', 'PATCH', { field: 'plate', value: 'csu 663' })).status).toBe(200)
    expect((await call('/api/units/u1', 'PATCH', { field: 'ownership', value: 'owner_operator' })).status).toBe(200)
    expect((await call('/api/units/u1', 'PATCH', { field: 'unitNumber', value: '7199' })).status).toBe(200)
    const row = await env.DB.prepare(`SELECT unit_number AS n, plate, ownership FROM units WHERE id = 'u1'`).first()
    expect(row).toEqual({ n: '7199', plate: 'CSU 663', ownership: 'owner_operator' })
    const log = await env.DB.prepare(`SELECT old_value AS o, new_value AS v FROM field_corrections WHERE record_id = 'u1' AND field = 'unitNumber'`).first()
    expect(log).toEqual({ o: '7101', v: '7199' })
  })

  it('refuses to renumber onto another active unit', async () => {
    await env.DB.prepare(`INSERT INTO units (id, unit_number, kind, status) VALUES ('u2', '7102', 'truck', 'active')`).run()
    expect((await call('/api/units/u2', 'PATCH', { field: 'unitNumber', value: '7101' })).status).toBe(409)
    expect((await call('/api/units/u2', 'PATCH', { field: 'modelYear', value: 'abc' })).status).toBe(422)
  })

  it('deletes a unit with no history, but not one with records', async () => {
    await env.DB.prepare(`INSERT INTO units (id, unit_number, kind, status) VALUES ('u2', '7102', 'truck', 'active')`).run()
    expect((await call('/api/units/u2', 'DELETE')).status).toBe(200)
    expect(await env.DB.prepare(`SELECT 1 FROM units WHERE id = 'u2'`).first()).toBeNull()
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO work_orders (id, opened_on, repairs_text, review_status) VALUES ('w9', '2026-09-03', 'Brakes', 'approved')`),
      env.DB.prepare(`INSERT INTO work_order_units (work_order_id, unit_id) VALUES ('w9', 'u1')`),
    ])
    const res = await call('/api/units/u1', 'DELETE')
    expect(res.status).toBe(409)
    expect(((await res.json()) as { error: string }).error).toMatch(/Retire it instead/)
    expect(await env.DB.prepare(`SELECT 1 AS x FROM units WHERE id = 'u1'`).first()).toEqual({ x: 1 })
    await env.DB.batch([env.DB.prepare(`DELETE FROM work_order_units`), env.DB.prepare(`DELETE FROM work_orders`)])
  })
})

describe('unit profile maintenance', () => {
  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO purchase_orders (id, ledger, po_number, po_date, charge_target, unit_id, category, po_status, review_status, amount_original_minor, currency_original, amount_cad_minor)
         VALUES ('p1', 'main', '1', '2026-09-03', 'unit', 'u1', 'tires', 'filled', 'approved', 40000, 'CAD', 40000),
                ('p2', 'main', '2', '2026-09-17', 'unit', 'u1', NULL, 'filled', 'approved', 750000, 'CAD', 750000),
                ('p3', 'main', '3', '2026-09-20', 'unit', 'u1', NULL, 'filled', 'needs_review', 5000, 'CAD', 5000),
                ('p4', 'main', '4', NULL, 'unit', NULL, NULL, 'issued', 'draft', NULL, NULL, NULL)`,
      ),
      env.DB.prepare(`INSERT INTO work_orders (id, opened_on, repairs_text, review_status) VALUES ('w1', '2026-09-03', 'Tire change', 'approved'), ('w2', '2026-09-04', 'Duplicate', 'needs_review')`),
      env.DB.prepare(`UPDATE work_orders SET rejected_at = '2026-10-01' WHERE id = 'w2'`),
      env.DB.prepare(`INSERT INTO work_order_units (work_order_id, unit_id) VALUES ('w1', 'u1'), ('w2', 'u1')`),
    ])
  })

  it("returns the unit's work orders, POs and spend from approved POs only", async () => {
    const p = (await (await call('/api/units/u1?from=2026-09-01&to=2026-09-30')).json()) as {
      unit: { spendCadMinor: number }
      spendByMonth: { month: string; values: Record<string, number> }[]
      spendByCategory: { key: string; label: string; spendCadMinor: number }[]
      workOrders: { id: string }[]
      purchaseOrders: { id: string }[]
    }
    expect(p.workOrders.map((w) => w.id)).toEqual(['w1']) // rejected w2 left out
    expect(p.purchaseOrders.map((x) => x.id).sort()).toEqual(['p1', 'p2', 'p3']) // blanks left out, unapproved listed
    expect(p.spendByMonth.find((m) => m.month === '2026-09')!.values).toEqual({ parts: 0, tires: 40000, repair: 750000 })
    expect(p.unit.spendCadMinor).toBe(790000)
    expect(p.spendByCategory).toEqual([
      { key: 'other', label: 'Not categorised', spendCadMinor: 750000 },
      { key: 'tires', label: 'Tires', spendCadMinor: 40000 },
    ])
  })
})
