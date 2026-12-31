// Data-quality flags on one record (imported rows have no source photo, so the review screen can't show them), and
// dismissing one. A dismissed flag stays in the table for the record; the dismissal is logged.
import { Hono } from 'hono'
import type { DataFlag } from '../../shared/types'
import type { AppEnv } from '../auth/access'
import { changeStmt } from '../lib/changes'
import { uuidv7 } from '../lib/ids'

export const flagRoutes = new Hono<AppEnv>()

const TABLES = ['work_orders', 'purchase_orders', 'units', 'drivers'] as const

flagRoutes.get('/flags', async (c) => {
  const table = c.req.query('table') ?? ''
  const record = c.req.query('record') ?? ''
  if (!(TABLES as readonly string[]).includes(table) || !record) return c.json({ error: 'Send ?table=&record=' }, 400)
  const { results } = await c.env.DB.prepare(
    `SELECT id, record_table AS recordTable, record_id AS recordId, rule, severity, status, detail, created_at AS createdAt
       FROM data_flags WHERE record_table = ? AND record_id = ? AND status = 'open'
      ORDER BY CASE severity WHEN 'error' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, created_at`,
  )
    .bind(table, record)
    .all<Omit<DataFlag, 'recordLabel' | 'field'>>()
  return c.json(results.map((f): DataFlag => ({ ...f, recordLabel: '', field: null })))
})

flagRoutes.post('/flags/:id/dismiss', async (c) => {
  const db = c.env.DB
  const id = c.req.param('id')
  const f = await db.prepare(`SELECT record_table AS t, record_id AS r, rule FROM data_flags WHERE id = ? AND status = 'open'`).bind(id).first<{ t: string; r: string; rule: string }>()
  if (!f) return c.json({ ok: true })
  await db.batch([
    db.prepare(`UPDATE data_flags SET status = 'dismissed', resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`).bind(id),
    db
      .prepare(`INSERT INTO field_corrections (id, document_id, record_table, record_id, field, old_value, new_value, corrected_by) VALUES (?, NULL, ?, ?, 'flag_dismissed', ?, NULL, ?)`)
      .bind(uuidv7(), f.t, f.r, f.rule, c.get('user').email),
    changeStmt(db, 'flags', f.r),
  ])
  return c.json({ ok: true })
})
