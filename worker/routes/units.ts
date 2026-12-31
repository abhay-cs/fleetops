// Real unit list + profile from D1. Work orders / POs join in once their routes and the Excel import land.
import { Hono } from 'hono'
import { z } from 'zod'
import type { DataFlag, Unit, UnitProfile } from '../../shared/types'
import { cleanNewUnit, cleanUnitField, isUnitField, UNIT_COLUMN, UNIT_FIELDS } from '../../shared/unitEdit'
import type { AppEnv } from '../auth/access'
import { changeStmt } from '../lib/changes'
import { uuidv7 } from '../lib/ids'
import { addDays, localDay } from '../lib/time'
import { PO_SELECT, type PoRow, withLines } from './purchaseOrders'
import { toWorkOrders, WO_SELECT, type WoRow } from './workOrders'

export const unitRoutes = new Hono<AppEnv>()

interface UnitRow {
  id: string
  unitNumber: string
  kind: 'truck' | 'trailer'
  unitType: string | null
  plate: string | null
  province: string | null
  vin: string | null
  modelYear: number | null
  make: string | null
  ownership: Unit['ownership']
  status: Unit['status']
  odometerM: number | null
  openFlags: number
  tankLitres: number | null
  activeTo: string | null
}

const UNIT_SQL = `SELECT u.id, u.unit_number AS unitNumber, u.kind, u.unit_type AS unitType, u.plate, u.province, u.vin,
       u.model_year AS modelYear, u.make, u.ownership, u.status, l.odometer_m AS odometerM, u.fuel_tank_litres AS tankLitres, u.active_to AS activeTo,
       (SELECT COUNT(*) FROM data_flags f WHERE f.record_table = 'units' AND f.record_id = u.id AND f.status = 'open') AS openFlags
  FROM units u LEFT JOIN unit_live l ON l.unit_id = u.id`

function toUnit(r: UnitRow): Unit {
  const { odometerM, ...rest } = r
  // No source column yet: every stored tank size is a looked-up estimate until calibration exists.
  return { ...rest, safetyDue: null, latestOdometerKm: odometerM != null ? Math.round(odometerM / 1000) : null, spendCadMinor: 0, retiredNote: null, tankSource: rest.tankLitres != null ? 'estimated' : null }
}

unitRoutes.get('/units', async (c) => {
  const kind = c.req.query('kind')
  const { results } = await c.env.DB.prepare(`${UNIT_SQL} ${kind === 'truck' || kind === 'trailer' ? 'WHERE u.kind = ?' : ''} ORDER BY u.status = 'active' DESC, u.unit_number`)
    .bind(...(kind === 'truck' || kind === 'trailer' ? [kind] : []))
    .all<UnitRow>()
  return c.json(results.map(toUnit))
})

unitRoutes.get('/units/:id', async (c) => {
  const id = c.req.param('id')
  const db = c.env.DB
  const row = await db.prepare(`${UNIT_SQL} WHERE u.id = ?`).bind(id).first<UnitRow>()
  if (!row) return c.json({ error: 'not_found' }, 404)
  const [meters, flags] = await Promise.all([
    db
      .prepare(`SELECT id, read_at AS readAt, value, unit, meter_type AS meterType, source FROM meter_readings WHERE unit_id = ? ORDER BY read_at DESC LIMIT 400`)
      .bind(id)
      .all<UnitProfile['meterReadings'][number]>(),
    db
      .prepare(
        `SELECT id, record_table AS recordTable, record_id AS recordId, rule, severity, status, detail, created_at AS createdAt, evidence
           FROM data_flags WHERE record_table = 'units' AND record_id = ? ORDER BY created_at DESC`,
      )
      .bind(id)
      .all<Omit<DataFlag, 'recordLabel' | 'field' | 'evidence'> & { evidence: string | null }>(),
  ])
  const to = c.req.query('to') ?? new Date().toISOString().slice(0, 10)
  const from = c.req.query('from') ?? '0000-01-01'
  const months = Array.from({ length: 12 }, (_, i) => {
    const d = new Date(Date.parse(`${to.slice(0, 7)}-15T12:00:00Z`))
    d.setUTCMonth(d.getUTCMonth() - (11 - i))
    return { month: d.toISOString().slice(0, 7), values: { parts: 0, tires: 0, repair: 0 } as Record<string, number> }
  })
  // The unit's work orders (not rejected) and POs (pre-issued blanks aside). Spend is approved POs only: a work order's
  // cost is its linked POs, so counting work orders too would count it twice.
  const [{ results: woRows }, { results: poRows }] = await Promise.all([
    db
      .prepare(`${WO_SELECT} WHERE w.rejected_at IS NULL AND EXISTS (SELECT 1 FROM work_order_units x WHERE x.work_order_id = w.id AND x.unit_id = ?) ORDER BY w.opened_on DESC LIMIT 500`)
      .bind(id)
      .all<WoRow>(),
    db.prepare(`${PO_SELECT} WHERE p.unit_id = ? AND p.po_status <> 'issued' ORDER BY p.po_date DESC LIMIT 1000`).bind(id).all<PoRow>(),
  ])
  const purchaseOrders = await withLines(db, poRows)
  const spent = purchaseOrders.filter((p) => p.reviewStatus === 'approved' && p.poDate && p.money.amountCadMinor != null)
  const bucket = (cat: string | null) => (cat === 'parts' || cat === 'tires' ? cat : 'repair')
  for (const p of spent) {
    const m = months.find((x) => x.month === p.poDate!.slice(0, 7))
    if (m) m.values[bucket(p.category)] = (m.values[bucket(p.category)] ?? 0) + p.money.amountCadMinor!
  }
  const inRange = spent.filter((p) => p.poDate! >= from && p.poDate! <= to)
  const byCat = new Map<string, number>()
  for (const p of inRange) byCat.set(p.category ?? 'other', (byCat.get(p.category ?? 'other') ?? 0) + p.money.amountCadMinor!)
  const profile: UnitProfile = {
    unit: { ...toUnit(row), spendCadMinor: inRange.reduce((a, p) => a + p.money.amountCadMinor!, 0) },
    spendByMonth: months,
    spendByCategory: [...byCat.entries()].map(([key, v]) => ({ key, label: key === 'other' ? 'Not categorised' : key[0]!.toUpperCase() + key.slice(1), spendCadMinor: v })).sort((a, b) => b.spendCadMinor - a.spendCadMinor),
    workOrders: await toWorkOrders(db, woRows),
    purchaseOrders,
    meterReadings: meters.results,
    flags: flags.results.map((f) => {
      const ev = f.evidence ? (JSON.parse(f.evidence) as Record<string, unknown>) : null
      return { ...f, recordLabel: `Unit ${row.unitNumber}`, field: (ev?.field as string) ?? null, evidence: ev }
    }),
  }
  return c.json(profile)
})

const correction = (db: D1Database, unitId: string, field: string, oldValue: string | null, newValue: string | null, user: string) =>
  db
    .prepare(`INSERT INTO field_corrections (id, document_id, record_table, record_id, field, old_value, new_value, corrected_by) VALUES (?, NULL, 'units', ?, ?, ?, ?, ?)`)
    .bind(uuidv7(), unitId, field, oldValue, newValue, user)

const StatusBody = z.object({
  status: z.enum(['active', 'inactive', 'sold']),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  note: z.string().max(500).nullish(),
})

/** Retire (sold / out of service) or reactivate. active_to frees the number for reuse (partial unique index). */
unitRoutes.post('/units/:id/status', async (c) => {
  const id = c.req.param('id')
  const parsed = StatusBody.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'Status must be active, inactive or sold, with an optional YYYY-MM-DD date.' }, 422)
  const db = c.env.DB
  const unit = await db.prepare(`SELECT unit_number AS unitNumber, status, active_to AS activeTo FROM units WHERE id = ?`).bind(id).first<{ unitNumber: string; status: string; activeTo: string | null }>()
  if (!unit) return c.json({ error: 'not_found' }, 404)
  const { status, date } = parsed.data
  if (status === 'active') {
    const clash = await db.prepare(`SELECT 1 FROM units WHERE unit_number = ? AND active_to IS NULL AND id <> ?`).bind(unit.unitNumber, id).first()
    if (clash) return c.json({ error: `Number ${unit.unitNumber} is in use by another active unit. Retire that one first, or give this unit a new number.` }, 422)
  }
  const activeTo = status === 'active' ? null : date ?? new Date().toISOString().slice(0, 10)
  const before = `${unit.status}${unit.activeTo ? ` since ${unit.activeTo}` : ''}`
  const after = `${status}${activeTo ? ` since ${activeTo}` : ''}`
  await db.batch([
    db.prepare(`UPDATE units SET status = ?, active_to = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`).bind(status, activeTo, id),
    correction(db, id, 'status', before, after, c.get('user').email),
    changeStmt(db, 'units', id),
  ])
  return c.json({ ok: true })
})

const numberTaken = (db: D1Database, number: string, exceptId: string | null) =>
  db.prepare(`SELECT 1 AS hit FROM units WHERE unit_number = ? AND active_to IS NULL AND (? IS NULL OR id <> ?) LIMIT 1`).bind(number, exceptId, exceptId).first<{ hit: number }>()

/** Add a unit by hand (a new truck or trailer joining the fleet). */
unitRoutes.post('/units', async (c) => {
  const body = (await c.req.json().catch(() => null)) as Parameters<typeof cleanNewUnit>[0] | null
  if (!body) return c.json({ error: 'Send the unit number and whether it is a truck or a trailer.' }, 422)
  const cleaned = cleanNewUnit(body)
  if (!cleaned.ok) return c.json({ error: cleaned.error }, 422)
  const u = cleaned.unit
  const db = c.env.DB
  if (await numberTaken(db, String(u.unitNumber), null)) return c.json({ error: `Unit ${u.unitNumber} is already on the list. Retire that one first to reuse the number.` }, 409)
  const id = uuidv7()
  await db.batch([
    db
      .prepare(
        `INSERT INTO units (id, kind, ${UNIT_FIELDS.map((f) => UNIT_COLUMN[f]).join(', ')}, status, source, updated_at)
         VALUES (?, ?, ${UNIT_FIELDS.map(() => '?').join(', ')}, 'active', 'manual', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
      )
      .bind(id, u.kind, ...UNIT_FIELDS.map((f) => u[f])),
    correction(db, id, 'created', null, String(u.unitNumber), c.get('user').email),
    changeStmt(db, 'units', id),
  ])
  const row = await db.prepare(`${UNIT_SQL} WHERE u.id = ?`).bind(id).first<UnitRow>()
  return c.json(toUnit(row!), 201)
})

/** Single-value unit edits from the grid: the unit list's fields, and the fuel tank size (an estimate until calibration exists). */
unitRoutes.patch('/units/:id', async (c) => {
  const id = c.req.param('id')
  const body = (await c.req.json().catch(() => null)) as { field?: string; value?: string | null } | null
  const field = body?.field ?? ''
  const db = c.env.DB
  if (field === 'tankLitres') {
    const raw = (body!.value ?? '').replace(/[,\s]/g, '')
    const litres = raw === '' ? null : Number(raw)
    if (litres != null && (!Number.isFinite(litres) || litres < 50 || litres > 2000)) return c.json({ error: 'Tank size should be between 50 and 2,000 litres.' }, 422)
    const unit = await db.prepare(`SELECT fuel_tank_litres AS tank FROM units WHERE id = ?`).bind(id).first<{ tank: number | null }>()
    if (!unit) return c.json({ error: 'not_found' }, 404)
    const value = litres == null ? null : Math.round(litres)
    await db.batch([
      db.prepare(`UPDATE units SET fuel_tank_litres = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`).bind(value, id),
      correction(db, id, 'tankLitres', unit.tank == null ? null : String(unit.tank), value == null ? null : String(value), c.get('user').email),
      changeStmt(db, 'units', id),
    ])
    return c.json({ ok: true })
  }
  if (!isUnitField(field)) return c.json({ error: `Field "${field}" can't be edited here.` }, 422)
  const cleaned = cleanUnitField(field, body!.value)
  if (!cleaned.ok) return c.json({ error: cleaned.error }, 422)
  const col = UNIT_COLUMN[field]
  const unit = await db.prepare(`SELECT ${col} AS v, active_to AS activeTo FROM units WHERE id = ?`).bind(id).first<{ v: string | number | null; activeTo: string | null }>()
  if (!unit) return c.json({ error: 'not_found' }, 404)
  const value = cleaned.value
  if (String(unit.v ?? '') === String(value ?? '')) return c.json({ ok: true })
  if (field === 'unitNumber' && unit.activeTo == null && (await numberTaken(db, String(value), id))) return c.json({ error: `Unit ${value} is already on the list.` }, 409)
  await db.batch([
    db.prepare(`UPDATE units SET ${col} = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`).bind(value, id),
    correction(db, id, field, unit.v == null ? null : String(unit.v), value == null ? null : String(value), c.get('user').email),
    changeStmt(db, 'units', id),
  ])
  return c.json({ ok: true })
})

/**
 * Delete a unit that was added by mistake. Only while nothing points at it (work orders, POs, trips, fuel, Samsara...):
 * the foreign keys refuse otherwise, and the answer is to retire it instead so its history stays.
 */
unitRoutes.delete('/units/:id', async (c) => {
  const id = c.req.param('id')
  const db = c.env.DB
  const unit = await db.prepare(`SELECT unit_number AS unitNumber FROM units WHERE id = ?`).bind(id).first<{ unitNumber: string }>()
  if (!unit) return c.json({ error: 'not_found' }, 404)
  try {
    await db.batch([
      db.prepare(`DELETE FROM unit_aliases WHERE unit_id = ?`).bind(id),
      db.prepare(`DELETE FROM data_flags WHERE record_table = 'units' AND record_id = ?`).bind(id),
      db.prepare(`DELETE FROM units WHERE id = ?`).bind(id),
      correction(db, id, 'deleted', unit.unitNumber, null, c.get('user').email),
      changeStmt(db, 'units', id),
    ])
  } catch (e) {
    if (/FOREIGN KEY/i.test(String(e))) return c.json({ error: `Unit ${unit.unitNumber} has history (work orders, POs, trips, fuel or Samsara data), so it can't be deleted. Retire it instead.` }, 409)
    throw e
  }
  return c.json({ ok: true })
})

/**
 * Work orders that make a truck worth a second look before it is dispatched. Work orders have no open/closed state
 * yet (question for a manager), so for now: dated in the last 7 days, or not yet approved. Newest first, max 3.
 */
unitRoutes.get('/units/:id/recent-work-orders', async (c) => {
  const since = addDays(localDay(Date.now()), -7)
  const { results } = await c.env.DB.prepare(
    `${WO_SELECT}
      WHERE EXISTS (SELECT 1 FROM work_order_units x WHERE x.work_order_id = w.id AND x.unit_id = ?)
        AND (w.review_status <> 'approved' OR w.opened_on >= ?)
      ORDER BY w.opened_on DESC, w.created_at DESC LIMIT 3`,
  )
    .bind(c.req.param('id'), since)
    .all<WoRow>()
  return c.json(await toWorkOrders(c.env.DB, results))
})
