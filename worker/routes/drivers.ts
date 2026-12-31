// The driver list: read by the dispatch form and the Drivers page, added to and edited by the office.
// Phone numbers are personal data: returned only to signed-in staff (Access), never logged. Every edit is logged in
// field_corrections like the other record grids.
import { Hono } from 'hono'
import { z } from 'zod'
import { parseAmountInput } from '../../shared/dispatch'
import type { Driver, Employment } from '../../shared/types'
import type { AppEnv } from '../auth/access'
import { changeStmt } from '../lib/changes'
import { uuidv7 } from '../lib/ids'

export const driverRoutes = new Hono<AppEnv>()

interface DriverRow {
  id: string
  name: string
  phone: string | null
  status: 'active' | 'inactive'
  payPerMileMinor: number | null
  employment: Employment | null
  aliases: string | null
}

const DRIVER_SQL = `SELECT d.id, d.name, d.phone, d.status, d.pay_per_mile_minor AS payPerMileMinor, d.employment,
       (SELECT json_group_array(a.alias) FROM driver_aliases a WHERE a.driver_id = d.id) AS aliases
  FROM drivers d`

const toDriver = (r: DriverRow): Driver => ({
  id: r.id,
  name: r.name,
  phone: r.phone,
  status: r.status,
  payPerMileMinor: r.payPerMileMinor,
  employment: r.employment,
  aliases: r.aliases ? (JSON.parse(r.aliases) as string[]) : [],
})

/** "  Nathaniel \n Martin " → "Nathaniel Martin" (the Excel had stray newlines and spaces in names). */
export const cleanName = (s: string) => s.replace(/\s+/g, ' ').trim()
/** Keep digits, +, spaces, dashes, brackets and dots; nothing else belongs in a phone number. */
const cleanPhone = (s: string | null | undefined) => {
  const t = (s ?? '').replace(/[^\d+\-().\s]/g, '').replace(/\s+/g, ' ').trim()
  return t || null
}

const correction = (db: D1Database, driverId: string, field: string, oldValue: string | null, newValue: string | null, user: string) =>
  db
    .prepare(`INSERT INTO field_corrections (id, document_id, record_table, record_id, field, old_value, new_value, corrected_by) VALUES (?, NULL, 'drivers', ?, ?, ?, ?, ?)`)
    .bind(uuidv7(), driverId, field, oldValue, newValue, user)

async function activeNameTaken(db: D1Database, name: string, exceptId: string | null): Promise<boolean> {
  const row = await db
    .prepare(`SELECT 1 AS hit FROM drivers WHERE lower(name) = lower(?) AND status = 'active' AND (? IS NULL OR id <> ?) LIMIT 1`)
    .bind(name, exceptId, exceptId)
    .first<{ hit: number }>()
  return !!row
}

driverRoutes.get('/drivers', async (c) => {
  const { results } = await c.env.DB.prepare(`${DRIVER_SQL} ORDER BY d.status = 'active' DESC, lower(d.name)`).all<DriverRow>()
  return c.json(results.map(toDriver))
})

const NewDriver = z.object({ name: z.string().max(120), phone: z.string().max(40).nullish() })

driverRoutes.post('/drivers', async (c) => {
  const body = NewDriver.safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'Send the driver’s name.' }, 422)
  const name = cleanName(body.data.name)
  if (name.length < 2) return c.json({ error: 'Enter the driver’s name.' }, 422)
  const db = c.env.DB
  if (await activeNameTaken(db, name, null)) return c.json({ error: `${name} is already on the driver list.` }, 409)
  const id = uuidv7()
  await db.batch([
    db.prepare(`INSERT INTO drivers (id, name, phone, status, updated_at) VALUES (?, ?, ?, 'active', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`).bind(id, name, cleanPhone(body.data.phone)),
    correction(db, id, 'created', null, name, c.get('user').email),
    changeStmt(db, 'drivers', id),
  ])
  const row = await db.prepare(`${DRIVER_SQL} WHERE d.id = ?`).bind(id).first<DriverRow>()
  return c.json(toDriver(row!), 201)
})

const Edit = z.object({ field: z.enum(['name', 'phone', 'status', 'payPerMileMinor', 'employment']), value: z.string().max(120).nullable() })
const COLUMN = { name: 'name', phone: 'phone', status: 'status', payPerMileMinor: 'pay_per_mile_minor', employment: 'employment' } as const

/** One field at a time, from the Drivers grid. */
driverRoutes.patch('/drivers/:id', async (c) => {
  const id = c.req.param('id')
  const body = Edit.safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'Only the name, phone, status, pay per mile and employee / owner-operator can be changed here.' }, 422)
  const db = c.env.DB
  const current = await db.prepare(`${DRIVER_SQL} WHERE d.id = ?`).bind(id).first<DriverRow>()
  if (!current) return c.json({ error: 'Driver not found.' }, 404)

  const { field } = body.data
  const raw = body.data.value ?? ''
  let value: string | number | null
  switch (field) {
    case 'name':
      value = cleanName(raw)
      if (value.length < 2) return c.json({ error: 'Enter the driver’s name.' }, 422)
      if (current.status === 'active' && (await activeNameTaken(db, value, id))) return c.json({ error: `${value} is already on the driver list.` }, 409)
      break
    case 'phone':
      value = cleanPhone(raw)
      break
    case 'status':
      if (raw !== 'active' && raw !== 'inactive') return c.json({ error: 'Status is active or inactive.' }, 422)
      if (raw === 'active' && current.status !== 'active' && (await activeNameTaken(db, current.name, id))) return c.json({ error: `Another active driver is called ${current.name}.` }, 409)
      value = raw
      break
    case 'employment':
      if (raw && raw !== 'employee' && raw !== 'owner_operator') return c.json({ error: 'Pick employee or owner-operator.' }, 422)
      value = raw || null
      break
    case 'payPerMileMinor': {
      if (!raw.trim()) {
        value = null
        break
      }
      const minor = parseAmountInput(raw)
      if (minor == null || minor > 1_000) return c.json({ error: 'Enter pay per mile like 0.55 (at most $10.00).' }, 422)
      value = minor
      break
    }
  }
  const before = current[field]
  const show = (v: string | number | null) => (v == null ? null : field === 'payPerMileMinor' ? (Number(v) / 100).toFixed(2) : String(v))
  // Phone numbers aren't copied into the correction log; the log only records that the phone changed.
  const logged = (v: string | number | null) => (field === 'phone' ? (v == null ? null : 'set') : show(v))
  if (show(before) === show(value)) return c.json(toDriver(current))
  await db.batch([
    db.prepare(`UPDATE drivers SET ${COLUMN[field]} = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`).bind(value, id),
    correction(db, id, field, logged(before), logged(value), c.get('user').email),
    changeStmt(db, 'drivers', id),
  ])
  const row = await db.prepare(`${DRIVER_SQL} WHERE d.id = ?`).bind(id).first<DriverRow>()
  return c.json(toDriver(row!))
})

/**
 * Remove a driver added by mistake. Only while nothing points at them (dispatches, trip sheets, Samsara assignments):
 * the foreign keys refuse otherwise, and the answer is to make them inactive so their history keeps the name.
 */
driverRoutes.delete('/drivers/:id', async (c) => {
  const id = c.req.param('id')
  const db = c.env.DB
  const current = await db.prepare(`SELECT name FROM drivers WHERE id = ?`).bind(id).first<{ name: string }>()
  if (!current) return c.json({ error: 'Driver not found.' }, 404)
  try {
    await db.batch([
      db.prepare(`DELETE FROM driver_aliases WHERE driver_id = ?`).bind(id),
      db.prepare(`DELETE FROM data_flags WHERE record_table = 'drivers' AND record_id = ?`).bind(id),
      db.prepare(`DELETE FROM drivers WHERE id = ?`).bind(id),
      correction(db, id, 'deleted', current.name, null, c.get('user').email),
      changeStmt(db, 'drivers', id),
    ])
  } catch (e) {
    if (/FOREIGN KEY/i.test(String(e))) return c.json({ error: `${current.name} is on dispatches or trip sheets, so they can't be removed. Make them inactive instead.`, hasHistory: true }, 409)
    throw e
  }
  return c.json({ ok: true })
})
