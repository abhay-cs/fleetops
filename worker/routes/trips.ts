// Trip envelopes: list, one trip, edit (a header field or a whole list at review), approve, and the dispatch suggestions.
// The view (km, earnings, legs, driver pay, fuel and costs) is built by shared/tripModel.ts.
import { Hono } from 'hono'
import { z } from 'zod'
import { suggestLoads } from '../../shared/tripLink'
import {
  applyTripHeader,
  applyTripSection,
  approvalProblem,
  headerValue,
  linkIndexOf,
  toTrip,
  tripLabel,
  tripsInScope,
  unresolvedTrailerFlags,
  type TripRow,
} from '../../shared/tripModel'
import type { ReviewStatus, Trip, TripEdit } from '../../shared/types'
import { ValidationError } from '../../shared/validation'
import type { AppEnv } from '../auth/access'
import { changeStmt, type ChangeTopic } from '../lib/changes'
import { uuidv7 } from '../lib/ids'
import { loadAllDispatches, loadDispatchesByIds } from '../dispatch/rows'
import { attachFuelToTrip } from '../fuelPurchases/attach'
import { enqueueTripVerification } from '../verify/queue'
import { loadTripContext } from '../trips/context'
import { relinkTripStmts } from '../trips/autoLink'
import { fillTripOdometerFromSamsara } from '../trips/odometerSuggest'
import { buildTripWorld, loadTripRows, tripLinkStmts, tripSaveStmts } from '../trips/repo'

export const tripRoutes = new Hono<AppEnv>()

async function views(db: D1Database, rows: TripRow[]): Promise<Trip[]> {
  const world = await buildTripWorld(db, rows)
  const links = linkIndexOf(rows)
  return rows.map((t) => toTrip(t, world, links))
}

tripRoutes.get('/trips', async (c) => {
  const q = c.req.query()
  const kind = q.kind === 'truck' || q.kind === 'trailer' ? q.kind : 'all'
  const scope = { from: q.from ?? '0000-01-01', to: q.to ?? '9999-12-31', unit: q.unit || null, kind } as const
  // Approved trips in range, plus everything still waiting for review.
  const rows = await loadTripRows(c.env.DB, `WHERE (t.end_date BETWEEN ? AND ? OR t.review_status <> 'approved')`, [scope.from, scope.to])
  return c.json(await views(c.env.DB, tripsInScope(rows, scope)))
})

tripRoutes.get('/trips/:id', async (c) => {
  const [row] = await loadTripRows(c.env.DB, 'WHERE t.id = ?', [c.req.param('id')])
  if (!row) return c.json({ error: 'not_found' }, 404)
  return c.json((await views(c.env.DB, [row]))[0])
})

const EditBody = z.union([
  z.object({ field: z.string().min(1), value: z.string().nullable() }),
  z.object({ section: z.enum(['fuel', 'stops', 'expenses', 'layovers', 'drivers', 'loads']), lines: z.array(z.unknown()) }),
])

const FIELD_SECTION = (field: string) => `${field}.%`

/** One header field, or one list of lines replaced wholesale. Every change is logged as a correction. */
tripRoutes.patch('/trips/:id', async (c) => {
  const db = c.env.DB
  const id = c.req.param('id')
  const body = EditBody.safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'Send a field and value, or a section and its lines.' }, 422)
  const edit = body.data as TripEdit
  const [t] = await loadTripRows(db, 'WHERE t.id = ?', [id])
  if (!t) return c.json({ error: 'Trip not found' }, 404)
  const user = c.get('user').email
  const now = new Date().toISOString()
  const ctx = await loadTripContext(db)
  const correction = (field: string, before: string, after: string | null) =>
    db
      .prepare(`INSERT INTO field_corrections (id, document_id, record_table, record_id, field, old_value, new_value, corrected_by) VALUES (?, ?, 'trips', ?, ?, ?, ?, ?)`)
      .bind(uuidv7(), t.documentId, id, field, before || null, after, user)
  const resolveField = (like: string) =>
    db
      .prepare(`UPDATE data_flags SET status = 'resolved', resolved_at = ? WHERE record_table = 'trips' AND record_id = ? AND status = 'open' AND json_extract(evidence, '$.field') LIKE ?`)
      .bind(now, id, like)
  const topics: ChangeTopic[] = ['trips', 'flags']

  try {
    const stmts: D1PreparedStatement[] = []
    if ('section' in edit && edit.section === 'loads') {
      const ids = [...new Set(edit.lines.map(String))]
      const found = await loadDispatchesByIds(db, ids)
      if (found.length !== ids.length) throw new ValidationError('One of those dispatches no longer exists.')
      if (ids.length) {
        const { results } = await db
          .prepare(`SELECT dispatch_id FROM trip_dispatches WHERE trip_id <> ? AND dispatch_id IN (${ids.map(() => '?').join(',')})`)
          .bind(id, ...ids)
          .all<{ dispatch_id: string }>()
        const elsewhere = results[0] && found.find((d) => d.id === results[0]!.dispatch_id)
        if (elsewhere) throw new ValidationError(`Trip ${elsewhere.number} is already on another trip sheet.`)
      }
      const numbers = async (list: string[]) => (await loadDispatchesByIds(db, list)).map((d) => d.number).join(', ')
      stmts.push(...tripLinkStmts(db, id, ids, 'confirmed'), correction('loads', await numbers(t.dispatchIds), await numbers(ids)))
      topics.push('dispatch')
    } else if ('section' in edit) {
      const before = JSON.stringify((t as unknown as Record<string, unknown>)[edit.section] ?? null)
      applyTripSection(t, edit.section, edit.lines, ctx)
      stmts.push(...tripSaveStmts(db, t), correction(edit.section, before, JSON.stringify((t as unknown as Record<string, unknown>)[edit.section] ?? null)), resolveField(FIELD_SECTION(edit.section)))
      if (edit.section === 'stops') {
        stmts.push(db.prepare(`DELETE FROM data_flags WHERE record_table = 'trips' AND record_id = ? AND rule = 'trailer_unresolved' AND status = 'open'`).bind(id))
        for (const f of unresolvedTrailerFlags(t))
          stmts.push(
            db
              .prepare(`INSERT INTO data_flags (id, record_table, record_id, rule, severity, detail, evidence) VALUES (?, 'trips', ?, 'trailer_unresolved', 'warning', ?, ?)`)
              .bind(uuidv7(), id, f.detail, JSON.stringify({ field: f.field })),
          )
      }
    } else {
      const { field, value } = edit
      const old = headerValue(t, field, ctx)
      applyTripHeader(t, field, value, ctx)
      stmts.push(...tripSaveStmts(db, t), correction(field, old, headerValue(t, field, ctx) || null), resolveField(field))
      if (field === 'odometerStartKm' || field === 'odometerEndKm') stmts.push(resolveField('km'))
      // A corrected trip number links its dispatch (and drops a link the old number made). Approved envelopes are locked.
      if (field === 'tripNumbers' && t.reviewStatus !== 'approved') {
        const relink = await relinkTripStmts(db, id, t.tripNumbers)
        if (relink.length) stmts.push(...relink)
      }
    }
    await db.batch([...stmts, ...topics.map((topic) => changeStmt(db, topic, id))])
    // Dates, truck, stops or fuel lines changed: re-place the purchases on this trip and re-match its fuel lines.
    if (!('section' in edit && edit.section === 'loads')) {
      await attachFuelToTrip(db, id, c.env.SAMSARA_QUEUE)
      await enqueueTripVerification(c.env.SAMSARA_QUEUE, [id]) // odometer, driver and distance against Samsara
    }
  } catch (err) {
    if (err instanceof ValidationError) return c.json({ error: err.message }, 422)
    if (err instanceof Error && /UNIQUE/i.test(err.message) && /trip_dispatches/i.test(err.message)) return c.json({ error: 'One of those dispatches is already on another trip sheet.' }, 422)
    throw err
  }
  const [fresh] = await loadTripRows(db, 'WHERE t.id = ?', [id])
  return c.json((await views(db, [fresh!]))[0])
})

const ReviewBody = z.object({ ids: z.array(z.string()).min(1).max(200), status: z.enum(['draft', 'needs_review', 'approved']) })

/** Approve (or send back) trips. Approving needs a truck, a load or a rate, and no open error flags. Blank odometer is filled from Samsara when possible. */
tripRoutes.post('/trips/review-status', async (c) => {
  const db = c.env.DB
  const body = ReviewBody.safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'Send the trip ids and the new status.' }, 422)
  const { ids, status } = body.data
  let rows = await loadTripRows(db, `WHERE t.id IN (${ids.map(() => '?').join(',')})`, ids)
  const user = c.get('user').email
  const now = new Date().toISOString()
  if (status === 'approved') {
    const ctx = await loadTripContext(db)
    const filled: TripRow[] = []
    for (const t of rows) {
      const { trip } = await fillTripOdometerFromSamsara(db, t)
      filled.push(trip)
    }
    rows = filled
    for (const t of rows) {
      const { results } = await db.prepare(`SELECT COUNT(*) AS n FROM data_flags WHERE record_table = 'trips' AND record_id = ? AND status = 'open' AND severity = 'error'`).bind(t.id).all<{ n: number }>()
      const problem = approvalProblem(t, tripLabel(t, t.unitId ? ctx.unitNumber(t.unitId) : undefined), results[0]?.n ?? 0)
      if (problem) return c.json({ error: problem }, 422)
    }
  }
  const stmts: D1PreparedStatement[] = []
  for (const t of rows as { id: string; documentId: string | null; reviewStatus: ReviewStatus }[]) {
    stmts.push(
      db.prepare(`UPDATE trips SET review_status = ?, approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ?`).bind(status, status === 'approved' ? user : null, status === 'approved' ? now : null, now, t.id),
      db.prepare(`INSERT INTO field_corrections (id, document_id, record_table, record_id, field, old_value, new_value, corrected_by) VALUES (?, ?, 'trips', ?, 'review_status', ?, ?, ?)`).bind(uuidv7(), t.documentId, t.id, t.reviewStatus, status, user),
    )
    if (t.documentId) stmts.push(db.prepare(`UPDATE documents SET status = ? WHERE id = ? AND status <> 'rejected'`).bind(status === 'approved' ? 'approved' : 'needs_review', t.documentId))
  }
  if (stmts.length) await db.batch([...stmts, changeStmt(db, 'trips'), changeStmt(db, 'documents'), changeStmt(db, 'flags')])
  return c.json({ changed: rows.length })
})

/** Fill blank start/end odometer from Samsara day readings. No-op when both are set or there is no truck/dates/data. */
tripRoutes.post('/trips/:id/fill-odometer', async (c) => {
  const db = c.env.DB
  const [t] = await loadTripRows(db, 'WHERE t.id = ?', [c.req.param('id')])
  if (!t) return c.json({ error: 'Trip not found' }, 404)
  if (!t.unitId) return c.json({ error: 'Pick the truck first so Samsara readings can be looked up.' }, 422)
  if (!t.startDate || !t.endDate) return c.json({ error: 'Set the start and end dates first.' }, 422)
  const { filled, trip } = await fillTripOdometerFromSamsara(db, t)
  if (!filled.length && (t.odometerStartKm == null || t.odometerEndKm == null)) {
    return c.json({ error: 'No Samsara odometer for this truck on those days yet.' }, 422)
  }
  if (filled.length) await enqueueTripVerification(c.env.SAMSARA_QUEUE, [trip.id])
  return c.json((await views(db, [trip]))[0])
})

/** Dispatches that may belong on this envelope: exact trip number first, then truck, dates, driver and stop cities. */
tripRoutes.get('/trips/:id/load-suggestions', async (c) => {
  const db = c.env.DB
  const [t] = await loadTripRows(db, 'WHERE t.id = ?', [c.req.param('id')])
  if (!t) return c.json({ error: 'not_found' }, 404)
  const { results } = await db.prepare(`SELECT dispatch_id FROM trip_dispatches WHERE trip_id <> ?`).bind(t.id).all<{ dispatch_id: string }>()
  const taken = new Set(results.map((r) => r.dispatch_id))
  const driverIds = t.drivers.map((d) => d.id).filter((x): x is string => !!x)
  return c.json(suggestLoads({ tripNumbers: t.tripNumbers, unitId: t.unitId, driverIds, startDate: t.startDate, endDate: t.endDate, cities: t.stops.map((s) => s.city) }, await loadAllDispatches(db), taken))
})
