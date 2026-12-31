// Purchase orders: the grid (both ledgers), single-field edits, part lines, approval, and "Create PO" from a work order
// (one PO per supplier). Same rules as work orders: every edit is logged in field_corrections, money re-converts to CAD
// when the amount, currency or date changes, approved rows are locked.
import { Hono } from 'hono'
import { z } from 'zod'
import type { ChargeTarget, Currency, Ledger, Money, PaymentStatus, PoLine, PoStatus, PoSuggestion, PurchaseOrder, ReviewStatus, UnitKind } from '../../shared/types'
import type { AppEnv } from '../auth/access'
import { parseAmountMinor, parseIsoDate, resolveUnits } from '../extraction/workOrder'
import { changeStmt } from '../lib/changes'
import { uuidv7 } from '../lib/ids'
import { moneyFor } from '../lib/money'
import { localDay } from '../lib/time'

export const purchaseOrderRoutes = new Hono<AppEnv>()

export interface PoRow {
  id: string
  ledger: Ledger
  po_number: string | null
  po_date: string | null
  charge_target: ChargeTarget
  unit_id: string | null
  unit_number: string | null
  unit_kind: UnitKind | null
  raw_unit_text: string | null
  vendor_id: string | null
  vendor_name: string | null
  raw_vendor_text: string | null
  category: string | null
  description: string | null
  invoice_number: string | null
  work_order_id: string | null
  po_status: PoStatus
  payment_status: PaymentStatus
  payment_method: string | null
  processed: number
  amount_original_minor: number | null
  currency_original: Currency | null
  currency_source: Money['currencySource']
  amount_cad_minor: number | null
  fx_rate_micro: number | null
  fx_rate_date: string | null
  fx_provisional: number
  review_status: ReviewStatus
  document_id: string | null
  open_flags: number
}

export const PO_SELECT = `SELECT p.*, u.unit_number, u.kind AS unit_kind, v.canonical_name AS vendor_name,
       (SELECT COUNT(*) FROM data_flags f WHERE f.record_table = 'purchase_orders' AND f.record_id = p.id AND f.status = 'open' AND f.severity <> 'info') AS open_flags
  FROM purchase_orders p LEFT JOIN units u ON u.id = p.unit_id LEFT JOIN vendors v ON v.id = p.vendor_id`

const toPurchaseOrder = (p: PoRow, lines: PoLine[] = []): PurchaseOrder => ({
  id: p.id,
  ledger: p.ledger,
  poNumber: p.po_number,
  poDate: p.po_date,
  chargeTarget: p.charge_target,
  unit: p.unit_id && p.unit_number && p.unit_kind ? { id: p.unit_id, unitNumber: p.unit_number, kind: p.unit_kind } : null,
  rawUnitText: p.raw_unit_text,
  vendorId: p.vendor_id,
  vendorName: p.vendor_name,
  rawVendorText: p.raw_vendor_text,
  category: p.category,
  description: p.description,
  invoiceNumber: p.invoice_number,
  workOrderId: p.work_order_id,
  poStatus: p.po_status,
  paymentStatus: p.payment_status,
  paymentMethod: p.payment_method,
  processed: p.processed === 1,
  money: {
    amountOriginalMinor: p.amount_original_minor,
    currencyOriginal: p.currency_original,
    currencySource: p.currency_source,
    amountCadMinor: p.amount_cad_minor,
    fxRateMicro: p.fx_rate_micro,
    fxRateDate: p.fx_rate_date,
    fxProvisional: p.fx_provisional === 1,
  },
  reviewStatus: p.review_status,
  documentId: p.document_id,
  openFlags: p.open_flags,
  lines,
})

/** Rows → POs with their part lines (one query for all of them; json_each keeps it to one bound parameter). */
export async function withLines(db: D1Database, rows: PoRow[]): Promise<PurchaseOrder[]> {
  if (!rows.length) return []
  const { results } = await db
    .prepare(
      `SELECT purchase_order_id AS poId, id, part_number AS partNumber, description, quantity, unit_price_minor AS unitPriceMinor
         FROM purchase_order_lines WHERE purchase_order_id IN (SELECT value FROM json_each(?)) ORDER BY rowid`,
    )
    .bind(JSON.stringify(rows.map((r) => r.id)))
    .all<PoLine & { poId: string }>()
  const byPo = new Map<string, PoLine[]>()
  for (const { poId, ...l } of results) byPo.set(poId, [...(byPo.get(poId) ?? []), l])
  return rows.map((r) => toPurchaseOrder(r, byPo.get(r.id) ?? []))
}

async function loadPurchaseOrder(db: D1Database, id: string): Promise<PurchaseOrder | null> {
  const row = await db.prepare(`${PO_SELECT} WHERE p.id = ?`).bind(id).first<PoRow>()
  return row ? (await withLines(db, [row]))[0]! : null
}

/**
 * Approved filled rows in the date range (or with no date yet), plus everything not yet approved. Pre-issued blank
 * numbers show only when no unit or truck/trailer filter is on. Filled rows newest first, then the blanks in order.
 */
purchaseOrderRoutes.get('/purchase-orders', async (c) => {
  const q = c.req.query()
  // A work order's own POs (its cost is their total), whatever the date range.
  if (q.workOrder) {
    const { results } = await c.env.DB.prepare(`${PO_SELECT} WHERE p.work_order_id = ? ORDER BY p.po_date, p.po_number`).bind(q.workOrder).all<PoRow>()
    return c.json(await withLines(c.env.DB, results))
  }
  const kind = q.kind === 'truck' || q.kind === 'trailer' ? q.kind : 'all'
  const ledger: Ledger = q.ledger === 'extras' ? 'extras' : 'main'
  const unit = q.unit || null
  const { results } = await c.env.DB.prepare(
    `${PO_SELECT}
      WHERE p.ledger = ?1
        AND (CASE WHEN p.po_status = 'issued' THEN ?4 IS NULL AND ?5 = 'all'
                  ELSE (p.review_status <> 'approved' OR p.po_date IS NULL OR p.po_date BETWEEN ?2 AND ?3)
                       AND (?4 IS NULL OR p.unit_id = ?4)
                       AND (?5 = 'all' OR u.kind = ?5) END)
      ORDER BY p.po_status = 'issued', CASE WHEN p.po_status = 'issued' THEN CAST(p.po_number AS INTEGER) END,
               p.po_date DESC, CAST(p.po_number AS INTEGER) DESC
      LIMIT 5000`,
  )
    .bind(ledger, q.from ?? '0000-01-01', q.to ?? '9999-12-31', unit, kind)
    .all<PoRow>()
  return c.json(await withLines(c.env.DB, results))
})

const editSchema = z.object({ field: z.string(), value: z.string().nullable() })

/** Which open flags an edit to this field settles. */
const FLAG_RULES_BY_FIELD: Record<string, string[]> = {
  unit: ['unit_unresolved', 'unit_unclear', 'unit_multiple', 'unit_missing'],
  vendor: ['unknown_vendor'],
  poDate: ['date_missing', 'date_unparsed', 'date_year_guessed', 'date_out_of_sequence', 'date_ambiguous', 'fx_missing'],
  amount: ['amount_missing', 'amount_multiple', 'amount_unparsed', 'amount_note', 'fx_missing'],
  currency: ['currency_assumed', 'fx_missing'],
  paymentStatus: ['payment_status_conflict'],
}

/** Non-unit charge targets as they are typed in the Unit cell. */
const TARGETS: Record<string, ChargeTarget> = { shop: 'shop', 'shop supply': 'shop', yard: 'shop', stock: 'stock', part: 'stock', parts: 'stock', reefer: 'other', other: 'other' }

const shown = (p: PurchaseOrder, field: string): string => {
  switch (field) {
    case 'unit':
      return p.unit?.unitNumber ?? p.rawUnitText ?? ''
    case 'vendor':
      return p.vendorName ?? p.rawVendorText ?? ''
    case 'amount':
      return p.money.amountOriginalMinor == null ? '' : (p.money.amountOriginalMinor / 100).toFixed(2)
    case 'currency':
      return p.money.currencyOriginal ?? ''
    case 'processed':
      return p.processed ? 'yes' : 'no'
    default:
      return String((p as unknown as Record<string, unknown>)[field] ?? '')
  }
}

purchaseOrderRoutes.patch('/purchase-orders/:id', async (c) => {
  const db = c.env.DB
  const id = c.req.param('id')
  const body = editSchema.safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'Send { field, value }.' }, 400)
  const p = await loadPurchaseOrder(db, id)
  if (!p) return c.json({ error: 'Purchase order not found' }, 404)
  if (p.reviewStatus === 'approved') return c.json({ error: 'Approved purchase orders are locked. Move it back to review to change it.' }, 409)

  const { field } = body.data
  const v = (body.data.value ?? '').trim()
  const old = shown(p, field)
  const stmts: D1PreparedStatement[] = []
  const set = (sql: string, ...args: unknown[]) => stmts.push(db.prepare(`UPDATE purchase_orders SET ${sql}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`).bind(...args, id))
  const invalid = (msg: string) => c.json({ error: msg }, 422)
  let remoney: { amount: number | null; currency: Currency | null; source: Money['currencySource']; date: string | null } | null = null

  switch (field) {
    case 'poNumber': {
      if (v) {
        const clash = await db.prepare(`SELECT 1 FROM purchase_orders WHERE ledger = ? AND po_number = ? AND id <> ?`).bind(p.ledger, v, id).first()
        if (clash) return invalid(`PO ${v} already exists in the ${p.ledger} ledger.`)
      }
      set('po_number = ?', v || null)
      break
    }
    case 'description':
    case 'invoiceNumber':
    case 'category':
    case 'paymentMethod': {
      const col = { description: 'description', invoiceNumber: 'invoice_number', category: 'category', paymentMethod: 'payment_method' }[field]
      set(`${col} = ?`, v ? (field === 'paymentMethod' || field === 'category' ? v.toLowerCase() : v) : null)
      break
    }
    case 'poDate': {
      const d = v ? parseIsoDate(v) : null
      if (v && !d) return invalid('Use a date like 2025-10-16.')
      set('po_date = ?', d)
      remoney = { amount: p.money.amountOriginalMinor, currency: p.money.currencyOriginal, source: p.money.currencySource, date: d }
      break
    }
    case 'paymentStatus':
      if (!['unknown', 'due', 'paid'].includes(v)) return invalid('Payment status is unknown, due or paid.')
      set('payment_status = ?, processed = ?', v, v === 'paid' ? 1 : 0)
      break
    case 'processed':
      if (!['yes', 'no', 'true', 'false'].includes(v)) return invalid('Processed is yes or no.')
      set('processed = ?', v === 'yes' || v === 'true' ? 1 : 0)
      break
    case 'unit': {
      const target = TARGETS[v.toLowerCase()]
      if (!v || target) {
        set('unit_id = NULL, charge_target = ?, raw_unit_text = ?', target ?? 'other', v || null)
        break
      }
      const { ids, unresolved } = await resolveUnits(db, v)
      if (unresolved.length) return invalid(`Unit not found: ${unresolved.join(', ')}.`)
      if (ids.length !== 1) return invalid('A purchase order is charged to one unit. Split it into one PO per unit.')
      set('unit_id = ?, charge_target = ?, raw_unit_text = ?', ids[0], 'unit', v)
      break
    }
    case 'vendor': {
      const key = v.toLowerCase().replace(/\s+/g, ' ')
      const vendor = v
        ? await db.prepare(`SELECT id FROM vendors WHERE lower(canonical_name) = ?1 UNION SELECT vendor_id FROM vendor_aliases WHERE alias = ?1 LIMIT 1`).bind(key).first<{ id: string }>()
        : null
      set('raw_vendor_text = ?, vendor_id = ?', v || null, vendor?.id ?? null)
      break
    }
    case 'amount': {
      const amount = v ? parseAmountMinor(v.replace(/^-/, '')) : null
      if (v && amount == null) return invalid('Amount must be a number like 512.40. A cell with two amounts needs the total typed in.')
      const signed = amount != null && v.startsWith('-') ? -amount : amount
      remoney = { amount: signed, currency: p.money.currencyOriginal ?? (signed == null ? null : 'CAD'), source: p.money.currencySource ?? 'assumed', date: p.poDate }
      break
    }
    case 'currency': {
      if (v && v !== 'CAD' && v !== 'USD') return invalid('Currency must be CAD or USD.')
      remoney = { amount: p.money.amountOriginalMinor, currency: (v || null) as Currency | null, source: v ? 'explicit' : 'assumed', date: p.poDate }
      break
    }
    default:
      return invalid(`Field ${field} is not editable`)
  }

  // Writing anything into a pre-issued blank number makes it a real PO.
  if (p.poStatus === 'issued' && field !== 'poNumber' && v) set(`po_status = 'filled', review_status = 'needs_review'`)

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
  if (settles.length)
    stmts.push(
      db
        .prepare(`UPDATE data_flags SET status = 'resolved', resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE record_table = 'purchase_orders' AND record_id = ? AND status = 'open' AND rule IN (SELECT value FROM json_each(?))`)
        .bind(id, JSON.stringify(settles)),
    )
  if (old !== v)
    stmts.push(
      db
        .prepare(`INSERT INTO field_corrections (id, document_id, record_table, record_id, field, old_value, new_value, corrected_by) VALUES (?, ?, 'purchase_orders', ?, ?, ?, ?, ?)`)
        .bind(uuidv7(), p.documentId, id, field, old || null, v || null, c.get('user').email),
    )
  stmts.push(changeStmt(db, 'purchase_orders', id), changeStmt(db, 'flags', id))
  await db.batch(stmts)
  // A USD amount with no synced rate still has no CAD figure: keep that flag open.
  const after = (await loadPurchaseOrder(db, id))!
  if (after.money.currencyOriginal === 'USD' && after.money.amountCadMinor == null && settles.includes('fx_missing')) {
    await db
      .prepare(`INSERT INTO data_flags (id, record_table, record_id, rule, severity, detail) VALUES (?, 'purchase_orders', ?, 'fx_missing', 'warning', ?)`)
      .bind(uuidv7(), id, 'No USD/CAD rate for this date yet; the CAD amount is empty.')
      .run()
    return c.json((await loadPurchaseOrder(db, id))!)
  }
  return c.json(after)
})

const statusSchema = z.object({ ids: z.array(z.string()).min(1).max(100), status: z.enum(['draft', 'needs_review', 'approved']) })

/** Approve (or send back) purchase orders. Approval needs no open error flags; a pre-issued blank cannot be approved. */
purchaseOrderRoutes.post('/purchase-orders/review-status', async (c) => {
  const db = c.env.DB
  const body = statusSchema.safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'Send { ids, status }.' }, 400)
  const { ids, status } = body.data
  const user = c.get('user').email
  const { results } = await db
    .prepare(
      `SELECT p.id, p.document_id AS documentId, p.po_status AS poStatus, COALESCE('PO ' || p.po_number, 'Purchase order') AS label,
              (SELECT COUNT(*) FROM data_flags f WHERE f.record_table = 'purchase_orders' AND f.record_id = p.id AND f.status = 'open' AND f.severity = 'error') AS errors
         FROM purchase_orders p WHERE p.id IN (SELECT value FROM json_each(?))`,
    )
    .bind(JSON.stringify(ids))
    .all<{ id: string; documentId: string | null; poStatus: PoStatus; label: string; errors: number }>()
  if (status === 'approved') {
    for (const r of results) {
      if (r.poStatus === 'issued') return c.json({ error: `${r.label} is a blank pre-issued number. Fill it in first.` }, 422)
      if (r.errors) return c.json({ error: `${r.label} has ${r.errors} open error flag(s). Fix or dismiss them first.` }, 422)
    }
  }
  const stmts = results.flatMap((r) => [
    db
      .prepare(`UPDATE purchase_orders SET review_status = ?, approved_by = ?, approved_at = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`)
      .bind(status, status === 'approved' ? user : null, status === 'approved' ? new Date().toISOString() : null, r.id),
    ...(r.documentId ? [db.prepare(`UPDATE documents SET status = ? WHERE id = ?`).bind(status === 'approved' ? 'approved' : 'needs_review', r.documentId)] : []),
    db
      .prepare(`INSERT INTO field_corrections (id, document_id, record_table, record_id, field, old_value, new_value, corrected_by) VALUES (?, ?, 'purchase_orders', ?, 'review_status', NULL, ?, ?)`)
      .bind(uuidv7(), r.documentId, r.id, status, user),
    changeStmt(db, 'purchase_orders', r.id),
  ])
  if (stmts.length) await db.batch([...stmts, changeStmt(db, 'flags')])
  return c.json({ changed: results.length })
})

const lineSchema = z.object({
  partNumber: z.string().trim().max(80).nullable(),
  description: z.string().trim().max(300).nullable(),
  quantity: z.number().positive().max(100_000),
})
const createSchema = z.object({
  groups: z.array(z.object({ vendor: z.string().trim().max(120), lines: z.array(lineSchema).min(1).max(50) })).min(1).max(20),
})

const vendorIdFor = async (db: D1Database, text: string) =>
  text
    ? ((await db.prepare(`SELECT id FROM vendors WHERE lower(canonical_name) = ?1 UNION SELECT vendor_id FROM vendor_aliases WHERE alias = ?1 LIMIT 1`).bind(text.toLowerCase().replace(/\s+/g, ' ')).first<{ id: string }>())?.id ?? null)
    : null

/**
 * "Create PO" on a work order: one PO per supplier with its part lines, charged to the work order's unit and linked to
 * it (decided 2026-10-16). Each takes the next pre-issued blank number after the last one used in the main PO book (the
 * next empty row of their Excel); a new number is issued only when none are left. Supplier price, invoice and amount come later, with the bill.
 */
purchaseOrderRoutes.post('/work-orders/:id/purchase-orders', async (c) => {
  const db = c.env.DB
  const woId = c.req.param('id')
  const body = createSchema.safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'Add at least one part, with a quantity above 0.' }, 422)
  const wo = await db.prepare(`SELECT id, opened_on AS openedOn, document_id AS documentId FROM work_orders WHERE id = ?`).bind(woId).first<{ id: string; openedOn: string | null; documentId: string | null }>()
  if (!wo) return c.json({ error: 'Work order not found' }, 404)
  const { results: units } = await db
    .prepare(`SELECT u.id, u.unit_number AS unitNumber FROM work_order_units wu JOIN units u ON u.id = wu.unit_id WHERE wu.work_order_id = ? ORDER BY u.unit_number`)
    .bind(woId)
    .all<{ id: string; unitNumber: string }>()
  const groups = body.data.groups.map((g) => ({ ...g, lines: g.lines.filter((l) => l.partNumber || l.description) })).filter((g) => g.lines.length)
  if (!groups.length) return c.json({ error: 'Add at least one part.' }, 422)

  // The next empty rows of the book: blanks after the last number actually used. Older unused blanks (some handed to a
  // shop in advance, with its name written) are never reused for a new PO.
  const { results: blanks } = await db
    .prepare(
      `SELECT id, po_number AS poNumber FROM purchase_orders
        WHERE ledger = 'main' AND po_status = 'issued' AND raw_vendor_text IS NULL AND po_number GLOB '[0-9]*'
          AND CAST(po_number AS INTEGER) > COALESCE((SELECT MAX(CAST(po_number AS INTEGER)) FROM purchase_orders WHERE ledger = 'main' AND po_status <> 'issued'), 0)
        ORDER BY CAST(po_number AS INTEGER) LIMIT ?`,
    )
    .bind(groups.length)
    .all<{ id: string; poNumber: string }>()
  const top = await db.prepare(`SELECT MAX(CAST(po_number AS INTEGER)) AS n FROM purchase_orders WHERE ledger = 'main'`).first<{ n: number | null }>()
  let next = (top?.n ?? 0) + 1

  const user = c.get('user').email
  const today = localDay(Date.now())
  const unitId = units.length === 1 ? units[0]!.id : null
  const rawUnit = units.map((u) => u.unitNumber).join(', ') || null
  const label = ['work order', rawUnit, wo.openedOn].filter(Boolean).join(' ')
  const stmts: D1PreparedStatement[] = []
  const created: { id: string; claim: number | null }[] = []
  for (const [i, g] of groups.entries()) {
    const blank = blanks[i]
    const id = blank?.id ?? uuidv7()
    const vendorId = await vendorIdFor(db, g.vendor)
    const description = `Parts for ${label}: ${g.lines.map((l) => [l.quantity !== 1 ? `${l.quantity} ×` : '', l.partNumber, l.description].filter(Boolean).join(' ')).join(', ')}`.slice(0, 1000)
    const fields = [today, 'unit', unitId, rawUnit, vendorId, g.vendor || null, 'parts', description, woId] as const
    const claim = blank ? stmts.length : null
    if (blank)
      // The id and po_status check keep a blank another request just took from being written twice.
      stmts.push(
        db
          .prepare(
            `UPDATE purchase_orders SET po_date = ?, charge_target = ?, unit_id = ?, raw_unit_text = ?, vendor_id = ?, raw_vendor_text = ?, category = ?,
               description = ?, work_order_id = ?, po_status = 'filled', payment_status = 'due', review_status = 'draft',
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
             WHERE id = ? AND po_status = 'issued'`,
          )
          .bind(...fields, id),
      )
    else
      stmts.push(
        db
          .prepare(
            `INSERT INTO purchase_orders (po_date, charge_target, unit_id, raw_unit_text, vendor_id, raw_vendor_text, category, description, work_order_id,
               id, ledger, po_number, po_status, payment_status, review_status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'main', ?, 'filled', 'due', 'draft')`,
          )
          .bind(...fields, id, String(next++)),
      )
    for (const l of g.lines)
      stmts.push(
        db
          .prepare(`INSERT INTO purchase_order_lines (id, purchase_order_id, part_number, description, quantity) SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM purchase_orders WHERE id = ? AND work_order_id = ?)`)
          .bind(uuidv7(), id, l.partNumber, l.description, l.quantity, id, woId),
      )
    // Only onto a PO this request actually wrote (see the blank-number check below).
    const mine = `WHERE EXISTS (SELECT 1 FROM purchase_orders WHERE id = ? AND work_order_id = ?)`
    const flag = (rule: string, severity: 'info' | 'warning', detail: string) =>
      db.prepare(`INSERT INTO data_flags (id, record_table, record_id, rule, severity, detail) SELECT ?, 'purchase_orders', ?, ?, ?, ? ${mine}`).bind(uuidv7(), id, rule, severity, detail, id, woId)
    if (!g.vendor) stmts.push(flag('unknown_vendor', 'warning', 'No supplier picked yet. Add it when the parts are bought.'))
    else if (!vendorId) stmts.push(flag('unknown_vendor', 'info', `"${g.vendor}" does not match a known vendor.`))
    if (units.length > 1) stmts.push(flag('unit_multiple', 'warning', `The work order is for ${rawUnit}. Pick the unit these parts are for.`))
    if (!units.length) stmts.push(flag('unit_missing', 'warning', 'The work order has no unit yet. Pick the unit these parts are for.'))
    stmts.push(
      db
        .prepare(`INSERT INTO field_corrections (id, document_id, record_table, record_id, field, old_value, new_value, corrected_by) SELECT ?, NULL, 'purchase_orders', ?, 'workOrderId', NULL, ?, ? ${mine}`)
        .bind(uuidv7(), id, woId, user, id, woId),
      changeStmt(db, 'purchase_orders', id),
    )
    created.push({ id, claim })
  }
  stmts.push(changeStmt(db, 'work_orders', woId), changeStmt(db, 'flags'))
  const results = await db.batch(stmts)
  // A blank taken by someone else in the meantime: its UPDATE changed nothing (and its lines were not attached). Say so.
  const lost = created.filter((x) => x.claim != null && results[x.claim]?.meta.changes === 0)
  if (lost.length) return c.json({ error: `${lost.length} PO number(s) were just used by someone else, so ${lost.length === 1 ? 'that PO was' : 'those POs were'} not created. Check the work order and try again.` }, 409)
  const { results: rows } = await db.prepare(`${PO_SELECT} WHERE p.id IN (SELECT value FROM json_each(?)) ORDER BY CAST(p.po_number AS INTEGER)`).bind(JSON.stringify(created.map((x) => x.id))).all<PoRow>()
  return c.json(await withLines(db, rows))
})

const linesSchema = z.object({
  lines: z.array(lineSchema.extend({ unitPriceMinor: z.number().int().min(0).max(100_000_000).nullable() })).max(100),
})

/** Replace a PO's part lines (part number, qty, price per unit). The PO amount stays the invoice total, typed separately. */
purchaseOrderRoutes.put('/purchase-orders/:id/lines', async (c) => {
  const db = c.env.DB
  const id = c.req.param('id')
  const body = linesSchema.safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'Each line needs a quantity above 0; prices are in cents.' }, 422)
  const po = await loadPurchaseOrder(db, id)
  if (!po) return c.json({ error: 'Purchase order not found' }, 404)
  if (po.reviewStatus === 'approved') return c.json({ error: 'Approved purchase orders are locked. Move it back to review to change it.' }, 409)
  const lines = body.data.lines.filter((l) => l.partNumber || l.description)
  const strip = (ls: { partNumber: string | null; description: string | null; quantity: number; unitPriceMinor: number | null }[]) =>
    JSON.stringify(ls.map(({ partNumber, description, quantity, unitPriceMinor }) => ({ partNumber, description, quantity, unitPriceMinor })))
  const old = strip(po.lines)
  const next = strip(lines)
  if (old === next) return c.json(po)
  await db.batch([
    db.prepare(`DELETE FROM purchase_order_lines WHERE purchase_order_id = ?`).bind(id),
    ...lines.map((l) =>
      db.prepare(`INSERT INTO purchase_order_lines (id, purchase_order_id, part_number, description, quantity, unit_price_minor) VALUES (?, ?, ?, ?, ?, ?)`).bind(uuidv7(), id, l.partNumber, l.description, l.quantity, l.unitPriceMinor),
    ),
    db
      .prepare(`INSERT INTO field_corrections (id, document_id, record_table, record_id, field, old_value, new_value, corrected_by) VALUES (?, ?, 'purchase_orders', ?, 'lines', ?, ?, ?)`)
      .bind(uuidv7(), po.documentId, id, old, next, c.get('user').email),
    db.prepare(`UPDATE purchase_orders SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`).bind(id),
    changeStmt(db, 'purchase_orders', id),
  ])
  return c.json((await loadPurchaseOrder(db, id))!)
})

const DAY_MS = 86_400_000
const dayGap = (a: string, b: string) => Math.round(Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY_MS)
const partKey = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '')

/**
 * POs that may belong to a work order: not linked yet, for one of its units, dated within two weeks of it. Ranked by
 * date, same shop and part numbers written on the work order. Nothing is linked here; a person picks.
 */
purchaseOrderRoutes.get('/work-orders/:id/po-suggestions', async (c) => {
  const db = c.env.DB
  const id = c.req.param('id')
  const wo = await db
    .prepare(`SELECT opened_on AS openedOn, performed_by_vendor_id AS vendorId, parts_used_text AS partsUsed, repairs_text AS repairs FROM work_orders WHERE id = ?`)
    .bind(id)
    .first<{ openedOn: string | null; vendorId: string | null; partsUsed: string | null; repairs: string | null }>()
  if (!wo) return c.json({ error: 'Work order not found' }, 404)
  const { results } = await db
    .prepare(
      `${PO_SELECT}
        WHERE p.work_order_id IS NULL AND p.po_status = 'filled'
          AND p.unit_id IN (SELECT unit_id FROM work_order_units WHERE work_order_id = ?1)
          AND (?2 IS NULL OR p.po_date BETWEEN date(?2, '-14 days') AND date(?2, '+14 days'))
        ORDER BY p.po_date DESC LIMIT 40`,
    )
    .bind(id, wo.openedOn)
    .all<PoRow>()
  const pos = await withLines(db, results)
  // Part numbers written on the work order (5+ characters, so "x2" or "LF" never match by accident).
  const parts = `${wo.partsUsed ?? ''} ${wo.repairs ?? ''}`.split(/[\s,;]+/).map(partKey).filter((p) => p.length >= 5 && /\d/.test(p))
  const ranked: (PoSuggestion & { score: number })[] = pos.map((po) => {
    const reasons: string[] = []
    let score = 0
    if (wo.openedOn && po.poDate) {
      const gap = dayGap(wo.openedOn, po.poDate)
      score += gap === 0 ? 3 : gap <= 3 ? 2 : 1
      reasons.push(gap === 0 ? 'same day' : `${gap} day${gap > 1 ? 's' : ''} apart`)
    }
    if (wo.vendorId && po.vendorId === wo.vendorId) {
      score += 3
      reasons.push('same shop')
    }
    const poText = partKey(`${po.description ?? ''} ${po.lines.map((l) => l.partNumber ?? '').join(' ')}`)
    const hit = parts.find((p) => poText.includes(p))
    if (hit) {
      score += 3
      reasons.push(`part ${hit}`)
    }
    return { po, reasons, score }
  })
  ranked.sort((a, b) => b.score - a.score || (b.po.poDate ?? '').localeCompare(a.po.poDate ?? ''))
  return c.json(ranked.slice(0, 6).map(({ po, reasons }) => ({ po, reasons })))
})

/** Link a PO to a work order, or unlink it (null). Only the link changes, so approved POs can be linked too; it's logged. */
purchaseOrderRoutes.post('/purchase-orders/:id/work-order', async (c) => {
  const db = c.env.DB
  const id = c.req.param('id')
  const body = z.object({ workOrderId: z.string().min(1).nullable() }).safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'Send { workOrderId } (null to unlink).' }, 400)
  const po = await db.prepare(`SELECT work_order_id AS woId, document_id AS documentId FROM purchase_orders WHERE id = ?`).bind(id).first<{ woId: string | null; documentId: string | null }>()
  if (!po) return c.json({ error: 'Purchase order not found' }, 404)
  const target = body.data.workOrderId
  if (target) {
    const wo = await db.prepare(`SELECT rejected_at AS rejectedAt FROM work_orders WHERE id = ?`).bind(target).first<{ rejectedAt: string | null }>()
    if (!wo) return c.json({ error: 'Work order not found' }, 404)
    if (wo.rejectedAt) return c.json({ error: 'That work order was rejected.' }, 409)
    if (po.woId && po.woId !== target) return c.json({ error: 'This PO is already linked to another work order. Unlink it there first.' }, 409)
  }
  if (po.woId === target) return c.json((await loadPurchaseOrder(db, id))!)
  await db.batch([
    db.prepare(`UPDATE purchase_orders SET work_order_id = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`).bind(target, id),
    db
      .prepare(`INSERT INTO field_corrections (id, document_id, record_table, record_id, field, old_value, new_value, corrected_by) VALUES (?, ?, 'purchase_orders', ?, 'workOrderId', ?, ?, ?)`)
      .bind(uuidv7(), po.documentId, id, po.woId, target, c.get('user').email),
    changeStmt(db, 'purchase_orders', id),
    changeStmt(db, 'work_orders', target ?? po.woId),
  ])
  return c.json((await loadPurchaseOrder(db, id))!)
})
