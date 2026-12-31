import { Hono } from 'hono'
import { countryOf, type FleetTelematics, type RouteFuelUp, type TelemetryTotals, type UnitLive, type UnitRoute, type UnitTelemetry } from '../../shared/types'
import type { AppEnv } from '../auth/access'
import { samsaraFromEnv } from '../samsara/client'
import { kmPerLitre, metresToKm, mlToLitres, msToHours } from '../samsara/convert'
import { detectStops, simplify, type Point } from '../samsara/geo'
import { linkedUnit, placeFromAddress } from '../samsara/links'
import { localDayBounds } from '../lib/time'
import { fuelTargetKmPerL } from './settings'

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/

export const telematics = new Hono<AppEnv>()

interface LiveRow {
  unitId: string
  unitNumber: string
  kind: 'truck' | 'trailer'
  observedAt: string
  latitude: number | null
  longitude: number | null
  place: string | null
  speedKph: number | null
  odometerM: number | null
  engineSeconds: number | null
  fuelPercent: number | null
  engineState: string | null
  faultCodes: string | null
}

const LIVE_SQL = `SELECT l.unit_id AS unitId, u.unit_number AS unitNumber, u.kind, l.observed_at AS observedAt, l.latitude, l.longitude, l.place,
         l.speed_kph AS speedKph, l.odometer_m AS odometerM, l.engine_seconds AS engineSeconds, l.fuel_percent AS fuelPercent,
         l.engine_state AS engineState, l.fault_codes AS faultCodes
    FROM unit_live l JOIN units u ON u.id = l.unit_id`

function toLive(r: LiveRow): UnitLive {
  return {
    unitId: r.unitId,
    unitNumber: r.unitNumber,
    kind: r.kind,
    observedAt: r.observedAt,
    latitude: r.latitude,
    longitude: r.longitude,
    place: r.place,
    speedKph: r.speedKph,
    odometerKm: r.odometerM != null ? Math.round(metresToKm(r.odometerM)) : null,
    engineHours: r.engineSeconds != null ? Math.round(r.engineSeconds / 3600) : null,
    fuelPercent: r.fuelPercent,
    engineState: r.engineState,
    ...parseFaults(r.faultCodes),
    offline: Date.now() - Date.parse(r.observedAt) > 24 * 3_600_000,
  }
}

/** "Flying J (Brandon, MB)" / "Brandon, MB" from a structured trip address. */
function tripPlace(a: { formattedAddress?: string; name?: string; pointOfInterest?: string; city?: string; state?: string } | undefined): string | null {
  if (!a) return null
  const city = [a.city, a.state].filter(Boolean).join(', ')
  if (a.pointOfInterest && city) return `${a.pointOfInterest} (${city})`
  return city || a.pointOfInterest || placeFromAddress(a.formattedAddress ?? a.name)
}

/** [from, to) split into ISO sub-windows of at most `step` ms. */
export function splitWindow(fromMs: number, toMs: number, step: number): [string, string][] {
  const out: [string, string][] = []
  for (let a = fromMs; a < toMs; a += step) out.push([new Date(a).toISOString(), new Date(Math.min(toMs, a + step)).toISOString()])
  return out
}

/** fault_codes json: {codes, lamp} (older rows: a plain array). */
function parseFaults(raw: string | null): { faultCodes: string[]; faultLamp: 'stop' | 'warning' | null } {
  if (!raw) return { faultCodes: [], faultLamp: null }
  const v = JSON.parse(raw) as string[] | { codes: string[]; lamp: 'stop' | 'warning' | null }
  return Array.isArray(v) ? { faultCodes: v, faultLamp: null } : { faultCodes: v.codes, faultLamp: v.lamp }
}

function totals(rows: { distance_m: number; fuel_consumed_ml: number | null; idle_ms: number | null; run_ms: number | null }[]): TelemetryTotals {
  const distanceM = rows.reduce((s, r) => s + r.distance_m, 0)
  const withFuel = rows.filter((r) => r.fuel_consumed_ml != null)
  const fuelMl = withFuel.reduce((s, r) => s + (r.fuel_consumed_ml ?? 0), 0)
  const idle = rows.reduce((s, r) => s + (r.idle_ms ?? 0), 0)
  const run = rows.reduce((s, r) => s + (r.run_ms ?? 0), 0)
  const fuelDistanceM = withFuel.reduce((s, r) => s + r.distance_m, 0)
  return {
    distanceKm: Math.round(metresToKm(distanceM)),
    fuelLitres: withFuel.length ? Math.round(mlToLitres(fuelMl)) : null,
    kmPerLitre: withFuel.length ? kmPerLitre(fuelDistanceM, fuelMl) : null,
    idleHours: run ? Math.round(msToHours(idle) * 10) / 10 : null,
    runHours: run ? Math.round(msToHours(run) * 10) / 10 : null,
    idleShare: run ? idle / run : null,
  }
}

function range(c: { req: { query: (k: string) => string | undefined } }) {
  const from = c.req.query('from') ?? ''
  const to = c.req.query('to') ?? ''
  return ISO_DAY.test(from) && ISO_DAY.test(to) && from <= to ? { from, to } : null
}

telematics.get('/fleet/live', async (c) => {
  const { results } = await c.env.DB.prepare(LIVE_SQL).all<LiveRow>()
  return c.json(results.map(toLive))
})

telematics.get('/fleet/telematics', async (c) => {
  const r = range(c)
  if (!r) return c.json({ error: 'from and to (YYYY-MM-DD) are required' }, 400)
  const { results } = await c.env.DB.prepare(
    `SELECT t.unit_id, u.unit_number, u.kind, t.distance_m, t.fuel_consumed_ml, t.idle_ms, t.run_ms
       FROM unit_telematics_daily t JOIN units u ON u.id = t.unit_id WHERE t.day BETWEEN ? AND ?`,
  )
    .bind(r.from, r.to)
    .all<{ unit_id: string; unit_number: string; kind: 'truck' | 'trailer'; distance_m: number; fuel_consumed_ml: number | null; idle_ms: number | null; run_ms: number | null }>()
  const byUnit = new Map<string, typeof results>()
  for (const row of results) byUnit.set(row.unit_id, [...(byUnit.get(row.unit_id) ?? []), row])
  const { results: jur } = await c.env.DB.prepare(
    `SELECT jurisdiction, SUM(total_m) AS m FROM unit_jurisdiction_monthly WHERE month BETWEEN ? AND ? GROUP BY jurisdiction ORDER BY m DESC`,
  )
    .bind(r.from.slice(0, 7), r.to.slice(0, 7))
    .all<{ jurisdiction: string; m: number }>()
  const jurisdictions = jur.map((j) => ({ jurisdiction: j.jurisdiction, country: countryOf(j.jurisdiction), km: Math.round(metresToKm(j.m)) }))
  const countries = (['CA', 'US', 'MX'] as const).map((country) => ({ country, km: jurisdictions.filter((j) => j.country === country).reduce((s, j) => s + j.km, 0) })).filter((x) => x.km > 0)
  const body: FleetTelematics = {
    available: results.length > 0,
    targetKmPerLitre: await fuelTargetKmPerL(c.env.DB),
    totals: totals(results),
    units: [...byUnit.entries()]
      .map(([unitId, rows]) => {
        const t = totals(rows)
        return { unit: { id: unitId, unitNumber: rows[0]!.unit_number, kind: rows[0]!.kind }, distanceKm: t.distanceKm, fuelLitres: t.fuelLitres, kmPerLitre: t.kmPerLitre, idleShare: t.idleShare }
      })
      .sort((a, b) => b.distanceKm - a.distanceKm),
    countries,
    jurisdictions,
  }
  return c.json(body)
})

telematics.get('/units/:id/telemetry', async (c) => {
  const r = range(c)
  if (!r) return c.json({ error: 'from and to (YYYY-MM-DD) are required' }, 400)
  const unitId = c.req.param('id')
  const db = c.env.DB
  const linked = await linkedUnit(db, unitId)
  const [daily, jur, drivers, engine, live] = await Promise.all([
    db
      .prepare(`SELECT day, distance_m, fuel_consumed_ml, idle_ms, run_ms FROM unit_telematics_daily WHERE unit_id = ? AND day BETWEEN ? AND ? ORDER BY day`)
      .bind(unitId, r.from, r.to)
      .all<{ day: string; distance_m: number; fuel_consumed_ml: number | null; idle_ms: number | null; run_ms: number | null }>(),
    db
      .prepare(`SELECT jurisdiction, SUM(total_m) AS m FROM unit_jurisdiction_monthly WHERE unit_id = ? AND month BETWEEN ? AND ? GROUP BY jurisdiction ORDER BY m DESC`)
      .bind(unitId, r.from.slice(0, 7), r.to.slice(0, 7))
      .all<{ jurisdiction: string; m: number }>(),
    db
      .prepare(
        `SELECT COALESCE(d.name, 'Unmatched Samsara driver') AS name, COUNT(DISTINCT substr(a.start_at, 1, 10)) AS days
           FROM driver_vehicle_assignments a LEFT JOIN drivers d ON d.id = a.driver_id
          WHERE a.unit_id = ? AND a.start_at <= ? AND (a.end_at IS NULL OR a.end_at >= ?) GROUP BY 1 ORDER BY days DESC`,
      )
      .bind(unitId, localDayBounds(r.to).end, localDayBounds(r.from).start)
      .all<{ name: string; days: number }>(),
    db.prepare(`SELECT value FROM meter_readings WHERE unit_id = ? AND meter_type = 'engine_hours' ORDER BY read_at DESC LIMIT 1`).bind(unitId).first<{ value: number }>(),
    db.prepare(`${LIVE_SQL} WHERE l.unit_id = ?`).bind(unitId).first<LiveRow>(),
  ])
  const body: UnitTelemetry = {
    unitId,
    from: r.from,
    to: r.to,
    linked: !!linked,
    totals: totals(daily.results),
    daily: daily.results.map((d) => ({
      day: d.day,
      distanceKm: Math.round(metresToKm(d.distance_m)),
      fuelLitres: d.fuel_consumed_ml != null ? Math.round(mlToLitres(d.fuel_consumed_ml)) : null,
      kmPerLitre: kmPerLitre(d.distance_m, d.fuel_consumed_ml),
      idleHours: d.idle_ms != null ? Math.round(msToHours(d.idle_ms) * 10) / 10 : null,
    })),
    jurisdictions: jur.results.map((j) => ({ jurisdiction: j.jurisdiction, country: countryOf(j.jurisdiction), km: Math.round(metresToKm(j.m)) })),
    drivers: drivers.results,
    engineHours: engine?.value ?? null,
    live: live ? toLive(live) : null,
    targetKmPerLitre: await fuelTargetKmPerL(c.env.DB),
  }
  return c.json(body)
})

/** Route for a unit, pulled from Samsara on demand (never stored). Past windows are cached at the edge. */
telematics.get('/units/:id/route', async (c) => {
  const from = c.req.query('from') ?? ''
  const to = c.req.query('to') ?? ''
  const fromMs = Date.parse(from)
  const toMs = Date.parse(to)
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) return c.json({ error: 'from and to (ISO timestamps) are required' }, 400)
  if (toMs - fromMs > 7 * 86_400_000) return c.json({ error: 'Pick 7 days or less for a route.' }, 400)
  const unitId = c.req.param('id')
  const unit = await linkedUnit(c.env.DB, unitId)
  if (!unit) return c.json({ error: 'This unit is not linked to a Samsara vehicle yet (Settings → Samsara).' }, 404)

  // Past windows never change (cache a week). Windows ending "now" change slowly: cache 2 minutes, which also
  // makes the Route-tab hover prefetch and the click share one Samsara pull.
  const settled = toMs < Date.now() - 3_600_000
  const cacheKey = new Request(`https://route-cache.internal/${unit.samsaraVehicleId}/${from}/${to}`)
  const cache = (globalThis as { caches?: { default: Cache } }).caches?.default
  if (cache) {
    const hit = await cache.match(cacheKey)
    if (hit) return c.json({ ...((await hit.json()) as UnitRoute), unitId })
  }

  // Samsara pages are cursor-sequential, so one long window is slow. Split it into one request per day and run
  // those in parallel; results are concatenated in time order.
  const samsara = samsaraFromEnv(c.env)
  const chunks = splitWindow(fromMs, toMs, 86_400_000)
  const [locChunks, trips, statChunks] = await Promise.all([
    Promise.all(chunks.map(([a, b]) => samsara.locationsHistory([unit.samsaraVehicleId], a, b))),
    samsara.trips([unit.samsaraVehicleId], from, to),
    Promise.all(chunks.map(([a, b]) => samsara.statsHistory([unit.samsaraVehicleId], ['fuelPercents', 'obdOdometerMeters'], a, b))),
  ])
  const raw: Point[] = locChunks.flatMap((rows) => (rows[0]?.locations ?? []).map((l) => ({ t: l.time, lat: l.latitude, lon: l.longitude })))
  const fuelRows = [
    {
      fuelPercents: statChunks.flatMap((rows) => rows[0]?.fuelPercents ?? []),
      obdOdometerMeters: statChunks.flatMap((rows) => rows[0]?.obdOdometerMeters ?? []),
    },
  ]
  let line = simplify(raw, 40)
  if (line.length > 4000) line = simplify(raw, 150)

  // Fuel-ups: level rises of ≥10 points within 45 minutes.
  const levels = fuelRows[0]?.fuelPercents ?? []
  const fuelUps: RouteFuelUp[] = []
  for (let i = 0; i < levels.length; i++) {
    const a = levels[i]!
    const j = levels.findIndex((b, k) => k > i && Date.parse(b.time) - Date.parse(a.time) <= 45 * 60_000 && b.value - a.value >= 10)
    if (j < 0) continue
    let top = j
    while (top + 1 < levels.length && levels[top + 1]!.value >= levels[top]!.value && Date.parse(levels[top + 1]!.time) - Date.parse(a.time) <= 60 * 60_000) top++
    const at = levels[top]!.time
    const near = raw.reduce<Point | null>((best, p) => (!best || Math.abs(Date.parse(p.t) - Date.parse(at)) < Math.abs(Date.parse(best.t) - Date.parse(at)) ? p : best), null)
    fuelUps.push({ at, lat: near?.lat ?? null, lon: near?.lon ?? null, fromPercent: a.value, toPercent: levels[top]!.value, litres: unit.tankLitres ? Math.round(((levels[top]!.value - a.value) / 100) * unit.tankLitres) : null, flag: null })
    i = top
  }
  const odo = fuelRows[0]?.obdOdometerMeters ?? []
  const body: UnitRoute = {
    unitId,
    from,
    to,
    line: line.map((p) => [Math.round(p.lon * 1e5) / 1e5, Math.round(p.lat * 1e5) / 1e5]),
    trips: trips.map((t) => ({
      start: t.tripStartTime,
      end: t.tripEndTime ?? null,
      startPlace: tripPlace(t.startLocation?.address),
      endPlace: tripPlace(t.endLocation?.address),
      startLat: t.startLocation?.latitude ?? null,
      startLon: t.startLocation?.longitude ?? null,
      endLat: t.endLocation?.latitude ?? null,
      endLon: t.endLocation?.longitude ?? null,
      distanceKm: t.finalDistanceMeters != null ? Math.round(metresToKm(t.finalDistanceMeters)) : null,
    })),
    stops: detectStops(raw),
    fuelUps,
    distanceKm: odo.length > 1 ? Math.round(metresToKm(odo[odo.length - 1]!.value - odo[0]!.value)) : null,
    pointsRaw: raw.length,
  }
  if (cache) c.executionCtx.waitUntil(cache.put(cacheKey, new Response(JSON.stringify(body), { headers: { 'Cache-Control': settled ? 'max-age=604800' : 'max-age=120' } })))
  return c.json(body)
})
