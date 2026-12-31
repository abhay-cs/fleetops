// Unit conversion and small helpers, in code (never in a model).
import { KM_PER_MILE } from '../../shared/units'

export { KM_PER_MILE, LITRES_PER_US_GALLON } from '../../shared/units'

export const metresToKm = (m: number) => m / 1000
export const mlToLitres = (ml: number) => ml / 1000
export const msToHours = (ms: number) => ms / 3_600_000
export const mphToKph = (mph: number) => mph * KM_PER_MILE

/** km per litre; null when there is no fuel burned to divide by. */
export function kmPerLitre(distanceM: number, fuelMl: number | null | undefined): number | null {
  if (!fuelMl || fuelMl <= 0) return null
  return metresToKm(distanceM) / mlToLitres(fuelMl)
}

/** Great-circle distance in metres. */
export function haversineM(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const R = 6_371_000
  const toRad = (d: number) => (d * Math.PI) / 180
  const dLat = toRad(b.lat - a.lat)
  const dLon = toRad(b.lon - a.lon)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** Active diagnostic codes from Samsara's faultCodes value (J1939 and OBD-II shapes), as short labels. */
export function extractFaultCodes(value: unknown): string[] {
  const out = new Set<string>()
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk)
    if (!v || typeof v !== 'object') return
    const o = v as Record<string, unknown>
    if (typeof o.spnId === 'number') out.add(`SPN ${o.spnId}${typeof o.fmiId === 'number' ? ` FMI ${o.fmiId}` : ''}`)
    else if (typeof o.dtcShortCode === 'string') out.add(o.dtcShortCode)
    for (const [k, child] of Object.entries(o)) if (k !== 'time') walk(child)
  }
  walk(value)
  return [...out].sort()
}

export type FaultLamp = 'stop' | 'warning' | null

/** Dash lamp state from J1939 checkEngineLights: stop beats warning/protect. */
export function faultLamp(value: unknown): FaultLamp {
  const lamps = (value as { j1939?: { checkEngineLights?: Record<string, unknown> } } | undefined)?.j1939?.checkEngineLights
  if (!lamps) return null
  if (lamps.stopIsOn === true) return 'stop'
  if (lamps.warningIsOn === true || lamps.protectIsOn === true) return 'warning'
  return null
}
