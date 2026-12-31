import { Hono } from 'hono'
import { z } from 'zod'
import type { SamsaraMatch, SamsaraStatus } from '../../shared/types'
import type { AppEnv } from '../auth/access'
import { changeStmt } from '../lib/changes'
import { uuidv7 } from '../lib/ids'
import { addDays, daysBetween, localDay, localDayBounds } from '../lib/time'
import { samsaraFromEnv } from '../samsara/client'
import { logged, runDaily, syncAssignments, syncDailyMeters, syncFuelEnergy, syncIfta, syncMatches, syncSnapshot, type BackfillMessage } from '../samsara/sync'
import { samsaraEvidence } from '../verify/evidence'
import { claimBuilders, verifyRecord } from '../verify/run'
import { verifyTripAndFuel } from '../verify/trips'

export const samsaraRoutes = new Hono<AppEnv>()

const REGION_BY_HOST: Record<string, SamsaraStatus['region']> = { 'api.samsara.com': 'US', 'api.ca.samsara.com': 'CA', 'api.eu.samsara.com': 'EU' }

samsaraRoutes.get('/samsara/status', async (c) => {
  const db = c.env.DB
  const [linked, pending, runs] = await Promise.all([
    db.prepare(`SELECT COUNT(*) AS n FROM units WHERE samsara_vehicle_id IS NOT NULL`).first<{ n: number }>(),
    db.prepare(`SELECT COUNT(*) AS n FROM samsara_vehicle_matches WHERE status = 'pending'`).first<{ n: number }>(),
    db
      .prepare(
        `SELECT job, status, rows, error, started_at AS startedAt, finished_at AS finishedAt FROM samsara_sync_runs r
          WHERE started_at = (SELECT MAX(started_at) FROM samsara_sync_runs x WHERE x.job = r.job) ORDER BY job`,
      )
      .all<SamsaraStatus['runs'][number]>(),
  ])
  const base = c.env.SAMSARA_BASE_URL || null
  const body: SamsaraStatus = {
    configured: !!(c.env.SAMSARA_API_TOKEN && base),
    baseUrl: base,
    region: base ? (REGION_BY_HOST[new URL(base).host] ?? null) : null,
    linkedUnits: linked?.n ?? 0,
    pendingMatches: pending?.n ?? 0,
    runs: runs.results,
  }
  return c.json(body)
})

samsaraRoutes.get('/samsara/matches', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT m.samsara_vehicle_id AS samsaraVehicleId, m.samsara_name AS samsaraName, m.vin, m.plate, m.make, m.model, m.model_year AS modelYear,
            m.match_rule AS rule, m.status, u.id AS unitId, u.unit_number AS unitNumber, u.kind
       FROM samsara_vehicle_matches m LEFT JOIN units u ON u.id = m.proposed_unit_id
      ORDER BY CASE m.status WHEN 'pending' THEN 0 WHEN 'confirmed' THEN 1 ELSE 2 END, m.samsara_name`,
  ).all<Omit<SamsaraMatch, 'proposedUnit'> & { unitId: string | null; unitNumber: string | null; kind: 'truck' | 'trailer' | null }>()
  return c.json(
    results.map(({ unitId, unitNumber, kind, ...m }) => ({ ...m, proposedUnit: unitId ? { id: unitId, unitNumber: unitNumber!, kind: kind! } : null })) satisfies SamsaraMatch[],
  )
})

const decision = z.discriminatedUnion('action', [
  z.object({ action: z.literal('confirm'), unitId: z.string().min(1) }),
  z.object({ action: z.literal('skip') }),
  z.object({ action: z.literal('create'), unitNumber: z.string().min(1).max(20), kind: z.enum(['truck', 'trailer']) }),
])

/** A human decides every link. Confirming moves the Samsara id onto the chosen unit. */
samsaraRoutes.post('/samsara/matches/:vehicleId', async (c) => {
  const vehicleId = c.req.param('vehicleId')
  const parsed = decision.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'Invalid decision' }, 422)
  const db = c.env.DB
  const m = await db.prepare(`SELECT * FROM samsara_vehicle_matches WHERE samsara_vehicle_id = ?`).bind(vehicleId).first<{ vin: string | null; plate: string | null; make: string | null; model: string | null; model_year: number | null }>()
  if (!m) return c.json({ error: 'Unknown Samsara vehicle' }, 404)
  const d = parsed.data
  if (d.action === 'skip') {
    await db.batch([db.prepare(`UPDATE samsara_vehicle_matches SET status = 'skipped' WHERE samsara_vehicle_id = ?`).bind(vehicleId), changeStmt(db, 'samsara', vehicleId)])
    return c.json({ ok: true })
  }
  let unitId: string
  if (d.action === 'create') {
    const exists = await db.prepare(`SELECT id FROM units WHERE unit_number = ? AND active_to IS NULL`).bind(d.unitNumber).first()
    if (exists) return c.json({ error: `Unit ${d.unitNumber} already exists. Link to it instead.` }, 422)
    unitId = uuidv7()
    await db
      .prepare(`INSERT INTO units (id, unit_number, kind, vin, plate, make, model_year, source) VALUES (?, ?, ?, ?, ?, ?, ?, 'samsara')`)
      .bind(unitId, d.unitNumber, d.kind, m.vin, m.plate, [m.make, m.model].filter(Boolean).join(' ') || null, m.model_year)
      .run()
  } else {
    unitId = d.unitId
  }
  await db.batch([
    db.prepare(`UPDATE units SET samsara_vehicle_id = NULL WHERE samsara_vehicle_id = ?`).bind(vehicleId),
    db.prepare(`UPDATE units SET samsara_vehicle_id = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`).bind(vehicleId, unitId),
    db.prepare(`UPDATE samsara_vehicle_matches SET status = 'confirmed', proposed_unit_id = ? WHERE samsara_vehicle_id = ?`).bind(unitId, vehicleId),
    db.prepare(`INSERT INTO field_corrections (id, record_table, record_id, field, old_value, new_value, corrected_by) VALUES (?, 'units', ?, 'samsara_vehicle_id', NULL, ?, ?)`).bind(uuidv7(), unitId, vehicleId, c.get('user').email),
    changeStmt(db, 'units', unitId),
    changeStmt(db, 'samsara', vehicleId),
  ])
  return c.json({ ok: true, unitId })
})

/**
 * Bootstrap (button in Settings, human-triggered): create a unit for every pending Samsara vehicle with no proposed
 * match, using the Samsara name as the unit number. The Excel import later reconciles these by VIN.
 */
samsaraRoutes.post('/samsara/bootstrap-units', async (c) => {
  const db = c.env.DB
  const { results } = await db
    .prepare(`SELECT samsara_vehicle_id AS id, samsara_name AS name, vin, plate, make, model, model_year AS year FROM samsara_vehicle_matches WHERE status = 'pending' AND proposed_unit_id IS NULL`)
    .all<{ id: string; name: string | null; vin: string | null; plate: string | null; make: string | null; model: string | null; year: number | null }>()
  const { results: existing } = await db.prepare(`SELECT unit_number AS n FROM units WHERE active_to IS NULL`).all<{ n: string }>()
  const taken = new Set(existing.map((e) => e.n.toLowerCase()))
  const stmts: D1PreparedStatement[] = []
  let created = 0
  for (const v of results) {
    const unitNumber = (v.name ?? '').trim().slice(0, 20)
    if (!unitNumber || taken.has(unitNumber.toLowerCase())) continue
    taken.add(unitNumber.toLowerCase())
    const unitId = uuidv7()
    stmts.push(
      db
        .prepare(`INSERT INTO units (id, unit_number, kind, unit_type, vin, plate, make, model_year, source, samsara_vehicle_id) VALUES (?, ?, 'truck', 'tractor', ?, ?, ?, ?, 'samsara', ?)`)
        .bind(unitId, unitNumber, v.vin, v.plate, [v.make, v.model].filter(Boolean).join(' ') || null, v.year, v.id),
      db.prepare(`UPDATE samsara_vehicle_matches SET status = 'confirmed', proposed_unit_id = ?, match_rule = 'none' WHERE samsara_vehicle_id = ?`).bind(unitId, v.id),
      db.prepare(`INSERT INTO field_corrections (id, record_table, record_id, field, old_value, new_value, corrected_by) VALUES (?, 'units', ?, 'samsara_vehicle_id', NULL, ?, ?)`).bind(uuidv7(), unitId, v.id, c.get('user').email),
    )
    created++
  }
  if (created) stmts.push(changeStmt(db, 'units'), changeStmt(db, 'samsara'))
  for (let i = 0; i < stmts.length; i += 60) await db.batch(stmts.slice(i, i + 60))
  return c.json({ ok: true, created })
})

const syncBody = z.object({ job: z.enum(['matches', 'snapshot', 'daily', 'daily_meters', 'fuel_energy', 'ifta', 'assignments']), day: z.string().optional(), month: z.string().optional(), days: z.number().int().min(1).max(62).optional() })

/** Run a sync job now (Settings → Samsara). */
samsaraRoutes.post('/samsara/sync', async (c) => {
  const parsed = syncBody.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'Unknown job' }, 422)
  const samsara = samsaraFromEnv(c.env)
  const db = c.env.DB
  const today = localDay(Date.now())
  const day = parsed.data.day ?? addDays(today, -1)
  const month = parsed.data.month ?? addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7)
  if (parsed.data.job === 'ifta' && month >= today.slice(0, 7)) return c.json({ error: 'Samsara only reports finished months. Pick an earlier month.' }, 422)
  let rows = 0
  switch (parsed.data.job) {
    case 'matches': rows = await logged(db, 'matches', {}, () => syncMatches(db, samsara)); break
    case 'snapshot': rows = await logged(db, 'snapshot', {}, () => syncSnapshot(db, samsara)); break
    case 'daily': await runDaily(c.env, samsara); break
    case 'daily_meters': {
      const list = daysBetween(addDays(day, -((parsed.data.days ?? 1) - 1)), day)
      rows = await logged(db, 'daily_meters', { from: list[0], to: day }, async () => {
        let n = 0
        for (const d of list) n += await syncDailyMeters(db, samsara, d)
        return n
      })
      break
    }
    case 'fuel_energy': {
      const list = daysBetween(addDays(day, -((parsed.data.days ?? 1) - 1)), day)
      rows = await logged(db, 'fuel_energy', { from: list[0], to: day }, () => syncFuelEnergy(db, samsara, list))
      break
    }
    case 'ifta': rows = await logged(db, 'ifta', { from: month, to: month }, () => syncIfta(db, samsara, month)); break
    case 'assignments': {
      const start = localDayBounds(addDays(day, -((parsed.data.days ?? 1) - 1))).start
      const { end } = localDayBounds(day)
      rows = await logged(db, 'assignments', { from: start, to: end }, () => syncAssignments(db, samsara, start, end))
      break
    }
  }
  return c.json({ ok: true, rows })
})

/** Enqueue a 12-month history backfill: one queue message per calendar month. */
samsaraRoutes.post('/samsara/backfill', async (c) => {
  const months = Math.min(24, Math.max(1, Number(c.req.query('months') ?? 12)))
  const today = localDay(Date.now())
  const msgs: { body: BackfillMessage }[] = []
  for (let i = 0; i < months; i++) {
    const d = new Date(Date.parse(`${today.slice(0, 7)}-15T12:00:00Z`))
    d.setUTCMonth(d.getUTCMonth() - i)
    msgs.push({ body: { job: 'backfill_month', month: d.toISOString().slice(0, 7) } })
  }
  await c.env.SAMSARA_QUEUE.sendBatch(msgs)
  return c.json({ ok: true, queued: msgs.length })
})

samsaraRoutes.post('/verify/:table/:id', async (c) => {
  const table = c.req.param('table')
  if (table !== 'trips' && !claimBuilders[table]) return c.json({ error: `No verifier for ${table}` }, 404)
  let samsara = null
  try {
    samsara = samsaraFromEnv(c.env)
  } catch {
    /* D1 evidence only */
  }
  const ev = samsaraEvidence(c.env.DB, samsara)
  if (table === 'trips') return c.json({ findings: await verifyTripAndFuel(c.env, ev, c.req.param('id')) })
  const findings = await verifyRecord(c.env.DB, ev, table, c.req.param('id'))
  return c.json({ findings })
})
