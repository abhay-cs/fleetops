// How unit details read on screen (Units list and unit page). Display only: stored values stay as typed.
import type { Unit } from '@shared/types'
import { vinProblem, vinYearProblem } from '@shared/unitImport'

export const OWNERSHIP = { owned: 'Owned', leased: 'Leased', owner_operator: 'Owner-operator' } as const

/** Province / state written out in the unit list ("MANITOBA") → its two-letter code; anything else as written. */
const REGION: Record<string, string> = {
  manitoba: 'MB', saskatchewan: 'SK', alberta: 'AB', 'british columbia': 'BC', ontario: 'ON', quebec: 'QC',
  'north dakota': 'ND', 'south dakota': 'SD', minnesota: 'MN', montana: 'MT',
}
export const region = (p: string | null) => (p ? (REGION[p.trim().toLowerCase()] ?? p) : null)

/** "FREIGHTLINER CASCADIA" / "reefer" → "Freightliner Cascadia" / "Reefer"; mixed case stays as typed. */
export const titleCase = (s: string | null) => (s && (s === s.toUpperCase() || s === s.toLowerCase()) ? s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()) : s)

/** What is wrong with the unit's VIN (length, check digit, model year), or null. */
export const vinNote = (u: Pick<Unit, 'vin' | 'modelYear'>) => (u.vin ? (vinProblem(u.vin) ?? vinYearProblem(u.vin, u.modelYear)) : null)
