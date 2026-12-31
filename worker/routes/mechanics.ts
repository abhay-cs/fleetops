// The in-house mechanic list: who a work order's "By" can name besides an outside shop (vendors). Added to and edited by
// the office; every edit is logged in field_corrections like the other lists.
import { Hono } from 'hono'
import { z } from 'zod'
import type { Mechanic } from '../../shared/types'
import type { AppEnv } from '../auth/access'
import { changeStmt } from '../lib/changes'
import { uuidv7 } from '../lib/ids'
import { cleanName } from './drivers'

export const mechanicRoutes = new Hono<AppEnv>()

interface MechanicRow {
  id: string
  name: string
  status: 'active' | 'inactive'
}

const toMechanic = (r: MechanicRow): Mechanic => ({ id: r.id, name: r.name, status: r.status })

const correction = (db: D1Database, id: string, field: string, oldValue: string | null, newValue: string | null, user: string) =>
  db
    .prepare(`INSERT INTO field_corrections (id, document_id, record_table, record_id, field, old_value, new_value, corrected_by) VALUES (?, NULL, 'mechanics', ?, ?, ?, ?, ?)`)
    .bind(uuidv7(), id, field, oldValue, newValue, user)

async function activeNameTaken(db: D1Database, name: string, exceptId: string | null): Promise<boolean> {
  const row = await db
    .prepare(`SELECT 1 AS hit FROM mechanics WHERE lower(name) = lower(?) AND status = 'active' AND (? IS NULL OR id <> ?) LIMIT 1`)
    .bind(name, exceptId, exceptId)
    .first<{ hit: number }>()
  return !!row
}

mechanicRoutes.get('/mechanics', async (c) => {
  const { results } = await c.env.DB.prepare(`SELECT id, name, status FROM mechanics ORDER BY status = 'active' DESC, lower(name)`).all<MechanicRow>()
  return c.json(results.map(toMechanic))
})

const NewMechanic = z.object({ name: z.string().max(120) })

mechanicRoutes.post('/mechanics', async (c) => {
  const body = NewMechanic.safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'Send the mechanic’s name.' }, 422)
  const name = cleanName(body.data.name)
  if (name.length < 2) return c.json({ error: 'Enter the mechanic’s name.' }, 422)
  const db = c.env.DB
  if (await activeNameTaken(db, name, null)) return c.json({ error: `${name} is already on the mechanic list.` }, 409)
  const id = uuidv7()
  await db.batch([
    db.prepare(`INSERT INTO mechanics (id, name, status, updated_at) VALUES (?, ?, 'active', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`).bind(id, name),
    // Work orders already waiting with this name as "By": link them and settle their "unknown" flag.
    db.prepare(`UPDATE work_orders SET performed_by_mechanic_id = ?1 WHERE performed_by_mechanic_id IS NULL AND performed_by_vendor_id IS NULL AND lower(trim(performed_by_text)) = lower(?2)`).bind(id, name),
    db
      .prepare(
        `UPDATE data_flags SET status = 'resolved', resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
          WHERE record_table = 'work_orders' AND rule = 'unknown_vendor' AND status = 'open'
            AND record_id IN (SELECT id FROM work_orders WHERE performed_by_mechanic_id = ?)`,
      )
      .bind(id),
    correction(db, id, 'created', null, name, c.get('user').email),
    changeStmt(db, 'mechanics', id),
    changeStmt(db, 'work_orders', id),
    changeStmt(db, 'flags', id),
  ])
  const row = await db.prepare(`SELECT id, name, status FROM mechanics WHERE id = ?`).bind(id).first<MechanicRow>()
  return c.json(toMechanic(row!), 201)
})

const Edit = z.object({ field: z.enum(['name', 'status']), value: z.string().max(120).nullable() })

/** One field at a time, from the Mechanics grid. */
mechanicRoutes.patch('/mechanics/:id', async (c) => {
  const id = c.req.param('id')
  const body = Edit.safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'Only the name and status can be changed here.' }, 422)
  const db = c.env.DB
  const current = await db.prepare(`SELECT id, name, status FROM mechanics WHERE id = ?`).bind(id).first<MechanicRow>()
  if (!current) return c.json({ error: 'Mechanic not found.' }, 404)

  const { field } = body.data
  const raw = body.data.value ?? ''
  let value: string
  if (field === 'name') {
    value = cleanName(raw)
    if (value.length < 2) return c.json({ error: 'Enter the mechanic’s name.' }, 422)
    if (current.status === 'active' && (await activeNameTaken(db, value, id))) return c.json({ error: `${value} is already on the mechanic list.` }, 409)
  } else {
    if (raw !== 'active' && raw !== 'inactive') return c.json({ error: 'Status is active or inactive.' }, 422)
    if (raw === 'active' && current.status !== 'active' && (await activeNameTaken(db, current.name, id))) return c.json({ error: `Another active mechanic is called ${current.name}.` }, 409)
    value = raw
  }
  if (current[field] === value) return c.json(toMechanic(current))
  await db.batch([
    db.prepare(`UPDATE mechanics SET ${field} = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`).bind(value, id),
    correction(db, id, field, current[field], value, c.get('user').email),
    changeStmt(db, 'mechanics', id),
  ])
  const row = await db.prepare(`SELECT id, name, status FROM mechanics WHERE id = ?`).bind(id).first<MechanicRow>()
  return c.json(toMechanic(row!))
})
