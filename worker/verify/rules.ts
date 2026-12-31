// Plausibility rules against Samsara evidence. Pure given an EvidenceProvider; all maths in code.
// Missing evidence is reported as an info finding, never silently passed.
import { haversineM, KM_PER_MILE, LITRES_PER_US_GALLON } from '../samsara/convert'
import type { Claim, EvidenceProvider, Finding } from './types'

/** Slack around Samsara's readings: paper odometers are rounded and ECU/dash can differ a little. */
export const odometerSlackKm = (km: number) => Math.max(150, km * 0.0005)
export const TIME_WINDOW_HOURS = 2
export const FUEL_VOLUME_TOLERANCE = 0.15
export const FUEL_STATION_RADIUS_M = 2_000

const fmtKm = (km: number) => `${Math.round(km).toLocaleString('en-CA')} km`
const near = (a: number, b: number, rel: number) => Math.abs(a - b) <= Math.abs(b) * rel
const iso = (ms: number) => new Date(ms).toISOString()

/** Two adjacent digits swapped (e.g. 512340 vs 521340). */
export function isTransposition(a: number, b: number): boolean {
  const x = String(Math.round(a))
  const y = String(Math.round(b))
  if (x.length !== y.length || x === y) return false
  const diff = [...x].map((c, i) => (c !== y[i] ? i : -1)).filter((i) => i >= 0)
  return diff.length === 2 && diff[1] === diff[0]! + 1 && x[diff[0]!] === y[diff[1]!] && x[diff[1]!] === y[diff[0]!]
}

/** Window a claim's odometer should fall in: the whole day for date-only paper, ±2 h for timed claims. */
function claimWindow(c: { at: string; precision: 'day' | 'time' }) {
  const t = Date.parse(c.at)
  if (c.precision === 'time') return { from: iso(t - TIME_WINDOW_HOURS * 3_600_000), to: iso(t + TIME_WINDOW_HOURS * 3_600_000) }
  const day = c.at.slice(0, 10)
  // local business day, padded 6 h each side to cover the Winnipeg/UTC offset
  return { from: iso(Date.parse(`${day}T00:00:00Z`) - 6 * 3_600_000), to: iso(Date.parse(`${day}T23:59:59Z`) + 12 * 3_600_000) }
}

function inBand(km: number, band: { min: number; max: number }) {
  const slack = odometerSlackKm(band.max)
  return km >= band.min - slack && km <= band.max + slack
}

export async function checkOdometer(c: Extract<Claim, { kind: 'odometer' }>, ev: EvidenceProvider): Promise<Finding[]> {
  const w = claimWindow(c)
  const readings = await ev.odometerSeries(c.unitId, w.from, w.to)
  if (!readings.length)
    return [{ field: c.field, rule: 'samsara_no_data', severity: 'info', detail: 'No Samsara odometer for this unit around this date, so it could not be checked.', evidence: { at: c.at, window: w } }]
  const band = { min: Math.min(...readings.map((r) => r.km)), max: Math.max(...readings.map((r) => r.km)) }
  const evidence = { claimedKm: c.km, samsaraMinKm: Math.round(band.min), samsaraMaxKm: Math.round(band.max), from: readings[0]!.at, to: readings[readings.length - 1]!.at, source: readings[0]!.source }
  if (inBand(c.km, band)) return []

  const range = band.max - band.min < 1 ? fmtKm(band.min) : `${fmtKm(band.min)}–${fmtKm(band.max)}`
  const samsaraSays = `Samsara read ${range} ${c.precision === 'day' ? `on ${c.at.slice(0, 10)}` : `around ${c.at.slice(0, 16).replace('T', ' ')}`}`
  const mid = (band.min + band.max) / 2
  if (inBand(c.km * KM_PER_MILE, band))
    return [{ field: c.field, rule: 'odometer_in_miles', severity: 'warning', detail: `${fmtKm(c.km)} looks like miles. ${samsaraSays} (≈ ${Math.round(mid / KM_PER_MILE).toLocaleString('en-CA')} mi).`, evidence }]
  if (inBand(c.km * 10, band) || inBand(c.km / 10, band) || isTransposition(c.km, Math.round(mid / 1000) * 1000) || readings.some((r) => isTransposition(c.km, r.km)))
    return [{ field: c.field, rule: 'odometer_digit_error', severity: 'error', detail: `Looks like a missing, extra or swapped digit. ${samsaraSays}.`, evidence }]

  // Right number, wrong day? Look ±7 days.
  const t = Date.parse(c.at)
  const week = await ev.odometerSeries(c.unitId, iso(t - 7 * 86_400_000), iso(t + 8 * 86_400_000))
  const match = week.find((r) => Math.abs(r.km - c.km) <= odometerSlackKm(r.km))
  if (match)
    return [{ field: c.field, rule: 'odometer_date_mismatch', severity: 'warning', detail: `This odometer matches Samsara on ${match.at.slice(0, 10)}, not ${c.at.slice(0, 10)}. Check the date.`, evidence: { ...evidence, matchedAt: match.at } }]

  const off = c.km < band.min ? band.min - c.km : c.km - band.max
  return [{ field: c.field, rule: 'odometer_mismatch_samsara', severity: 'error', detail: `${fmtKm(c.km)} is ${fmtKm(off)} off. ${samsaraSays}.`, evidence }]
}

export async function checkTrip(c: Extract<Claim, { kind: 'trip' }>, ev: EvidenceProvider): Promise<Finding[]> {
  const out: Finding[] = []
  const precision = c.precision ?? 'time'
  if (c.startKm != null && c.fields.startKm) out.push(...(await checkOdometer({ kind: 'odometer', field: c.fields.startKm, unitId: c.unitId, at: c.start, km: c.startKm, precision }, ev)))
  if (c.endKm != null && c.fields.endKm) out.push(...(await checkOdometer({ kind: 'odometer', field: c.fields.endKm, unitId: c.unitId, at: c.end, km: c.endKm, precision }, ev)))
  // Distance between two instants only means something with exact times; date-only paper is judged on the odometer bands above.
  if (precision === 'time' && c.startKm != null && c.endKm != null && c.fields.distance) {
    const [a, b] = await Promise.all([ev.odometerAt(c.unitId, c.start), ev.odometerAt(c.unitId, c.end)])
    if (a && b) {
      const sheet = c.endKm - c.startKm
      const samsara = b.km - a.km
      if (samsara > 0 && Math.abs(sheet - samsara) > Math.max(50, samsara * 0.03))
        out.push({ field: c.fields.distance, rule: 'trip_distance_mismatch', severity: 'warning', detail: `Sheet distance ${fmtKm(sheet)}; Samsara ${fmtKm(samsara)} for the same window.`, evidence: { sheetKm: sheet, samsaraKm: Math.round(samsara), from: a.at, to: b.at } })
    }
  }
  if (c.driverName && c.fields.driver) {
    const drivers = await ev.driversDuring(c.unitId, c.start, c.end)
    const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim()
    if (drivers.length && !drivers.some((d) => norm(d) === norm(c.driverName!)))
      out.push({ field: c.fields.driver, rule: 'driver_mismatch', severity: 'warning', detail: `Samsara shows ${drivers.join(', ')} driving this unit, not ${c.driverName}.`, evidence: { samsaraDrivers: drivers } })
  }
  return out
}

export async function checkFuel(c: Extract<Claim, { kind: 'fuel' }>, ev: EvidenceProvider): Promise<Finding[]> {
  const out: Finding[] = []
  const tank = await ev.tankLitres(c.unitId)
  if (tank && c.litres > tank * 1.05) {
    const asGallons = c.litres / LITRES_PER_US_GALLON
    out.push(
      asGallons <= tank * 1.05
        ? { field: c.fields.litres, rule: 'fuel_units_gallons', severity: 'warning', detail: `${c.litres} L is more than the ${tank} L tank, but ${Math.round(asGallons)} L would fit. It may have been converted from gallons when it was already litres.`, evidence: { litres: c.litres, tankLitres: tank, ifDividedByGallon: Math.round(asGallons) } }
        : { field: c.fields.litres, rule: 'fuel_over_capacity', severity: 'error', detail: `${c.litres} L is more than this unit's ${tank} L tank.`, evidence: { litres: c.litres, tankLitres: tank } },
    )
  }

  // Volume vs the fuel-level rise around the fill-up (−30 min … +60 min).
  const from = new Date(Date.parse(c.at) - 30 * 60_000).toISOString()
  const to = new Date(Date.parse(c.at) + 60 * 60_000).toISOString()
  const levels = await ev.fuelLevels(c.unitId, from, to)
  if (tank && levels.length >= 2) {
    const minBefore = Math.min(...levels.filter((l) => l.at <= c.at).map((l) => l.percent), levels[0]!.percent)
    const maxAfter = Math.max(...levels.filter((l) => l.at >= c.at).map((l) => l.percent), levels[levels.length - 1]!.percent)
    const addedL = Math.max(0, ((maxAfter - minBefore) / 100) * tank)
    const evidence = { litres: c.litres, samsaraAddedLitres: Math.round(addedL), levelBefore: minBefore, levelAfter: maxAfter, tankLitres: tank }
    if (addedL < 1)
      out.push({ field: c.fields.litres, rule: 'fuel_no_level_rise', severity: 'error', detail: `Samsara saw no fuel-level rise around ${c.at.slice(0, 16).replace('T', ' ')}. The fuel may not have gone into this unit.`, evidence })
    else if (!near(c.litres, addedL, FUEL_VOLUME_TOLERANCE) && !out.some((f) => f.rule === 'fuel_units_gallons'))
      out.push(
        near(c.litres * LITRES_PER_US_GALLON, addedL, FUEL_VOLUME_TOLERANCE)
          ? { field: c.fields.litres, rule: 'fuel_units_gallons', severity: 'warning', detail: `The tank rose by about ${Math.round(addedL)} L; ${c.litres} looks like US gallons.`, evidence }
          : { field: c.fields.litres, rule: 'fuel_volume_mismatch', severity: 'warning', detail: `The tank rose by about ${Math.round(addedL)} L (${Math.round(minBefore)}% → ${Math.round(maxAfter)}%), not ${c.litres} L.`, evidence },
      )
  } else if (!tank) {
    out.push({ field: c.fields.litres, rule: 'fuel_tank_unknown', severity: 'info', detail: 'Tank size unknown for this unit, so litres could not be checked against the fuel level.', evidence: {} })
  }

  // Location: was the truck at the station?
  if (c.fields.location) {
    const pos = await ev.positionAt(c.unitId, c.at)
    if (!pos) out.push({ field: c.fields.location, rule: 'samsara_no_data', severity: 'info', detail: 'No GPS position near the purchase time.', evidence: {} })
    else if (c.station) {
      const d = haversineM({ lat: pos.lat, lon: pos.lon }, { lat: c.station.lat, lon: c.station.lon })
      if (d > FUEL_STATION_RADIUS_M)
        out.push({ field: c.fields.location, rule: 'fuel_location_mismatch', severity: 'error', detail: `The truck was ${(d / 1000).toFixed(1)} km from ${c.station.label} at purchase time${pos.place ? ` (near ${pos.place})` : ''}. Check the card use.`, evidence: { distanceM: Math.round(d), truck: { lat: pos.lat, lon: pos.lon, at: pos.at }, station: c.station } })
    } else if (c.region && pos.region && c.region.toUpperCase() !== pos.region.toUpperCase()) {
      out.push({ field: c.fields.location, rule: 'fuel_region_mismatch', severity: 'warning', detail: `Purchase says ${c.region}; the truck was in ${pos.region}.`, evidence: { claimed: c.region, samsara: pos.region, at: pos.at } })
    }
  }
  return out
}

export async function verifyClaims(claims: Claim[], ev: EvidenceProvider): Promise<Finding[]> {
  const results = await Promise.all(
    claims.map((c) => (c.kind === 'odometer' ? checkOdometer(c, ev) : c.kind === 'trip' ? checkTrip(c, ev) : checkFuel(c, ev))),
  )
  return results.flat()
}

/** Rules owned by the verifier; re-verification replaces open flags with these rule names. */
export const VERIFIER_RULES = [
  'samsara_no_data',
  'odometer_in_miles',
  'odometer_digit_error',
  'odometer_date_mismatch',
  'odometer_mismatch_samsara',
  'trip_distance_mismatch',
  'driver_mismatch',
  'fuel_units_gallons',
  'fuel_over_capacity',
  'fuel_no_level_rise',
  'fuel_volume_mismatch',
  'fuel_tank_unknown',
  'fuel_location_mismatch',
  'fuel_region_mismatch',
] as const
