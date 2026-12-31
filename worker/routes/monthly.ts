// The fleet's monthly report on D1: one unit (GET /units/:id/monthly) and the whole fleet (GET /analytics/fleet-monthly).
// Both are built by the pure functions in shared/tripModel.ts over a world loaded in one go
// (worker/trips/repo.ts → buildMonthlyWorld: all trips, approved PO spend, counts, the dispatch tie-out). Approved trips
// only; unapproved ones are counted as `excludedTrips`, never added up.
import { Hono } from 'hono'
import { fleetMilesSplit, fleetMonthly, unitMonthlyReport, unitMonthlySeries } from '../../shared/tripModel'
import type { AppEnv } from '../auth/access'
import { buildMonthlyWorld } from '../trips/repo'

export const monthlyRoutes = new Hono<AppEnv>()

/** YYYY-MM with a real month, or null (missing = let the model pick the last complete month); undefined = malformed. */
function monthParam(v: string | undefined): string | null | undefined {
  if (!v) return null
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(v) ? v : undefined
}

monthlyRoutes.get('/units/:id/monthly', async (c) => {
  const month = monthParam(c.req.query('month'))
  if (month === undefined) return c.json({ error: 'Month should look like 2026-08.' }, 422)
  const report = unitMonthlyReport(await buildMonthlyWorld(c.env.DB), c.req.param('id'), month)
  return report ? c.json(report) : c.json({ error: 'No trips or spend recorded for this unit yet.' }, 404)
})

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/

/** The unit page's cards: one point per month of the range, each cut to the days inside it. */
monthlyRoutes.get('/units/:id/monthly-series', async (c) => {
  const from = c.req.query('from') ?? ''
  const to = c.req.query('to') ?? ''
  if (!ISO_DAY.test(from) || !ISO_DAY.test(to) || from > to) return c.json({ error: 'Send from and to as YYYY-MM-DD, from first.' }, 422)
  const series = unitMonthlySeries(await buildMonthlyWorld(c.env.DB), c.req.param('id'), from, to)
  return series ? c.json(series) : c.json({ error: 'not_found' }, 404)
})

/** Loaded vs dead miles per truck, from approved trip sheets that ended in the range. */
monthlyRoutes.get('/analytics/miles-split', async (c) => {
  const from = c.req.query('from') ?? ''
  const to = c.req.query('to') ?? ''
  if (!ISO_DAY.test(from) || !ISO_DAY.test(to) || from > to) return c.json({ error: 'Send from and to as YYYY-MM-DD, from first.' }, 422)
  return c.json(fleetMilesSplit(await buildMonthlyWorld(c.env.DB), from, to, c.req.query('unit') || null))
})

monthlyRoutes.get('/analytics/fleet-monthly', async (c) => {
  const month = monthParam(c.req.query('month'))
  if (month === undefined) return c.json({ error: 'Month should look like 2026-08.' }, 422)
  const kind = c.req.query('kind')
  return c.json(fleetMonthly(await buildMonthlyWorld(c.env.DB), month, kind === 'truck' || kind === 'trailer' ? kind : 'all'))
})
