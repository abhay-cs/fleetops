// Cell readers for the fleet's Trucks_and_trailers workbook. Values are imported as written; problems
// become data_flags for a manager, never silent fixes.

export type Ownership = 'owned' | 'leased' | 'owner_operator'

/** "Owned ", "owned", "operator ", "Leased" → owned | leased | owner_operator; anything else → null. */
export function normalizeOwnership(cell: unknown): Ownership | null {
  const s = String(cell ?? '').trim().toLowerCase()
  if (!s) return null
  if (/operator|o\/o/.test(s)) return 'owner_operator'
  if (s.startsWith('own')) return 'owned'
  if (s.startsWith('leas')) return 'leased'
  return null
}

/** VIN as written with spaces and line breaks removed, upper case. */
export const cleanVin = (cell: unknown): string | null => String(cell ?? '').replace(/\s+/g, '').toUpperCase() || null

const VIN_VALUE: Record<string, number> = {
  A: 1, B: 2, C: 3, D: 4, E: 5, F: 6, G: 7, H: 8, J: 1, K: 2, L: 3, M: 4, N: 5, P: 7, R: 9, S: 2, T: 3, U: 4, V: 5,
  W: 6, X: 7, Y: 8, Z: 9,
}
const VIN_WEIGHT = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2]

/** Why a VIN can't be right (length, letters I/O/Q, North American check digit), or null when it passes. */
export function vinProblem(vin: string | null): string | null {
  if (!vin) return 'VIN is missing.'
  if (vin.length !== 17) return `VIN has ${vin.length} characters, not 17.`
  if (/[IOQ]/.test(vin) || !/^[A-Z0-9]+$/.test(vin)) return 'VIN contains characters a VIN cannot have.'
  let sum = 0
  for (let i = 0; i < 17; i++) {
    const ch = vin[i]!
    sum += (/\d/.test(ch) ? Number(ch) : VIN_VALUE[ch]!) * VIN_WEIGHT[i]!
  }
  const check = sum % 11 === 10 ? 'X' : String(sum % 11)
  return vin[8] === check ? null : `VIN check digit is ${vin[8]}, expected ${check}; a character is probably mistyped.`
}

const YEAR_CODES = 'ABCDEFGHJKLMNPRSTVWXY' // 10th VIN character: A = 1980/2010, B = 1981/2011 ... Y = 2000/2030

/** The model year written next to a VIN vs the year the VIN encodes (10th character, 30-year cycle). */
export function vinYearProblem(vin: string | null, year: number | null): string | null {
  if (!vin || vin.length !== 17 || !year) return null
  const ch = vin[9]!
  const i = YEAR_CODES.indexOf(ch)
  if (!/[1-9]/.test(ch) && i < 0) return null
  // digits 1–9 = 2001–2009; letters cycle every 30 years, so take the cycle that isn't in the future
  const said = /\d/.test(ch) ? 2000 + Number(ch) : 2010 + i <= new Date().getFullYear() + 1 ? 2010 + i : 1980 + i
  return said === year ? null : `Model year ${year}, but the VIN says ${said}.`
}
