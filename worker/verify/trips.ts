// Samsara checks for one trip envelope and the fuel purchases on it. Runs from the Samsara Queue (one message per trip), so a
// trip sheet being read, edited, or a fuel file landing never waits on Samsara. The shared rules (worker/verify/rules.ts) judge;
// this builds the claims, keeps the trip's Samsara distance, and writes flags with the screen field in their evidence.
import { tripKm } from '../../shared/tripModel'
import { attachFuelToTrip } from '../fuelPurchases/attach'
import { stationPin } from '../fuelPurchases/stations'
import { changeStmt } from '../lib/changes'
import { loadTripRows } from '../trips/repo'
import { verifyClaims } from './rules'
import { writeFindings } from './run'
import type { Claim, EvidenceProvider, Finding } from './types'

const MAX_NEW_PINS = 25

export async function verifyTripAndFuel(env: Pick<Env, 'DB' | 'ORS_API_KEY'>, ev: EvidenceProvider, tripId: string, opts: { fetch?: typeof fetch } = {}) {
  const db = env.DB
  const [t] = await loadTripRows(db, 'WHERE t.id = ?', [tripId])
  if (!t) return { trip: 0, fuel: 0 }

  // ---- the envelope: odometer bands (date-only paper), the driver, and distance against Samsara's daily totals
  const findings: Finding[] = []
  let samsaraKm: number | null = null
  if (t.unitId) {
    const driver = t.drivers[0]
    const name = driver?.id ? (await db.prepare(`SELECT name FROM drivers WHERE id = ?`).bind(driver.id).first<{ name: string }>())?.name : driver?.read
    const claim: Claim = {
      kind: 'trip',
      unitId: t.unitId,
      start: `${t.startDate}T12:00:00.000Z`,
      end: `${t.endDate}T12:00:00.000Z`,
      precision: 'day',
      startKm: t.odometerStartKm ?? undefined,
      endKm: t.odometerEndKm ?? undefined,
      driverName: name || undefined,
      fields: { startKm: 'odometerStartKm', endKm: 'odometerEndKm', driver: 'drivers.0.name' },
    }
    findings.push(...(await verifyClaims([claim], ev)))
    const day = await db
      .prepare(`SELECT SUM(distance_m) AS m, COUNT(*) AS n FROM unit_telematics_daily WHERE unit_id = ? AND day BETWEEN ? AND ?`)
      .bind(t.unitId, t.startDate, t.endDate)
      .first<{ m: number | null; n: number }>()
    if (day && day.n > 0 && day.m != null) {
      samsaraKm = Math.round(day.m / 100) / 10
      const sheet = tripKm(t)
      if (sheet != null && samsaraKm > 0 && Math.abs(sheet - samsaraKm) > Math.max(50, samsaraKm * 0.03))
        findings.push({ field: 'odometerEndKm', rule: 'trip_distance_mismatch', severity: 'warning', detail: `Sheet distance ${Math.round(sheet).toLocaleString('en-CA')} km; Samsara ${Math.round(samsaraKm).toLocaleString('en-CA')} km for the same days.`, evidence: { sheetKm: sheet, samsaraKm } })
    }
  }

  // ---- the fuel purchases attached to this trip, bought on the truck (a trailer has no ELD to check against)
  const { results: purchases } = await db
    .prepare(
      `SELECT p.id, p.purchased_at AS at, p.litres, p.station, p.city, p.region, p.country, p.check_status AS status
         FROM fuel_purchases p JOIN units u ON u.id = p.unit_id WHERE p.trip_id = ? AND u.kind = 'truck' AND p.kind IN ('diesel', 'def')`,
    )
    .bind(tripId)
    .all<{ id: string; at: string; litres: number; station: string; city: string; region: string; country: 'CA' | 'US'; status: string | null }>()
  let fuelFindings = 0
  let tankUnknown = false
  let pins = 0
  const far = new Set<string>()
  for (const p of purchases) {
    if (!t.unitId) break
    const cached = await db.prepare(`SELECT 1 AS x FROM fuel_stations WHERE key = ?`).bind([p.station, p.city, p.region].map((x) => x.trim().toLowerCase().replace(/\s+/g, ' ')).join('|')).first()
    if (!cached && pins >= MAX_NEW_PINS) continue
    if (!cached) pins++
    const pin = await stationPin(db, p, { fetch: opts.fetch, orsKey: env.ORS_API_KEY })
    const found = await verifyClaims([{ kind: 'fuel', unitId: t.unitId, at: p.at, litres: p.litres, station: pin, region: p.region, fields: { litres: 'litres', location: 'station' } }], ev)
    // One note on the trip instead of one per purchase when the tank size is simply not set yet.
    if (found.some((f) => f.rule === 'fuel_tank_unknown')) tankUnknown = true
    const mine = found.filter((f) => f.rule !== 'fuel_tank_unknown')
    if (mine.some((f) => f.rule === 'fuel_location_mismatch')) far.add(p.id)
    fuelFindings += mine.filter((f) => f.severity !== 'info').length
    await writeFindings(db, 'fuel_purchases', p.id, mine)
  }
  if (tankUnknown && t.unitId)
    findings.push({ field: 'fuel', rule: 'fuel_tank_unknown', severity: 'info', detail: 'The truck’s tank size is not set, so fuel litres could not be checked against the tank level. Set it on the truck page.', evidence: { unitId: t.unitId } })

  await writeFindings(db, 'trips', tripId, findings)
  const stmts: D1PreparedStatement[] = [db.prepare(`UPDATE trips SET samsara_km = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`).bind(samsaraKm, tripId)]
  for (const p of purchases) {
    if (far.has(p.id)) stmts.push(db.prepare(`UPDATE fuel_purchases SET check_status = 'far_from_truck' WHERE id = ?`).bind(p.id))
    else if (p.status === 'far_from_truck') stmts.push(db.prepare(`UPDATE fuel_purchases SET check_status = NULL WHERE id = ?`).bind(p.id)) // cleared: the matcher sets the right answer below
  }
  await db.batch([...stmts, changeStmt(db, 'trips', tripId), changeStmt(db, 'fuel'), changeStmt(db, 'flags', tripId)])
  if (purchases.some((p) => p.status === 'far_from_truck' && !far.has(p.id))) await attachFuelToTrip(db, tripId)
  return { trip: findings.filter((f) => f.severity !== 'info').length, fuel: fuelFindings }
}
