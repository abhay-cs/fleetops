// Work orders: the grid, single-field edits from the grid and the review screen, and approval.
// Every edit is logged in field_corrections; money re-converts to CAD when the amount, currency or date changes.
import { Hono } from 'hono'
import { z } from 'zod'
import type { Currency, Money, ReviewStatus, UnitRef, WorkOrder } from '../../shared/types'
import type { AppEnv } from '../auth/access'
import { parseAmountMinor, parseIsoDate, resolveUnits } from '../extraction/workOrder'
import { changeStmt } from '../lib/changes'
import { uuidv7 } from '../lib/ids'
import { moneyFor } from '../lib/money'
import { resolvePerformedBy } from '../lib/performedBy'

export const workOrderRoutes = new Hono<AppEnv>()

export interface WoRow {
  id: string
  legacy_number: string | null
  document_id: string | null
  opened_on: string | null
  repairs_text: string | null
  parts_used_text: string | null
  performed_by_text: string | null
  performed_by_vendor_id: string | null
  vendor_name: string | null
  invoice_number: string | null
  odometer: number | null
  odometer_unit: 'km' | 'mi' | null
  safety_due: string | null
  raw_unit_text: string | null
  rejected_at: string | null
  amount_original_minor: number | null
  currency_original: Currency | null
  currency_source: Money['currencySource']
  amount_cad_minor: number | null
  fx_rate_micro: number | null
  fx_rate_date: string | null
  fx_provisional: number
  review_status: ReviewStatus
  open_flags: number
}

export const WO_SELECT = `SELECT w.*, v.canonical_name AS vendor_name,
       (SELECT COUNT(*) FROM data_flags f WHERE f.record_table = 'work_orders' AND f.record_id = w.id AND f.status = 'open') AS open_flags
  FROM work_orders w LEFT JOIN vendors v ON v.id = w.performed_by_vendor_id`

export async function toWorkOrders(db: D1Database, rows: WoRow[]): Promise<WorkOrder[]> {
  if (!rows.length) return []
  const ids = JSON.stringify(rows.map((r) => r.id))
  // json_each keeps this to one bound parameter however many rows (D1 allows 100 per query).
  const [{ results: units }, { results: pos }] = await Promise.all([
    db
      .prepare(
        `SELECT wu.work_order_id AS woId, u.id, u.unit_number AS unitNumber, u.kind FROM work_order_units wu JOIN units u ON u.id = wu.unit_id
          WHERE wu.work_order_id IN (SELECT value FROM json_each(?)) ORDER BY u.unit_number`,
      )
      .bind(ids)
      .all<UnitRef & { woId: string }>(),
    db.prepare(`SELECT id, work_order_id AS woId FROM purchase_orders WHERE work_order_id IN (SELECT value FROM json_each(?))`).bind(ids).all<{ id: string; woId: string }>(),
  ])
  return rows.map((w) => ({
    id: w.id,
    legacyNumber: w.legacy_number,
    openedOn: w.opened_on,
    units: units.filter((u) => u.woId === w.id).map(({ id, unitNumber, kind }) => ({ id, unitNumber, kind })),
    rawUnitText: w.raw_unit_text,
    repairsText: w.repairs_text,
    partsUsed: w.parts_used_text,
    performedByText: w.performed_by_text,
    vendorId: w.performed_by_vendor_id,
    vendorName: w.vendor_name,
    invoiceNumber: w.invoice_number,
    odometer: w.odometer,
    odometerUnit: w.odometer_unit,
    safetyDue: w.safety_due,
    money: {
      amountOriginalMinor: w.amount_original_minor,
      currencyOriginal: w.currency_original,
      currencySource: w.currency_source,
      amountCadMinor: w.amount_cad_minor,
      fxRateMicro: w.fx_rate_micro,
      fxRateDate: w.fx_rate_date,
      fxProvisional: w.fx_provisional === 1,
    },
    reviewStatus: w.review_status,
    documentId: w.document_id,
    openFlags: w.open_flags,
    purchaseOrderIds: pos.filter((p) => p.woId === w.id).map((p) => p.id),
    // The paper-template fields (repair lines, trailer inspection) land with the next migration; the reader still
    // fills the single-line Excel shape.
    template: 'legacy' as const,
    vehicle: { makeModelYear: null, plate: null, vin: null },
    inspectedBy: w.performed_by_text,
    lines: [],
    inspection: null,
    attention: [],
  }))
}

async function loadWorkOrder(db: D1Database, id: string): Promise<WorkOrder | null> {
  const row = await db.prepare(`${WO_SELECT} WHERE w.id = ?`).bind(id).first<WoRow>()
  return row ? (await toWorkOrders(db, [row]))[0]! : null
}

/** Approved rows in the date range, plus anything not yet approved, plus approved rows with no date (NULL is not in any month). */
workOrderRoutes.get('/work-orders', async (c) => {
  const q = c.req.query()
  const kind = q.kind === 'truck' || q.kind === 'trailer' ? q.kind : 'all'
  const { results } = await c.env.DB.prepare(
    `${WO_SELECT}
      WHERE (w.review_status <> 'approved' OR w.opened_on IS NULL OR w.opened_on BETWEEN ?1 AND ?2)
        AND w.rejected_at IS NULL
        AND (?3 IS NULL OR EXISTS (SELECT 1 FROM work_order_units x WHERE x.work_order_id = w.id AND x.unit_id = ?3))
        AND (?4 = 'all' OR NOT EXISTS (SELECT 1 FROM work_order_units x WHERE x.work_order_id = w.id)
             OR EXISTS (SELECT 1 FROM work_order_units x JOIN units u ON u.id = x.unit_id WHERE x.work_order_id = w.id AND u.kind = ?4))
      ORDER BY w.opened_on IS NULL DESC, w.opened_on DESC, w.created_at DESC LIMIT 2000`,
  )
    .bind(q.from ?? '0000-01-01', q.to ?? '9999-12-31', q.unit || null, kind)
    .all<WoRow>()
  return c.json(await toWorkOrders(c.env.DB, results))
})

const editSchema = z.object({ field: z.string(), value: z.string().nullable() })

/** Which open flags an edit to this field settles. */
const FLAG_RULES_BY_FIELD: Record<string, string[]> = {
  units: ['unit_unresolved'],
  performedByText: ['unknown_vendor'],
  currency: ['currency_assumed', 'fx_missing'],
  amount: ['fx_missing'],
  openedOn: ['fx_missing', 'date_missing'],
}

const shown = (w: WorkOrder, field: string): string => {
  switch (field) {
    case 'units':
      return w.units.map((u) => u.unitNumber).join(', ') || (w.rawUnitText ?? '')
    case 'amount':
      return w.money.amountOriginalMinor == null ? '' : (w.money.amountOriginalMinor / 100).toFixed(2)
    case 'currency':
      return w.money.currencyOriginal ?? ''
    default:
      return String((w as unknown as Record<string, unknown>)[field] ?? '')
  }
}

workOrderRoutes.patch('/work-orders/:id', async (c) => {
  const db = c.env.DB
  const id = c.req.param('id')
  const body = editSchema.safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'Send { field, value }.' }, 400)
  const w = await loadWorkOrder(db, id)
  if (!w) return c.json({ error: 'Work order not found' }, 404)
  if (w.reviewStatus === 'approved') return c.json({ error: 'Approved work orders are locked. Move it back to review to change it.' }, 409)
  const rejected = await db.prepare(`SELECT rejected_at AS at FROM work_orders WHERE id = ?`).bind(id).first<{ at: string | null }>()
  if (rejected?.at) return c.json({ error: 'This work order was rejected. Restore it to change it.' }, 409)

  const { field } = body.data
  const v = (body.data.value ?? '').trim()
  const old = shown(w, field)
  const stmts: D1PreparedStatement[] = []
  const set = (sql: string, ...args: unknown[]) => stmts.push(db.prepare(`UPDATE work_orders SET ${sql}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`).bind(...args, id))
  let remoney: { amount: number | null; currency: Currency | null; source: Money['currencySource']; date: string | null } | null = null
  const invalid = (msg: string) => c.json({ error: msg }, 422)

  switch (field) {
    case 'legacyNumber':
      set('legacy_number = ?', v || null)
      break
    case 'repairsText':
      set('repairs_text = ?', v || null)
      break
    case 'partsUsed':
      set('parts_used_text = ?', v || null)
      break
    case 'invoiceNumber':
      set('invoice_number = ?', v || null)
      break
    case 'openedOn': {
      if (!v) return invalid('A date is required. Use the day the work was done.')
      const d = parseIsoDate(v)
      if (!d) return invalid('Use a date like 2026-09-18.')
      set('opened_on = ?', d)
      remoney = { amount: w.money.amountOriginalMinor, currency: w.money.currencyOriginal, source: w.money.currencySource, date: d }
      break
    }
    case 'safetyDue': {
      const d = v ? parseIsoDate(v) : null
      if (v && !d) return invalid('Use a date like 2026-09-18.')
      set('safety_due = ?', d)
      break
    }
    case 'odometer': {
      const n = v.replace(/[,\s]/g, '')
      if (n && !/^\d+$/.test(n)) return invalid('Odometer must be a whole number of km.')
      set('odometer = ?, odometer_unit = ?', n ? Number(n) : null, n ? 'km' : null)
      break
    }
    case 'performedByText': {
      const { vendorId, mechanicId } = await resolvePerformedBy(db, v)
      set('performed_by_text = ?, performed_by_vendor_id = ?, performed_by_mechanic_id = ?', v || null, vendorId, mechanicId)
      break
    }
    case 'units': {
      const { ids, unresolved } = await resolveUnits(db, v)
      if (unresolved.length) return invalid(`Unit not found: ${unresolved.join(', ')}.`)
      stmts.push(db.prepare(`DELETE FROM work_order_units WHERE work_order_id = ?`).bind(id))
      for (const u of ids) stmts.push(db.prepare(`INSERT INTO work_order_units (work_order_id, unit_id) VALUES (?, ?)`).bind(id, u))
      set('raw_unit_text = ?', v || null)
      break
    }
    case 'amount': {
      const amount = v ? parseAmountMinor(v) : null
      if (v && amount == null) return invalid('Amount must be a number like 512.40. A cell with two amounts needs splitting by hand.')
      remoney = { amount, currency: w.money.currencyOriginal ?? (amount == null ? null : 'CAD'), source: w.money.currencySource ?? 'assumed', date: w.openedOn }
      break
    }
    case 'currency': {
      if (v && v !== 'CAD' && v !== 'USD') return invalid('Currency must be CAD or USD.')
      remoney = { amount: w.money.amountOriginalMinor, currency: (v || null) as Currency | null, source: v ? 'explicit' : 'assumed', date: w.openedOn }
      break
    }
    default:
      return invalid(`Field ${field} is not editable`)
  }

  if (remoney) {
    const m = await moneyFor(db, remoney.amount, remoney.currency, remoney.source, remoney.date)
    set(
      'amount_original_minor = ?, currency_original = ?, currency_source = ?, amount_cad_minor = ?, fx_rate_micro = ?, fx_rate_date = ?, fx_provisional = ?',
      m.amountOriginalMinor,
      m.currencyOriginal,
      m.currencySource,
      m.amountCadMinor,
      m.fxRateMicro,
      m.fxRateDate,
      m.fxProvisional ? 1 : 0,
    )
  }

  const settles = FLAG_RULES_BY_FIELD[field] ?? []
  if (settles.length) {
    stmts.push(
      db
        .prepare(`UPDATE data_flags SET status = 'resolved', resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE record_table = 'work_orders' AND record_id = ? AND status = 'open' AND rule IN (SELECT value FROM json_each(?))`)
        .bind(id, JSON.stringify(settles)),
    )
  }
  if (old !== v)
    stmts.push(
      db
        .prepare(`INSERT INTO field_corrections (id, document_id, record_table, record_id, field, old_value, new_value, corrected_by) VALUES (?, ?, 'work_orders', ?, ?, ?, ?, ?)`)
        .bind(uuidv7(), w.documentId, id, field, old || null, v || null, c.get('user').email),
    )
  stmts.push(changeStmt(db, 'work_orders', id), changeStmt(db, 'flags', id))
  await db.batch(stmts)
  // A USD amount with no synced rate still has no CAD figure: keep that flag open.
  const after = (await loadWorkOrder(db, id))!
  if (after.money.currencyOriginal === 'USD' && after.money.amountCadMinor == null && settles.includes('fx_missing'))
    await db
      .prepare(`INSERT INTO data_flags (id, record_table, record_id, rule, severity, detail) VALUES (?, 'work_orders', ?, 'fx_missing', 'warning', ?)`)
      .bind(uuidv7(), id, 'No USD/CAD rate synced for this date yet; the CAD amount is empty.')
      .run()
  return c.json((await loadWorkOrder(db, id))!)
})

const statusSchema = z.object({ ids: z.array(z.string()).min(1).max(100), status: z.enum(['draft', 'needs_review', 'approved']) })

/** Approve (or send back) work orders. Approval needs a date, a unit and no open error flags; it also approves the source photo. */
workOrderRoutes.post('/work-orders/review-status', async (c) => {
  const db = c.env.DB
  const body = statusSchema.safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'Send { ids, status }.' }, 400)
  const { ids, status } = body.data
  const user = c.get('user').email
  const { results } = await db
    .prepare(
      `SELECT w.id, w.document_id AS documentId, COALESCE(w.legacy_number, 'Work order') AS label, w.rejected_at AS rejectedAt, w.opened_on AS openedOn,
              (SELECT COUNT(*) FROM work_order_units x WHERE x.work_order_id = w.id) AS units,
              (SELECT COUNT(*) FROM data_flags f WHERE f.record_table = 'work_orders' AND f.record_id = w.id AND f.status = 'open' AND f.severity = 'error') AS errors
         FROM work_orders w WHERE w.id IN (SELECT value FROM json_each(?))`,
    )
    .bind(JSON.stringify(ids))
    .all<{ id: string; documentId: string | null; label: string; rejectedAt: string | null; openedOn: string | null; units: number; errors: number }>()
  if (status === 'approved') {
    for (const r of results) {
      if (r.rejectedAt) return c.json({ error: `Work order ${r.label} was rejected. Restore it first.` }, 422)
      if (r.errors) return c.json({ error: `Work order ${r.label} has ${r.errors} open error flag(s). Fix or dismiss them first.` }, 422)
      if (!r.openedOn) return c.json({ error: `Work order ${r.label} has no date. Add the date first.` }, 422)
      if (!r.units) return c.json({ error: `Work order ${r.label} has no unit. Pick the unit(s) first.` }, 422)
    }
  }
  const stmts = results.flatMap((r) => [
    db
      .prepare(`UPDATE work_orders SET review_status = ?, approved_by = ?, approved_at = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`)
      .bind(status, status === 'approved' ? user : null, status === 'approved' ? new Date().toISOString() : null, r.id),
    ...(r.documentId ? [db.prepare(`UPDATE documents SET status = ? WHERE id = ?`).bind(status === 'approved' ? 'approved' : 'needs_review', r.documentId)] : []),
    ...(status === 'approved'
      ? [
          db
            .prepare(
              `UPDATE data_flags SET status = 'resolved', resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE record_table = 'work_orders' AND record_id = ? AND status = 'open' AND rule = 'date_missing'`,
            )
            .bind(r.id),
        ]
      : []),
    db
      .prepare(`INSERT INTO field_corrections (id, document_id, record_table, record_id, field, old_value, new_value, corrected_by) VALUES (?, ?, 'work_orders', ?, 'review_status', NULL, ?, ?)`)
      .bind(uuidv7(), r.documentId, r.id, status, user),
    changeStmt(db, 'work_orders', r.id),
  ])
  if (stmts.length) await db.batch([...stmts, changeStmt(db, 'documents'), changeStmt(db, 'flags')])
  return c.json({ changed: results.length })
})

const rejectSchema = z.object({ reason: z.string().trim().min(1).max(500) })

/**
 * Reject a work order (a duplicate or junk row): it stays for the record, logged with the reason, but leaves the grid
 * and can never be approved, so it never reaches the numbers. Restore undoes it.
 */
workOrderRoutes.post('/work-orders/:id/reject', async (c) => {
  const db = c.env.DB
  const id = c.req.param('id')
  const body = rejectSchema.safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'Say why it is rejected (e.g. "duplicate of #6").' }, 422)
  const w = await db
    .prepare(`SELECT review_status AS status, rejected_at AS rejectedAt, document_id AS documentId, (SELECT COUNT(*) FROM purchase_orders p WHERE p.work_order_id = w.id) AS pos FROM work_orders w WHERE id = ?`)
    .bind(id)
    .first<{ status: ReviewStatus; rejectedAt: string | null; documentId: string | null; pos: number }>()
  if (!w) return c.json({ error: 'Work order not found' }, 404)
  if (w.rejectedAt) return c.json({ ok: true })
  if (w.status === 'approved') return c.json({ error: 'Approved work orders are locked. Move it back to review first.' }, 409)
  if (w.pos) return c.json({ error: `This work order has ${w.pos} linked PO(s). Unlink them first, so their cost isn't lost.` }, 409)
  const user = c.get('user').email
  await db.batch([
    db.prepare(`UPDATE work_orders SET rejected_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), rejected_by = ?, rejected_reason = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`).bind(user, body.data.reason, id),
    db
      .prepare(`INSERT INTO field_corrections (id, document_id, record_table, record_id, field, old_value, new_value, corrected_by) VALUES (?, ?, 'work_orders', ?, 'rejected', NULL, ?, ?)`)
      .bind(uuidv7(), w.documentId, id, body.data.reason, user),
    changeStmt(db, 'work_orders', id),
  ])
  return c.json({ ok: true })
})

workOrderRoutes.post('/work-orders/:id/restore', async (c) => {
  const db = c.env.DB
  const id = c.req.param('id')
  const w = await db.prepare(`SELECT rejected_reason AS reason, document_id AS documentId FROM work_orders WHERE id = ? AND rejected_at IS NOT NULL`).bind(id).first<{ reason: string | null; documentId: string | null }>()
  if (!w) return c.json({ ok: true })
  await db.batch([
    db.prepare(`UPDATE work_orders SET rejected_at = NULL, rejected_by = NULL, rejected_reason = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`).bind(id),
    db
      .prepare(`INSERT INTO field_corrections (id, document_id, record_table, record_id, field, old_value, new_value, corrected_by) VALUES (?, ?, 'work_orders', ?, 'rejected', ?, NULL, ?)`)
      .bind(uuidv7(), w.documentId, id, w.reason, c.get('user').email),
    changeStmt(db, 'work_orders', id),
  ])
  return c.json({ ok: true })
})
