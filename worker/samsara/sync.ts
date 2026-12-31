// Samsara → D1 sync jobs. Each job is idempotent (upserts on natural keys) and logged in samsara_sync_runs.
import { recordChanges, type ChangeTopic } from '../lib/changes'
import { uuidv7 } from '../lib/ids'
import { addDays, daysBetween, localDay, localDayBounds, MONTH_NAMES } from '../lib/time'
import type { SamsaraClient } from './client'
import { extractFaultCodes, faultLamp, mphToKph } from './convert'
import { linkedUnits, placeFromAddress } from './links'
import { normPlate, normVin, proposeMatches, type UnitForMatch } from './match'

export type SyncJob = 'matches' | 'snapshot' | 'daily_meters' | 'fuel_energy' | 'ifta' | 'assignments' | 'backfill_month'

/** D1 statements go out in chunks (D1 caps statements per batch and bound params per statement). */
async function batch(db: D1Database, stmts: D1PreparedStatement[]) {
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50))
}

/** Which screens each job's data feeds (live updates). */
const JOB_TOPICS: Record<SyncJob, ChangeTopic[]> = {
  matches: ['samsara'],
  snapshot: ['live'],
  daily_meters: ['telematics'],
  fuel_energy: ['telematics'],
  ifta: ['telematics'],
  assignments: ['telematics'],
  backfill_month: ['telematics'],
}

export async function logged<T extends number>(db: D1Database, job: SyncJob, window: { from?: string; to?: string }, fn: () => Promise<T>): Promise<T> {
  const id = uuidv7()
  await db.prepare(`INSERT INTO samsara_sync_runs (id, job, window_from, window_to, status) VALUES (?, ?, ?, ?, 'running')`).bind(id, job, window.from ?? null, window.to ?? null).run()
  try {
    const rows = await fn()
    await db.prepare(`UPDATE samsara_sync_runs SET status = 'ok', rows = ?, finished_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`).bind(rows, id).run()
    if (rows > 0) await recordChanges(db, JOB_TOPICS[job])
    return rows
  } catch (err) {
    await db.prepare(`UPDATE samsara_sync_runs SET status = 'error', error = ?, finished_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`).bind(String(err).slice(0, 500), id).run()
    throw err
  }
}

/** Refresh match proposals for every Samsara vehicle. Confirmed/skipped decisions are kept. */
export async function syncMatches(db: D1Database, samsara: SamsaraClient): Promise<number> {
  const vehicles = await samsara.vehicles()
  const { results: unitRows } = await db
    .prepare(
      `SELECT u.id, u.unit_number AS unitNumber, u.vin, u.plate, u.samsara_vehicle_id AS samsaraVehicleId, u.active_to IS NULL AS active,
              (SELECT json_group_array(alias) FROM unit_aliases a WHERE a.unit_id = u.id) AS aliases
         FROM units u`,
    )
    .all<Omit<UnitForMatch, 'aliases' | 'active'> & { aliases: string; active: number }>()
  const units: UnitForMatch[] = unitRows.map((u) => ({ ...u, aliases: JSON.parse(u.aliases || '[]') as string[], active: !!u.active }))
  const proposals = proposeMatches(vehicles, units)
  const stmts = vehicles.map((v, i) => {
    const p = proposals[i]!
    return db
      .prepare(
        `INSERT INTO samsara_vehicle_matches (samsara_vehicle_id, samsara_name, vin, plate, make, model, model_year, proposed_unit_id, match_rule, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (samsara_vehicle_id) DO UPDATE SET samsara_name = excluded.samsara_name, vin = excluded.vin, plate = excluded.plate,
           make = excluded.make, model = excluded.model, model_year = excluded.model_year, seen_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
           proposed_unit_id = CASE WHEN samsara_vehicle_matches.status = 'pending' THEN excluded.proposed_unit_id ELSE samsara_vehicle_matches.proposed_unit_id END,
           match_rule = CASE WHEN samsara_vehicle_matches.status = 'pending' THEN excluded.match_rule ELSE samsara_vehicle_matches.match_rule END`,
      )
      .bind(
        v.id,
        v.name ?? null,
        normVin(v.vin) || null,
        normPlate(v.licensePlate) || null,
        v.make ?? null,
        v.model ?? null,
        v.year ? Number(v.year) || null : null,
        p.unitId,
        p.rule,
        p.rule === 'linked' ? 'confirmed' : 'pending',
      )
  })
  await batch(db, stmts)
  return vehicles.length
}

/** Latest position / odometer / engine / fuel / faults for linked units → unit_live. */
export async function syncSnapshot(db: D1Database, samsara: SamsaraClient): Promise<number> {
  const units = await linkedUnits(db)
  if (!units.length) return 0
  const byVehicle = new Map(units.map((u) => [u.samsaraVehicleId, u]))
  const [a, b, c] = await Promise.all([
    samsara.latestStats(['gps', 'obdOdometerMeters', 'gpsDistanceMeters']),
    samsara.latestStats(['obdEngineSeconds', 'fuelPercents', 'engineStates']),
    samsara.latestStats(['faultCodes']),
  ])
  const merged = new Map<string, Record<string, unknown>>()
  for (const row of [...a, ...b, ...c]) merged.set(row.id, { ...merged.get(row.id), ...row })

  const stmts: D1PreparedStatement[] = []
  for (const [vehicleId, s] of merged) {
    const unit = byVehicle.get(vehicleId)
    if (!unit) continue
    const gps = s.gps as { time: string; latitude: number; longitude: number; headingDegrees?: number; speedMilesPerHour?: number; reverseGeo?: { formattedLocation?: string } } | undefined
    const obd = s.obdOdometerMeters as { time: string; value: number } | undefined
    const gpsDist = s.gpsDistanceMeters as { time: string; value: number } | undefined
    const eng = s.obdEngineSeconds as { time: string; value: number } | undefined
    const fuel = s.fuelPercents as { time: string; value: number } | undefined
    const state = s.engineStates as { time: string; value: string } | undefined
    const times = [gps?.time, obd?.time, eng?.time, fuel?.time, state?.time].filter(Boolean) as string[]
    if (!times.length) continue
    stmts.push(
      db
        .prepare(
          `INSERT INTO unit_live (unit_id, observed_at, latitude, longitude, heading_deg, speed_kph, place, odometer_m, odometer_source, engine_seconds, fuel_percent, engine_state, fault_codes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (unit_id) DO UPDATE SET observed_at = excluded.observed_at, latitude = excluded.latitude, longitude = excluded.longitude,
             heading_deg = excluded.heading_deg, speed_kph = excluded.speed_kph, place = excluded.place, odometer_m = excluded.odometer_m,
             odometer_source = excluded.odometer_source, engine_seconds = excluded.engine_seconds, fuel_percent = excluded.fuel_percent,
             engine_state = excluded.engine_state, fault_codes = excluded.fault_codes, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
        )
        .bind(
          unit.unitId,
          times.sort().at(-1)!,
          gps?.latitude ?? null,
          gps?.longitude ?? null,
          gps?.headingDegrees ?? null,
          gps?.speedMilesPerHour != null ? Math.round(mphToKph(gps.speedMilesPerHour)) : null,
          placeFromAddress(gps?.reverseGeo?.formattedLocation),
          obd ? Math.round(obd.value) : gpsDist ? Math.round(gpsDist.value) : null,
          obd ? 'obd' : gpsDist ? 'gps_distance' : null,
          eng ? Math.round(eng.value) : null,
          fuel?.value ?? null,
          state?.value ?? null,
          JSON.stringify({ codes: s.faultCodes ? extractFaultCodes(s.faultCodes) : [], lamp: faultLamp(s.faultCodes) }),
        ),
    )
  }
  await batch(db, stmts)
  return stmts.length
}

/** First and last odometer / engine-seconds reading of a Winnipeg day → meter_readings (gives the day's band). */
export async function syncDailyMeters(db: D1Database, samsara: SamsaraClient, day: string): Promise<number> {
  const units = await linkedUnits(db)
  if (!units.length) return 0
  const byVehicle = new Map(units.map((u) => [u.samsaraVehicleId, u]))
  const { start, end } = localDayBounds(day)
  const stmts: D1PreparedStatement[] = []
  for (let i = 0; i < units.length; i += 50) {
    const ids = units.slice(i, i + 50).map((u) => u.samsaraVehicleId)
    const rows = await samsara.statsHistory(ids, ['obdOdometerMeters', 'gpsDistanceMeters', 'obdEngineSeconds'], start, end)
    for (const r of rows) {
      const unit = byVehicle.get(r.id)
      if (!unit) continue
      const odo = r.obdOdometerMeters?.length ? { series: r.obdOdometerMeters, source: 'samsara' } : r.gpsDistanceMeters?.length ? { series: r.gpsDistanceMeters, source: 'samsara_gps_distance' } : null
      const push = (type: string, unitLabel: string, source: string, p: { time: string; value: number }, scale: number) =>
        stmts.push(
          db
            .prepare(`INSERT OR IGNORE INTO meter_readings (id, unit_id, meter_type, value, unit, read_at, source) VALUES (?, ?, ?, ?, ?, ?, ?)`)
            .bind(`${unit.unitId}:${type}:${p.time}`, unit.unitId, type, Math.round((p.value / scale) * 10) / 10, unitLabel, p.time, source),
        )
      if (odo) {
        push('odometer', 'km', odo.source, odo.series[0]!, 1000)
        if (odo.series.length > 1) push('odometer', 'km', odo.source, odo.series[odo.series.length - 1]!, 1000)
      }
      const eng = r.obdEngineSeconds
      if (eng?.length) push('engine_hours', 'hours', 'samsara', eng[eng.length - 1]!, 3600)
    }
  }
  await batch(db, stmts)
  return stmts.length
}

/** Fuel & energy report, one call per day (the report aggregates over its range). */
export async function syncFuelEnergy(db: D1Database, samsara: SamsaraClient, days: string[]): Promise<number> {
  const units = await linkedUnits(db)
  if (!units.length) return 0
  const byVehicle = new Map(units.map((u) => [u.samsaraVehicleId, u]))
  const stmts: D1PreparedStatement[] = []
  for (const day of days) {
    const reports = await samsara.fuelEnergy(day, day)
    for (const r of reports) {
      const unit = byVehicle.get(r.vehicle.id)
      if (!unit) continue
      stmts.push(
        db
          .prepare(
            `INSERT INTO unit_telematics_daily (unit_id, day, distance_m, fuel_consumed_ml, idle_ms, run_ms) VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT (unit_id, day) DO UPDATE SET distance_m = excluded.distance_m, fuel_consumed_ml = excluded.fuel_consumed_ml,
               idle_ms = excluded.idle_ms, run_ms = excluded.run_ms, synced_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
          )
          .bind(
            unit.unitId,
            day,
            Math.round(r.distanceTraveledMeters ?? 0),
            r.fuelConsumedMl != null ? Math.round(r.fuelConsumedMl) : null,
            r.engineIdleTimeDurationMs ?? null,
            r.engineRunTimeDurationMs ?? null,
          ),
      )
    }
  }
  await batch(db, stmts)
  return stmts.length
}

/** IFTA vehicle report → km per jurisdiction per month (cross-border split). */
export async function syncIfta(db: D1Database, samsara: SamsaraClient, month: string): Promise<number> {
  const units = await linkedUnits(db)
  if (!units.length) return 0
  const byVehicle = new Map(units.map((u) => [u.samsaraVehicleId, u]))
  const [y, m] = month.split('-').map(Number)
  const reports = await samsara.iftaVehicle(y!, MONTH_NAMES[m! - 1]!)
  const stmts: D1PreparedStatement[] = []
  for (const r of reports) {
    const unit = byVehicle.get(r.vehicle.id)
    if (!unit) continue
    for (const j of r.jurisdictions ?? []) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO unit_jurisdiction_monthly (unit_id, month, jurisdiction, total_m, taxable_m) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT (unit_id, month, jurisdiction) DO UPDATE SET total_m = excluded.total_m, taxable_m = excluded.taxable_m,
               synced_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
          )
          .bind(unit.unitId, month, j.jurisdiction.toUpperCase(), Math.round(j.totalMeters ?? 0), Math.round(j.taxableMeters ?? 0)),
      )
    }
  }
  await batch(db, stmts)
  return stmts.length
}

/** Who drove which unit. Drivers link by samsara_driver_id, or by exact name when exactly one driver matches. */
export async function syncAssignments(db: D1Database, samsara: SamsaraClient, from: string, to: string): Promise<number> {
  const units = await linkedUnits(db)
  if (!units.length) return 0
  const byVehicle = new Map(units.map((u) => [u.samsaraVehicleId, u]))
  const rows = await samsara.driverAssignments(from, to, units.map((u) => u.samsaraVehicleId))
  const { results: drivers } = await db.prepare(`SELECT id, lower(trim(name)) AS name, samsara_driver_id AS sid FROM drivers`).all<{ id: string; name: string; sid: string | null }>()
  const stmts: D1PreparedStatement[] = []
  for (const a of rows) {
    const unit = byVehicle.get(a.vehicle.id)
    if (!unit) continue
    let driver = drivers.find((d) => d.sid === a.driver.id)
    if (!driver && a.driver.name) {
      const byName = drivers.filter((d) => d.name === a.driver.name!.toLowerCase().trim() && !d.sid)
      if (byName.length === 1) {
        driver = byName[0]!
        driver.sid = a.driver.id
        stmts.push(db.prepare(`UPDATE drivers SET samsara_driver_id = ? WHERE id = ? AND samsara_driver_id IS NULL`).bind(a.driver.id, driver.id))
      }
    }
    stmts.push(
      db
        .prepare(
          `INSERT INTO driver_vehicle_assignments (id, unit_id, driver_id, samsara_driver_id, start_at, end_at) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (unit_id, samsara_driver_id, start_at) DO UPDATE SET end_at = excluded.end_at, driver_id = excluded.driver_id`,
        )
        .bind(uuidv7(), unit.unitId, driver?.id ?? null, a.driver.id, a.startTime, a.endTime ?? null),
    )
  }
  await batch(db, stmts)
  return rows.length
}

/** Nightly: yesterday's meters, the last 5 days of fuel & energy (72 h settle), assignments; IFTA on the 5th. */
export async function runDaily(env: Env, samsara: SamsaraClient, now = Date.now()) {
  const db = env.DB
  const today = localDay(now)
  const yesterday = addDays(today, -1)
  await logged(db, 'matches', {}, () => syncMatches(db, samsara))
  await logged(db, 'daily_meters', { from: yesterday, to: yesterday }, () => syncDailyMeters(db, samsara, yesterday))
  const feDays = daysBetween(addDays(today, -5), yesterday)
  await logged(db, 'fuel_energy', { from: feDays[0], to: yesterday }, () => syncFuelEnergy(db, samsara, feDays))
  const { start } = localDayBounds(addDays(today, -2))
  await logged(db, 'assignments', { from: start, to: new Date(now).toISOString() }, () => syncAssignments(db, samsara, start, new Date(now).toISOString()))
  if (today.endsWith('-05')) {
    const prev = addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7)
    await logged(db, 'ifta', { from: prev, to: prev }, () => syncIfta(db, samsara, prev))
  }
}

/** Queue work item: one calendar month of history for all linked units. */
export interface BackfillMessage {
  job: 'backfill_month'
  month: string // YYYY-MM
}

export async function runBackfillMonth(env: Env, samsara: SamsaraClient, month: string, now = Date.now()) {
  const db = env.DB
  const yesterday = addDays(localDay(now), -1)
  const first = `${month}-01`
  const last = addDays(addDays(`${month}-28`, 4).slice(0, 7) + '-01', -1)
  const days = daysBetween(first, last < yesterday ? last : yesterday)
  if (!days.length) return 0
  return logged(db, 'backfill_month', { from: days[0], to: days[days.length - 1] }, async () => {
    let n = 0
    for (const d of days) n += await syncDailyMeters(db, samsara, d)
    n += await syncFuelEnergy(db, samsara, days)
    n += await syncIfta(db, samsara, month)
    n += await syncAssignments(db, samsara, localDayBounds(days[0]!).start, localDayBounds(days[days.length - 1]!).end)
    return n
  })
}
