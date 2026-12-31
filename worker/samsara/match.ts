// Proposes which unit each Samsara vehicle belongs to. Proposals only: a human confirms every link in Settings.
import type { SamsaraVehicle } from './types'

export interface UnitForMatch {
  id: string
  unitNumber: string
  vin: string | null
  plate: string | null
  aliases: string[]
  samsaraVehicleId: string | null
  active: boolean
}

export type MatchRule = 'linked' | 'vin' | 'plate' | 'name' | 'none'

export interface MatchProposal {
  samsaraVehicleId: string
  unitId: string | null
  rule: MatchRule
  /** More than one unit fits: never auto-pick. */
  ambiguous: boolean
}

export const normVin = (v: string | null | undefined) => (v ?? '').toUpperCase().replace(/[^A-HJ-NPR-Z0-9]/g, '')
export const normPlate = (p: string | null | undefined) => (p ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
/** "Truck 2021", "#2021", "2021 - Cascadia" → "2021"; "R-5004" → "r5004". */
export function normName(n: string | null | undefined): string[] {
  const s = (n ?? '').toLowerCase().trim()
  const out = new Set<string>()
  if (s) out.add(s.replace(/\s+/g, ' '))
  const token = s.match(/\b([a-z]?-?\d{2,5})\b/)
  if (token) out.add(token[1]!.replace('-', ''))
  return [...out]
}

export function proposeMatches(vehicles: SamsaraVehicle[], units: UnitForMatch[]): MatchProposal[] {
  const active = units.filter((u) => u.active)
  const byLinked = new Map(units.filter((u) => u.samsaraVehicleId).map((u) => [u.samsaraVehicleId!, u]))
  const taken = new Set(units.map((u) => u.samsaraVehicleId).filter(Boolean))

  return vehicles.map((v) => {
    const linked = byLinked.get(v.id)
    if (linked) return { samsaraVehicleId: v.id, unitId: linked.id, rule: 'linked', ambiguous: false }
    const free = active.filter((u) => !u.samsaraVehicleId || !taken.has(u.samsaraVehicleId))

    const vin = normVin(v.vin)
    if (vin.length >= 11) {
      const hits = free.filter((u) => normVin(u.vin) === vin)
      if (hits.length) return { samsaraVehicleId: v.id, unitId: hits[0]!.id, rule: 'vin', ambiguous: hits.length > 1 }
    }
    const plate = normPlate(v.licensePlate)
    if (plate.length >= 3) {
      const hits = free.filter((u) => normPlate(u.plate) === plate)
      if (hits.length) return { samsaraVehicleId: v.id, unitId: hits[0]!.id, rule: 'plate', ambiguous: hits.length > 1 }
    }
    const names = normName(v.name)
    if (names.length) {
      const hits = free.filter((u) => names.includes(u.unitNumber.toLowerCase()) || u.aliases.some((a) => names.includes(a)))
      if (hits.length) return { samsaraVehicleId: v.id, unitId: hits[0]!.id, rule: 'name', ambiguous: hits.length > 1 }
    }
    return { samsaraVehicleId: v.id, unitId: null, rule: 'none', ambiguous: false }
  })
}
